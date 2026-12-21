import { describe, expect, it, vi } from 'vitest';
import { sparseCoverageFromDense, sparseCoverageLookup, STATUS_MASK, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts';
import { PRODUCTS } from '@av/contracts/models';
import { PRECIP_DRY_LIGHTNING, PRECIP_LIGHTNING, PRECIP_STORM } from '@av/contracts/wind-data';
import { cellMask, latlon } from '~tests/science-fixtures.js';
import { decodeStarReason, STAR_CHECK_BOUNDARY_INCOMPLETE, STAR_CHECK_GUSTS, STAR_CHECK_HAZARD_INPUT_MISSING, STAR_CHECK_WIND_ALOFT, STAR_CHECK_WIND_LOW, STAR_CHECK_WIND_PROFILE_MISSING, STAR_FLAG_STORM, STAR_FLAG_WET, type StarModel } from '@av/soaring';
import { normalizedFixtureFrame } from '../../../scripts/fixtures/normalized-provider.js';
import { deriveFrame } from './frame.js';
import { starRatingModel, starRatingPass, starRatingWorkingBytes } from './star-rating.js';
import { neighbourhood } from './convergence.js';
import type { TerrainReference } from './terrain-reference.js';
import type { AuxField } from './inputs.js';

const PARAMETERISED: StarModel = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };

/** One row of six cells `dx`° (0.1°, about 11 km) apart, at noon or night. */
function row(hour = 12, dx = 0.1, intervalHours = 1, lat0 = 0.05, cycle = '2026-06-21T00:00:00Z') {
  const grid = latlon({ width: 6, lat0, dx, dy: -dx });
  const active = Uint32Array.of(0, 1, 2, 3, 4, 5), frame = normalizedFixtureFrame(grid, active, cycle, hour, intervalHours);
  const aux = (value: number): AuxField => ({ values: new Float32Array(active.length).fill(value), missing: new Uint8Array(active.length) });
  const mask = cellMask(grid);
  const coverage = sparseCoverageFromDense({ ...grid, gridHash: 'a'.repeat(64), output: mask.output, halo: mask.halo });
  frame.precipitationMmPerHour!.fill(0);
  frame.auxSurface = { u10mMps: aux(2), v10mMps: aux(0), gust10mMps: aux(4), pblHeightM: aux(800), capeJkg: aux(600), cloudLowPct: aux(0) };
  frame.auxLevels = { rhPercent: [50, 50, 50].map(aux), uWindMps: [3, 3, 3].map(aux), vWindMps: [0, 0, 0].map(aux) };
  const derive = (model: StarModel = PARAMETERISED, terrainReference?: TerrainReference) => {
    const fields = deriveFrame(frame, mask, { layers: ['star-rating', 'star-rating-reason'], nativeCoverage: coverage, starModel: model, terrainReference });
    return active.map(index => sparseCoverageLookup(coverage, index, 0)!.offset).reduce<{ status: number; stars: number; reason: ReturnType<typeof decodeStarReason> }[]>((cells, slot) => [...cells, {
      status: fields['star-rating']!.flags[slot]!, stars: fields['star-rating']!.values[slot]!, reason: decodeStarReason(fields['star-rating-reason']!.values[slot]!)
    }], []);
  };
  const storm = (model: StarModel = PARAMETERISED) =>
    deriveFrame(frame, mask, { layers: ['precip-rate', 'star-rating'], nativeCoverage: coverage, starModel: model, stormLevels: true })['precip-rate']!;
  /** The `storm-level` layer by cell, as samples carry it: value, or null where unavailable. */
  const levels = (model: StarModel = PARAMETERISED) => {
    const field = deriveFrame(frame, mask, { layers: ['precip-rate', 'star-rating', 'storm-level'], nativeCoverage: coverage, starModel: model })['storm-level']!;
    return Array.from(active, index => { const slot = sparseCoverageLookup(coverage, index, 0)!.offset; return (field.flags[slot]! & STATUS_MASK) === STATUS_VALID ? field.values[slot]! : null; });
  };
  return { frame, derive, storm, levels };
}

describe('star rating pass', () => {
  it.each([
    { grid: 'sparse grid', active: 10, ready: 10 },
    { grid: 'dense grid with a missing column', active: 12, ready: 11 },
    { grid: 'complete grid', active: 12, ready: 12 }
  ])('budgets the pass buffers for a $grid', ({ active, ready }) => {
    const grid = latlon({ width: 4, height: 3 });
    const indices = Uint32Array.from({ length: active }, (_, i) => i);
    const frame = normalizedFixtureFrame(grid, indices, '2026-06-21T00:00:00Z', 12, 1);
    neighbourhood(grid, indices); // Shared geometry is budgeted by convergence.
    const buffers = [vi.spyOn(globalThis, 'Float32Array'), vi.spyOn(globalThis, 'Uint8Array'), vi.spyOn(globalThis, 'Int8Array')];
    try {
      const pass = starRatingPass(frame, { ...PARAMETERISED, convectionResolving: true });
      for (let i = 0; i < ready; i++) pass.record(i, { bits: 0, stars: 0, factor: 0, windHazard: -1, checks: 0, reachM: NaN });
      pass.finish(() => {});
      const bytes = buffers.reduce((sum, spy) => sum + spy.mock.results.reduce((n, result) => n + result.value.byteLength, 0), 0);
      const reserve = ready === 12 ? active + grid.width * grid.height + 8 * grid.height : 0;
      expect(starRatingWorkingBytes(active, grid)).toBe(bytes + reserve);
    } finally {
      for (const spy of buffers) spy.mockRestore();
    }
  });

  it('treats a negative gust as missing even when only Stars are requested', () => {
    const { frame, derive } = row(), gust = frame.auxSurface!.gust10mMps!;
    gust.values[0] = -1;
    const negative = derive()[0]!;
    expect(negative.reason.checks & STAR_CHECK_HAZARD_INPUT_MISSING).toBeTruthy();
    gust.values[0] = 0;
    expect(derive()[0]!.reason.checks & STAR_CHECK_HAZARD_INPUT_MISSING).toBe(0);
    gust.missing[0] = 1;
    expect(derive()[0]).toEqual(negative);
  });

  it('rates daytime cells, marks calm night as night, and evaluates dark-interval wind, rain and storm hazards', () => {
    const day = row().derive();
    expect(day.map(cell => cell.status)).toEqual(day.map(() => STATUS_VALID));
    // Calm dark interval (03 UTC at the equator): 0★ night on a 1-row strip (boundary-incomplete within 15 km).
    const night = row(3);
    for (const cell of night.derive()) expect(cell).toEqual({ status: STATUS_VALID, stars: 0, reason: { factor: 'night', flags: 0, checks: STAR_CHECK_BOUNDARY_INCOMPLETE } });
    // Dark interval with 54 km/h gusts (15 m/s), 50.4 km/h low wind (14 m/s), and 2 mm/h rain (no CAPE).
    night.frame.auxSurface!.capeJkg!.values.fill(0);
    night.frame.auxSurface!.gust10mMps!.values[0] = 15;
    night.frame.auxSurface!.u10mMps!.values[1] = 14;
    night.frame.precipitationMmPerHour![2] = 2;
    night.frame.auxSurface!.gust10mMps!.values[3] = 15;
    night.frame.auxSurface!.u10mMps!.values[3] = 14;
    night.frame.precipitationMmPerHour![3] = 2;
    const hazards = night.derive();
    expect(hazards[0]).toEqual({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'gusts', flags: 0, checks: STAR_CHECK_GUSTS | STAR_CHECK_BOUNDARY_INCOMPLETE } });
    expect(hazards[1]).toEqual({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'wind-low', flags: 0, checks: STAR_CHECK_WIND_LOW | STAR_CHECK_BOUNDARY_INCOMPLETE } });
    expect(hazards[2]).toEqual({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'rain', flags: STAR_FLAG_WET, checks: STAR_CHECK_BOUNDARY_INCOMPLETE } });
    expect(hazards[3]).toEqual({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'rain', flags: STAR_FLAG_WET, checks: STAR_CHECK_WIND_LOW | STAR_CHECK_GUSTS | STAR_CHECK_BOUNDARY_INCOMPLETE } });
    expect(hazards[4]).toEqual({ status: STATUS_VALID, stars: 0, reason: { factor: 'night', flags: 0, checks: STAR_CHECK_BOUNDARY_INCOMPLETE } });
    // Dark interval with CAPE + rain produces a storm hazard and dilates storm-nearby to its neighbour.
    night.frame.auxSurface!.capeJkg!.values.fill(600);
    night.frame.precipitationMmPerHour!.fill(0);
    night.frame.precipitationMmPerHour![5] = 2;
    const stormy = night.derive();
    expect(stormy[5]).toMatchObject({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'storm', flags: STAR_FLAG_STORM | STAR_FLAG_WET } });
    expect(stormy[4]).toMatchObject({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'storm-nearby', flags: STAR_FLAG_STORM } });
  });

  it('rates no stars once the sun has set inside 1h and 3h daylight intervals, and keeps their hazards', () => {
    // 18-19 (1h) and 16-19 (3h) UTC on the equator at 0-0.6° E: the sun sets near 18:07, so the interval has daylight and the valid time none.
    for (const intervalHours of [1, 3]) {
      const dusk = row(19, 0.1, intervalHours);
      for (const cell of dusk.derive()) expect(cell).toMatchObject({ status: STATUS_VALID, stars: 0, reason: { factor: 'night', flags: 0, checks: STAR_CHECK_BOUNDARY_INCOMPLETE } });
      dusk.frame.auxSurface!.capeJkg!.values.fill(0);
      dusk.frame.auxSurface!.gust10mMps!.values[0] = 15;
      dusk.frame.auxSurface!.u10mMps!.values[1] = 14;
      dusk.frame.precipitationMmPerHour![2] = 2;
      const cells = dusk.derive();
      expect(cells[0]).toEqual({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'gusts', flags: 0, checks: STAR_CHECK_GUSTS | STAR_CHECK_BOUNDARY_INCOMPLETE } });
      expect(cells[1]).toEqual({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'wind-low', flags: 0, checks: STAR_CHECK_WIND_LOW | STAR_CHECK_BOUNDARY_INCOMPLETE } });
      expect(cells[2]).toEqual({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'rain', flags: STAR_FLAG_WET, checks: STAR_CHECK_BOUNDARY_INCOMPLETE } });
      expect(cells[3]).toEqual({ status: STATUS_VALID, stars: 0, reason: { factor: 'night', flags: 0, checks: STAR_CHECK_BOUNDARY_INCOMPLETE } });
    }
    // The same interval ending in daylight still rates, and so does a 3-hour window ending just after sunrise.
    expect(row(18, 0.1, 3).derive()[0]!.stars).toBeGreaterThan(0);
    expect(row(6, 0.1, 3).derive()[0]!.stars).toBeGreaterThan(0);
    // A storm at dusk stays a storm and makes its neighbour a hazard.
    const dusk = row(19, 0.1, 3);
    dusk.frame.precipitationMmPerHour![0] = 0.6;
    const stormy = dusk.derive();
    expect(stormy[0]).toMatchObject({ status: STATUS_NO_LIFT, reason: { factor: 'storm' } });
    expect(stormy[1]).toMatchObject({ status: STATUS_NO_LIFT, reason: { factor: 'storm-nearby' } });
    // And so does a gale aloft.
    dusk.frame.precipitationMmPerHour![0] = 0;
    dusk.frame.auxLevels!.uWindMps = [3, 16, 16].map(value => ({ values: new Float32Array(6).fill(value), missing: new Uint8Array(6) }));
    expect(dusk.derive()[2]).toMatchObject({ status: STATUS_NO_LIFT, reason: { factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT | STAR_CHECK_BOUNDARY_INCOMPLETE } });
  });

  it('evaluates wind, rain and storm hazards during polar night while preserving night when calm', () => {
    // 75° N on winter solstice (2026-12-21T12:00:00Z): sun stays below the horizon all day.
    const polar = row(12, 0.1, 3, 75, '2026-12-21T00:00:00Z');
    for (const cell of polar.derive()) expect(cell).toEqual({ status: STATUS_VALID, stars: 0, reason: { factor: 'night', flags: 0, checks: STAR_CHECK_BOUNDARY_INCOMPLETE } });
    polar.frame.auxSurface!.capeJkg!.values.fill(0);
    polar.frame.auxSurface!.gust10mMps!.values[0] = 15;
    polar.frame.auxSurface!.u10mMps!.values[1] = 14;
    polar.frame.precipitationMmPerHour![2] = 2;
    polar.frame.auxSurface!.gust10mMps!.values[3] = 15;
    polar.frame.auxSurface!.u10mMps!.values[3] = 14;
    polar.frame.precipitationMmPerHour![3] = 2;
    const cells = polar.derive();
    expect(cells[0]).toEqual({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'gusts', flags: 0, checks: STAR_CHECK_GUSTS | STAR_CHECK_BOUNDARY_INCOMPLETE } });
    expect(cells[1]).toEqual({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'wind-low', flags: 0, checks: STAR_CHECK_WIND_LOW | STAR_CHECK_BOUNDARY_INCOMPLETE } });
    expect(cells[2]).toEqual({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'rain', flags: STAR_FLAG_WET, checks: STAR_CHECK_BOUNDARY_INCOMPLETE } });
    expect(cells[3]).toEqual({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'rain', flags: STAR_FLAG_WET, checks: STAR_CHECK_WIND_LOW | STAR_CHECK_GUSTS | STAR_CHECK_BOUNDARY_INCOMPLETE } });
    expect(cells[4]).toEqual({ status: STATUS_VALID, stars: 0, reason: { factor: 'night', flags: 0, checks: STAR_CHECK_BOUNDARY_INCOMPLETE } });
  });

  it('gives a cell without lift the wind-aloft hazard of its neighbours where its own wind is a gale below their top', () => {
    const { frame, derive } = row();
    const u = (levels: number[], cell?: number) => levels.forEach((value, k) => {
      const field = frame.auxLevels!.uWindMps![k]!.values;
      if (cell === undefined) field.fill(value); else field[cell] = value;
    });
    // Cell 3 has no lift and a cool, shallow parcel, so its own hazard band ends low; its gale starts above it.
    frame.sensibleHeatFluxWm2[3] = -20; frame.latentHeatFluxWm2[3] = 0; frame.temp2mK[3] = 285;
    u([3, 16, 16]);
    const cells = derive();
    expect(cells[2]).toMatchObject({ status: STATUS_NO_LIFT, reason: { factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT | STAR_CHECK_BOUNDARY_INCOMPLETE } });
    expect(cells[3]).toMatchObject({ status: STATUS_NO_LIFT, reason: { factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT | STAR_CHECK_BOUNDARY_INCOMPLETE } });
    // Lighter wind over the cell than the gale: it keeps its 0 stars.
    u([3, 6, 6], 3);
    expect(derive()[3]).toMatchObject({ status: STATUS_VALID, stars: 0, reason: { factor: 'no-thermals', checks: STAR_CHECK_BOUNDARY_INCOMPLETE } });
    // Windy neighbours without the wind-aloft hazard leave the cell as it is.
    u([3, 10, 16]); u([3, 16, 16], 3);
    const calm = derive();
    expect(calm[2]!.reason.checks & STAR_CHECK_WIND_ALOFT).toBe(0);
    expect(calm[3]).toMatchObject({ status: STATUS_VALID, stars: 0, reason: { factor: 'no-thermals', checks: STAR_CHECK_BOUNDARY_INCOMPLETE } });
  });

  it('reads a wind band the profile does not reach as missing data', () => {
    const { frame, derive } = row();
    // A 1200 m ridge in cell 1 lifts its neighbours' ridge clearance to 1700 m, above the 1600 m profile top.
    frame.terrainM[1] = 1200; frame.surfacePressurePa[1] = 88000;
    const cells = derive();
    // The 3★ cap itself is tested on the column (soaring); these cells rate below it.
    for (const cell of [cells[0]!, cells[2]!]) expect(cell.reason.checks & STAR_CHECK_WIND_PROFILE_MISSING).toBe(STAR_CHECK_WIND_PROFILE_MISSING);
    expect(cells[4]!.reason.checks & STAR_CHECK_WIND_PROFILE_MISSING).toBe(0);
  });

  it('incomplete wind band preserves proven in-column gale hazard', () => {
    const make = (heights: number[], winds: (number | null)[], topAgl = 2000, terrainReference?: TerrainReference) => {
      const { frame, derive } = row(), n = frame.activeIndices.length;
      const values = (v: number) => new Float32Array(n).fill(v);
      const aux = (v: number | null): AuxField => ({ values: values(v ?? NaN), missing: new Uint8Array(n).fill(v === null ? 1 : 0) });
      // Terrain 100 m; dry-adiabatic 1 K cooler than the parcel up to topAgl, isothermal above.
      const temps = heights.map(h => 30 - 9.8 * (Math.min(h, 100 + topAgl) - 100) / 1000 - 1);
      frame.temp2mK.fill(303.15);
      frame.hgtM = heights.map(values);
      frame.tempK = temps.map(t => values(t + 273.15));
      frame.pressureLevelsHpa = heights.map(h => 1000 * Math.exp(-h / 8400));
      frame.missing.hgt = heights.map(() => new Uint8Array(n));
      frame.missing.temp = heights.map(() => new Uint8Array(n));
      frame.auxSurface!.u10mMps = aux(winds[0] === 0 ? 0 : 2);
      frame.auxSurface!.v10mMps = aux(0);
      frame.auxLevels = { rhPercent: heights.map(() => aux(40)), uWindMps: winds.map(aux), vWindMps: heights.map(() => aux(0)) };
      return derive(PARAMETERISED, terrainReference)[0]!;
    };
    const heights = [200, 600, 900, 1400, 1600, 2200];
    // 16 m/s jet at 800 m AGL (900 m MSL) with missing uMps at 1,500 m AGL (1,600 m MSL) stays a wind-aloft hazard.
    const gappedGale = make(heights, [4, 4, 16, 4, null, 4]);
    expect(gappedGale).toMatchObject({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT | STAR_CHECK_WIND_PROFILE_MISSING | STAR_CHECK_BOUNDARY_INCOMPLETE } });
    // Truncated wind profile below usableTopM with 16 m/s at 800 m AGL stays a wind-aloft hazard (no extrapolation).
    const truncatedGale = make(heights, [4, 4, 16, null, null, null]);
    expect(truncatedGale).toMatchObject({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'wind-aloft', checks: STAR_CHECK_WIND_ALOFT | STAR_CHECK_WIND_PROFILE_MISSING | STAR_CHECK_BOUNDARY_INCOMPLETE } });
    // Control: missing 1,500 m AGL wind in an extended near-ridge band with light 4 m/s winds below stays valid (<= 3★) with wind-profile missing.
    const ridge: TerrainReference = { ridgeM: new Float32Array(6).fill(1300), floorM: new Float32Array(6).fill(100) };
    const control = make(heights, [4, 4, 4, 4, null, 4], 1100, ridge);
    expect(control.status).toBe(STATUS_VALID);
    expect(control.stars).toBeLessThanOrEqual(3);
    expect(control.reason.checks).toBe(STAR_CHECK_WIND_PROFILE_MISSING | STAR_CHECK_BOUNDARY_INCOMPLETE);
    // True 0 m/s calm across a complete column stays complete.
    const calm = make(heights, [0, 0, 0, 0, 0, 0]);
    expect(calm).toMatchObject({ status: STATUS_VALID, reason: { checks: STAR_CHECK_BOUNDARY_INCOMPLETE } });
    expect(calm.stars).toBeGreaterThan(3);
    // Proven low-band gale with missing 500 m AGL level stays a wind-low hazard with wind-profile missing.
    const lowGale = make(heights, [16, null, 4, 4, 4, 4]);
    expect(lowGale).toMatchObject({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'wind-low', checks: STAR_CHECK_WIND_LOW | STAR_CHECK_WIND_PROFILE_MISSING | STAR_CHECK_BOUNDARY_INCOMPLETE } });
    // Missing terrainM must not fold upper-air jet winds into lowWindMps as a false wind-low hazard.
    const missingTerrain = row();
    missingTerrain.frame.missing.terrain[0] = 1;
    missingTerrain.frame.auxLevels!.uWindMps = [4, 25, 35].map(v => ({ values: new Float32Array(6).fill(v), missing: new Uint8Array(6) }));
    const missingCell = missingTerrain.derive()[0]!;
    expect(missingCell.status).toBe(STATUS_UNAVAILABLE);
    expect(missingCell.stars).toBeNaN();
  });

  it('dilates showers within 15 km and rings them to 30 km; a bolt cell is itself a storm', () => {
    const { frame, derive } = row();
    frame.precipitationMmPerHour![0] = 0.6;
    // CAPE 600 at 0.6 mm/h is showers and a bolt: the bolt names the storm, and showers seed the rings.
    expect(derive()[0]).toMatchObject({ status: STATUS_NO_LIFT, reason: { factor: 'storm' } });
    // On a resolving grid CAPE 450 at the cell makes showers but no bolt (600 there).
    frame.auxSurface!.capeJkg!.values.fill(0)[0] = 450;
    const cells = derive({ ...PARAMETERISED, convectionResolving: true });
    expect(cells[0]).toMatchObject({ status: STATUS_NO_LIFT, reason: { factor: 'showers' } });
    expect(cells[1]).toMatchObject({ status: STATUS_NO_LIFT, reason: { factor: 'storm-nearby' } });
    expect(cells[2]!.stars).toBeLessThanOrEqual(1);
    expect([cells[2]!.status, cells[2]!.reason.flags & STAR_FLAG_STORM, cells[3]!.reason.flags & STAR_FLAG_STORM]).toEqual([STATUS_VALID, STAR_FLAG_STORM, 0]);
  });

  it('makes a daytime bolt the cell\'s storm, from CAPE in reach, without seeding rings; rain without CAPE stays rain', () => {
    const { frame, derive, levels } = row(), cape = frame.auxSurface!.capeJkg!.values;
    // 0.3 mm/h is under the showers and rain hazards; CAPE 400 reaches cell 0 from cell 1 only.
    frame.precipitationMmPerHour![0] = 0.3;
    cape.fill(0); cape[1] = 400;
    const before = levels();
    const cells = derive();
    expect(cells[0]).toMatchObject({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'storm' } });
    expect(cells[0]!.reason.flags & STAR_FLAG_STORM).toBe(STAR_FLAG_STORM);
    expect([cells[1]!.status, cells[1]!.reason.flags & STAR_FLAG_STORM]).toEqual([STATUS_VALID, 0]);
    expect(before).toEqual([PRECIP_STORM, 0, 0, 0, 0, 0]);
    cape.fill(0);
    expect(derive()[0]!.reason.factor).not.toBe('storm');
    // A bolt in rain over the rain hazard still names the storm.
    frame.precipitationMmPerHour![0] = 1.5; cape[1] = 400;
    expect(derive()[0]).toMatchObject({ status: STATUS_NO_LIFT, reason: { factor: 'storm' } });
  });

  it('takes the wettest adjacent cell on convection-resolving grids only', () => {
    const { frame, derive } = row();
    frame.precipitationMmPerHour![1] = 1.2;
    frame.auxSurface!.capeJkg!.values.fill(0);
    expect(derive()[0]!.reason.factor).not.toBe('rain');
    expect(derive({ ...PARAMETERISED, convectionResolving: true })[0]).toMatchObject({ status: STATUS_NO_LIFT, reason: { factor: 'rain' } });
  });

  it('marks storm bolts at night from rain and the largest CAPE within 15 km, outside the rain flags', () => {
    const { frame, storm } = row(3), cape = frame.auxSurface!.capeJkg!.values;
    frame.precipitationMmPerHour!.set([0.3, 0, 0, 0.29, 0, 2]);
    cape.fill(0); cape[1] = 400; cape[4] = 1000;
    const precip = storm();
    // Cell 0 reaches the CAPE 11 km away; cell 3 is too dry, cell 5 is 11 km from cell 4 and cell 2 has no rain.
    expect(Array.from(precip.storm!)).toEqual([PRECIP_STORM, 0, 0, 0, 0, PRECIP_STORM]);
    expect(precip.flags.every(flags => (flags & ~STATUS_MASK) === 0)).toBe(true);
    // Resolving grids need 600 J/kg, which mixed-layer CAPE reaches as 400 × 1.5.
    const resolving = { ...PARAMETERISED, convectionResolving: true };
    expect(storm(resolving).storm![0]).toBe(0);
    expect(storm({ ...resolving, capeFactor: 1.5 }).storm![0]).toBe(PRECIP_STORM);
  });

  it('takes most-unstable CAPE where present and the declared parcel × its factor elsewhere', () => {
    const resolving = { ...PARAMETERISED, convectionResolving: true }, mixedLayer = { ...PARAMETERISED, capeFactor: 1.5 };
    /** Storm level at a wet cell 0 with surface and most-unstable CAPE there: null is masked, undefined is an absent field. */
    const bolt = (model: StarModel, surface: number | null | undefined, unstable: number | null | undefined) => {
      const { frame, storm } = row(3);
      frame.precipitationMmPerHour![0] = 1;
      const field = (value: number | null | undefined): AuxField | undefined => {
        if (value === undefined) return undefined;
        const values = new Float32Array(6), missing = new Uint8Array(6);
        if (value === null) missing[0] = 1; else values[0] = value;
        return { values, missing };
      };
      const { capeJkg: _surface, ...rest } = frame.auxSurface!;
      frame.auxSurface = { ...rest, ...(surface === undefined ? {} : { capeJkg: field(surface) }), ...(unstable === undefined ? {} : { capeMostUnstableJkg: field(unstable) }) };
      return storm(model).storm![0];
    };
    expect(bolt(PARAMETERISED, 0, 500)).toBe(PRECIP_STORM);
    expect([bolt(resolving, 0, 550), bolt(resolving, 0, 650), bolt(resolving, 650, 550)]).toEqual([0, PRECIP_STORM, 0]);
    expect([bolt(PARAMETERISED, 500, null), bolt(PARAMETERISED, null, null), bolt(PARAMETERISED, undefined, 500)]).toEqual([PRECIP_STORM, 0, PRECIP_STORM]);
    // The factor applies once, to the declared parcel only.
    expect([bolt(mixedLayer, 300, undefined), bolt(mixedLayer, 250, undefined), bolt(mixedLayer, 1000, 300)]).toEqual([PRECIP_STORM, 0, 0]);
  });

  it('raises a bolt to level 3 with model lightning within 5 km', () => {
    const resolving = { ...PARAMETERISED, convectionResolving: true };
    /** Storm level at cell 0 of a row 0.03° (3.3 km) apart, raining `rain` there, with LTNG `threat` at cell `at`. */
    const level = (threat: number, at = 0, rain = 1, masked = false) => {
      const { frame, storm } = row(3, 0.03);
      frame.precipitationMmPerHour![0] = rain;
      const values = new Float32Array(6);
      values[at] = threat;
      const missing = new Uint8Array(6);
      missing[at] = masked ? 1 : 0;
      frame.auxSurface!.lightningThreat = { values, missing };
      return storm(resolving).storm![0];
    };
    expect([level(Math.fround(0.01)), level(0.02), level(0.004), level(0)]).toEqual([PRECIP_LIGHTNING, PRECIP_LIGHTNING, PRECIP_STORM, PRECIP_STORM]);
    expect([level(0.02, 1), level(0.02, 2), level(0.02, 0, 0), level(0.02, 0, 1, true)]).toEqual([PRECIP_LIGHTNING, PRECIP_STORM, PRECIP_DRY_LIGHTNING, PRECIP_STORM]);
    // Only RRFS carries a lightning source, so GFS and every other product stop at level 2.
    const sources = PRODUCTS.filter(product => Object.hasOwn((product.upstream as { auxSurface?: object } | undefined)?.auxSurface ?? {}, 'lightningThreat'));
    expect(sources.map(product => product.modelId)).toEqual(['rrfs']);
  });

  it('surfaces dry RRFS lightning threat as level 1 and a 0-star storm hazard without a rain gate (#575)', () => {
    const resolving = { ...PARAMETERISED, convectionResolving: true };
    const runDry = (threat: number, mucape: number, rain = 0, rainMissing = false) => {
      const { frame, derive, storm, levels } = row(12, 0.03);
      frame.precipitationMmPerHour!.fill(rain);
      if (rainMissing) frame.missing.precipitation![0] = 1;
      frame.auxSurface!.capeJkg = { values: new Float32Array(6).fill(0), missing: new Uint8Array(6) };
      frame.auxSurface!.capeMostUnstableJkg = { values: new Float32Array(6).fill(mucape), missing: new Uint8Array(6) };
      frame.auxSurface!.lightningThreat = { values: Float32Array.of(threat, 0, 0, 0, 0, 0), missing: new Uint8Array(6) };
      return { cell: derive(resolving)[0]!, storm: storm(resolving).storm![0], level: levels(resolving)[0] };
    };
    // Synthetic dry thunderstorm: rain = 0, LTNG = 0.02 (>= 0.015), MUCAPE = 800 (>= 400) -> level 1 + 0★ storm hazard.
    const dryStorm = runDry(0.02, 800);
    expect([dryStorm.storm, dryStorm.level]).toEqual([PRECIP_DRY_LIGHTNING, PRECIP_DRY_LIGHTNING]);
    expect(dryStorm.cell).toMatchObject({ status: STATUS_NO_LIFT, stars: 0, reason: { factor: 'storm' } });
    expect(dryStorm.cell.reason.flags & STAR_FLAG_STORM).toBe(STAR_FLAG_STORM);
    // Dry anvil-tail noise: LTNG = 0.01 (< 0.015) or MUCAPE = 200 (< 400) -> suppressed (level 0, no storm hazard).
    for (const [ltng, cape] of [[0.01, 800], [0.02, 200]] as const) {
      const noise = runDry(ltng, cape);
      expect([noise.storm, noise.level]).toEqual([0, 0]);
      expect(noise.cell.reason.factor).not.toBe('storm');
      expect(noise.cell.status).toBe(STATUS_VALID);
    }
    // Wet lightning (level 3) and wet storm (level 2) take precedence when rain >= 0.3 mm/h.
    expect(runDry(0.02, 800, 1).level).toBe(PRECIP_LIGHTNING);
    expect(runDry(0, 800, 1).level).toBe(PRECIP_STORM);
    // Missing rain preserves unavailable storm-level behavior even with dry lightning present.
    expect(runDry(0.02, 800, 0, true).level).toBeNull();
    // Active dry lightning with missing CAPE across capeRadiusM emits unavailable (matching wet missing-CAPE contract).
    {
      const { frame, levels } = row(12, 0.03);
      frame.precipitationMmPerHour!.fill(0);
      frame.auxSurface!.capeJkg!.missing.fill(1);
      frame.auxSurface!.lightningThreat = { values: Float32Array.of(0.02, 0, 0, 0, 0, 0), missing: new Uint8Array(6) };
      expect(levels(resolving)[0]).toBeNull();
    }
    // Missing or NaN lightningThreat stays level 0 (no dry lightning).
    for (const [value, masked] of [[0.02, 1], [NaN, 0]] as const) {
      const { frame, levels } = row(12, 0.03);
      frame.precipitationMmPerHour!.fill(0);
      frame.auxSurface!.capeMostUnstableJkg = { values: new Float32Array(6).fill(800), missing: new Uint8Array(6) };
      frame.auxSurface!.lightningThreat = { values: Float32Array.of(value, 0, 0, 0, 0, 0), missing: Uint8Array.of(masked, 0, 0, 0, 0, 0) };
      expect(levels(resolving)[0]).toBe(0);
    }
  });

  it('publishes each cell\'s storm level on frames without map-data, unavailable where rain is missing', () => {
    const { frame, levels } = row(3, 0.03), resolving = { ...PARAMETERISED, convectionResolving: true };
    frame.precipitationMmPerHour!.set([1, 0, 0, 0, 0, 0.5]);
    frame.missing.precipitation![3] = 1;
    frame.auxSurface!.lightningThreat = { values: Float32Array.of(0.02, 0, 0, 0, 0, 0), missing: new Uint8Array(6) };
    // Cell 1 takes cell 0's rain and lightning within 5 km, cell 4 cell 5's rain; cell 2 is 6.6 km from cell 0.
    expect(levels(resolving)).toEqual([PRECIP_LIGHTNING, PRECIP_LIGHTNING, 0, null, PRECIP_STORM, PRECIP_STORM]);
    frame.auxSurface!.capeJkg!.values.fill(0);
    expect(levels(resolving)).toEqual([0, 0, 0, null, 0, 0]);
    // Rain enough for a bolt with no CAPE within reach, or none in the frame, is unknown, as the stars' "Missing data".
    frame.auxSurface!.capeJkg!.missing.fill(1);
    expect(levels(resolving)).toEqual([null, null, 0, null, null, null]);
    delete frame.auxSurface!.capeJkg;
    expect(levels(resolving)).toEqual([null, null, 0, null, null, null]);
  });

  it('rates the same wind harder under a high ridge reference than over flat terrain', () => {
    const { frame, derive } = row();
    for (const level of frame.auxLevels!.uWindMps!) level!.values.fill(8);
    const ridge = (high: number, low: number): TerrainReference => ({ ridgeM: new Float32Array(6).fill(high), floorM: new Float32Array(6).fill(low) });
    const [flat, mountain] = [derive(PARAMETERISED, ridge(0, 0))[0]!, derive(PARAMETERISED, ridge(6000, 0))[0]!];
    expect(mountain.stars).toBeLessThan(flat.stars);
  });

  it('derives the model from grid spacing, CAPE parcel, gust statistic and provider low-cloud band top', () => {
    const product = { modelId: 'icon', grid: latlon({ width: 10, height: 10, dx: 0.125, dy: -0.125 }),
      intervalHours: 1, intervalChange: { fromHour: 78, hours: 3 }, upstream: { auxSurface: { gust10mMps: { statistic: 2 } } } };
    expect(starRatingModel(product, 12)).toEqual({ convectionResolving: false, climbScale: 1, capeFactor: 1.5, gustWindowH: 1, lowCloudTopHpa: null });
    expect(starRatingModel(product, 90).gustWindowH).toBe(3);
    expect(starRatingModel({ ...product, modelId: 'gfs', upstream: {} }, 12)).toMatchObject({ capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 });
    expect(starRatingModel({ ...product, modelId: 'rrfs', upstream: {} }, 12)).toMatchObject({ capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 });
    // ICON, av-wrf and HRDPS have terrain-following or unpublished low cloud (no fixed pressure top).
    for (const modelId of ['icon', 'icon-eu', 'av-wrf', 'wrf-va-1km', 'wrf-nz-alps-1p5km', 'hrdps']) {
      expect(starRatingModel({ ...product, modelId }, 12).lowCloudTopHpa).toBeNull();
    }
  });

  it('flags STAR_CHECK_BOUNDARY_INCOMPLETE on cells within 15 km of a cropped grid edge while keeping interior cells clear (#869)', () => {
    const dx = 0.05; // ~5.5 km spacing -> 15 km radius = 2 cells
    const grid = latlon({ width: 7, height: 7, lat0: 0.3, dx, dy: -dx });
    const fullActive = Uint32Array.from({ length: 49 }, (_, i) => i);
    const makeFrame = (active: Uint32Array) => {
      const frame = normalizedFixtureFrame(grid, active, '2026-06-21T00:00:00Z', 12, 1);
      const aux = (value: number): AuxField => ({ values: new Float32Array(active.length).fill(value), missing: new Uint8Array(active.length) });
      frame.precipitationMmPerHour!.fill(0);
      frame.auxSurface = { u10mMps: aux(2), v10mMps: aux(0), gust10mMps: aux(4), pblHeightM: aux(800), capeJkg: aux(600), cloudLowPct: aux(0), cloudTotalPct: aux(0) };
      frame.auxLevels = { rhPercent: [50, 50, 50].map(aux), uWindMps: [3, 3, 3].map(aux), vWindMps: [0, 0, 0].map(aux) };
      const mask = cellMask(grid);
      const coverage = sparseCoverageFromDense({ ...grid, gridHash: 'b'.repeat(64), output: mask.output, halo: mask.halo });
      return { frame, mask, coverage };
    };
    const full = makeFrame(fullActive);
    // Place a shower 11 km west of center (3,3) at (1,3).
    full.frame.precipitationMmPerHour![3 * 7 + 1] = 0.6;
    const fullFields = deriveFrame(full.frame, full.mask, { layers: ['star-rating', 'star-rating-reason'], nativeCoverage: full.coverage, starModel: PARAMETERISED });
    const centerSlot = sparseCoverageLookup(full.coverage, 3, 3)!.offset;
    const edgeSlot = sparseCoverageLookup(full.coverage, 0, 3)!.offset;
    // Center cell has full 15 km disc (no boundary bit) and sees the shower 11 km away as storm-nearby.
    expect(decodeStarReason(fullFields['star-rating-reason']!.values[centerSlot]!)).toMatchObject({ factor: 'storm-nearby', checks: 0 });
    expect(decodeStarReason(fullFields['star-rating-reason']!.values[edgeSlot]!).checks & STAR_CHECK_BOUNDARY_INCOMPLETE).toBe(STAR_CHECK_BOUNDARY_INCOMPLETE);

    // Cropping western columns (x < 2) removes the shower 11 km away; center (3,3) must emit STAR_CHECK_BOUNDARY_INCOMPLETE instead of an unqualified clear check.
    const croppedActive = Uint32Array.from(fullActive.filter(idx => idx % 7 >= 2));
    const cropped = makeFrame(croppedActive);
    const croppedFields = deriveFrame(cropped.frame, cropped.mask, { layers: ['star-rating', 'star-rating-reason'], nativeCoverage: cropped.coverage, starModel: PARAMETERISED });
    const croppedCenter = decodeStarReason(croppedFields['star-rating-reason']!.values[centerSlot]!);
    expect(croppedCenter.checks & STAR_CHECK_BOUNDARY_INCOMPLETE).toBe(STAR_CHECK_BOUNDARY_INCOMPLETE);
    // Cell at (4,3) is 2 cells (11 km) from x=2 (missing x=1 is 16.6 km away > 15 km), so its 15 km disc is complete!
    const safeSlot = sparseCoverageLookup(cropped.coverage, 4, 3)!.offset;
    expect(decodeStarReason(croppedFields['star-rating-reason']!.values[safeSlot]!).checks & STAR_CHECK_BOUNDARY_INCOMPLETE).toBe(0);
  });

  it('matches exact Euclidean 15 km boundary-incomplete checks via not-ready mask dilation for interior holes and wrapLongitude (#944 SC-10)', () => {
    // 10×9 grid at 0.05° (~5.55 km/cell -> 15 km disc reaches 2 cells orthogonally and diagonally: sqrt(2^2+1^2)*5.55=12.4 km <= 15 km, sqrt(2^2+2^2)*5.55=15.7 km > 15 km).
    const dx = 0.05;
    const makeGridTest = (wrapLongitude: boolean) => {
      const grid = latlon({ width: 10, height: 9, lat0: 0.4, dx, dy: -dx, wrapLongitude });
      // Drop one interior cell at (5, 4) and one near the seam at (0, 4) to exercise both interior holes and longitudinal wrap.
      const dropped = new Set([4 * 10 + 5, 4 * 10 + 0]);
      const active = Uint32Array.from({ length: 90 }, (_, idx) => idx).filter(idx => !dropped.has(idx));
      const frame = normalizedFixtureFrame(grid, active, '2026-06-21T00:00:00Z', 12, 1);
      const aux = (value: number): AuxField => ({ values: new Float32Array(active.length).fill(value), missing: new Uint8Array(active.length) });
      frame.precipitationMmPerHour!.fill(0);
      frame.auxSurface = { u10mMps: aux(2), v10mMps: aux(0), gust10mMps: aux(4), pblHeightM: aux(800), capeJkg: aux(600), cloudLowPct: aux(0), cloudTotalPct: aux(0) };
      frame.auxLevels = { rhPercent: [50, 50, 50].map(aux), uWindMps: [3, 3, 3].map(aux), vWindMps: [0, 0, 0].map(aux) };
      const mask = cellMask(grid);
      const coverage = sparseCoverageFromDense({ ...grid, gridHash: 'c'.repeat(64), output: mask.output, halo: mask.halo });
      const fields = deriveFrame(frame, mask, { layers: ['star-rating', 'star-rating-reason'], nativeCoverage: coverage, starModel: PARAMETERISED });
      const isIncomplete = (x: number, y: number) => {
        const slot = sparseCoverageLookup(coverage, x, y)!.offset;
        return (decodeStarReason(fields['star-rating-reason']!.values[slot]!).checks & STAR_CHECK_BOUNDARY_INCOMPLETE) !== 0;
      };
      // (3,4) is 2 cells (~11.1 km <= 15 km) west of interior hole (5,4) -> incomplete.
      expect(isIncomplete(3, 4)).toBe(true);
      // (7,4) is 2 cells (~11.1 km <= 15 km) east of interior hole (5,4) -> incomplete.
      expect(isIncomplete(7, 4)).toBe(true);
      // (3,2) is (2,2) cells (~15.7 km > 15 km) from hole (5,4) and 2 cells from y=0? Wait: y=2 has y-ry = 0 >= 0, and x=3 has x-rx = 1 >= 0 -> complete!
      expect(isIncomplete(3, 2)).toBe(false);
      // (8,4) is 2 cells west across the dateline from hole (0,4) when wrapLongitude, and 2 cells from eastern edge otherwise.
      // At (8,4), x+rx = 10 >= width when !wrapLongitude (edge clip -> incomplete); when wrapLongitude, (0,4) is 2 cells east across seam -> incomplete!
      expect(isIncomplete(8, 4)).toBe(true);
      // (8,6) is 2 cells from y=8 (y+ry = 8 < 9) and 3 cells (~16.6 km) from (5,4) and > 15 km from (0,4):
      // complete when wrapLongitude (no edge clip, no hole within 15 km), incomplete when !wrapLongitude (clips eastern edge x+2 = 10 >= 10).
      expect(isIncomplete(8, 6)).toBe(!wrapLongitude);
    };
    makeGridTest(false);
    makeGridTest(true);
  });
});
