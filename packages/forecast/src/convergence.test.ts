import { describe, expect, it } from 'vitest';
import { gridVectorToEarth, LAYERS, prepareGridGeometry, setBit, validateSampleCell, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID, type CoverageMask, type Grid } from '@av/contracts';
import { CONVERGENCE_PARAMETERS } from '@av/soaring';
import { omegaFromGeometricWPaS } from '@av/thermodynamics';
import { normalizedFixtureFrame } from '../../../scripts/fixtures/normalized-provider.js';
import { deriveFrame } from './frame.js';
import type { AuxField } from './inputs.js';

// 15×15 dense 0.02° latitude-longitude grid at the equator (about 2.2 km cells), noon on the solstice.
const size = 15, centre = 7 * size + 7;
// The shallow profile ends below the window above the boundary layer; the deep one spans it.
const SHALLOW = { hpa: [950, 900, 850, 800, 750], z: [600, 1050, 1500, 2000, 2500], t: [18, 14, 10, 7, 4] };
const DEEP = { hpa: [...SHALLOW.hpa, 700, 650, 600], z: [...SHALLOW.z, 3000, 3600, 4200], t: [...SHALLOW.t, 1, -3, -7] };
const LATLON: Grid = { kind: 'regular-latlon', earthRadiusM: 6371229, width: size, height: size, lon0: 0, lat0: 0.14, dx: 0.02, dy: -0.02, wrapLongitude: false };
const metresPerCell = 0.02 * Math.PI / 180 * 6371229;
const layers = ['bl-convergence', 'bl-terrain-w', 'bl-wind-convergence', 'bl-w'] as const;

/** `w` and `wind` may vary by level height `z` (m MSL); the 10 m wind is `wind` without one. */
function fixture(w: (x: number, y: number, z: number) => number = () => 0.5, wind: (x: number, y: number, z?: number) => [number, number] = () => [0, 0], hour = 12, profile = SHALLOW, grid: Grid = LATLON,
  acquired: (x: number, y: number) => boolean = () => true) {
  const levels = profile.hpa;
  const active = Uint32Array.from({ length: size * size }, (_, i) => i).filter(i => acquired(i % size, Math.floor(i / size))), frame = normalizedFixtureFrame(grid, active, '2026-06-21T00:00:00Z', hour, 1);
  const each = (f: (x: number, y: number) => number) => Float32Array.from(active, i => f(i % size, Math.floor(i / size)));
  const aux = (f: (x: number, y: number) => number): AuxField => ({ values: each(f), missing: new Uint8Array(active.length) });
  frame.precipitationMmPerHour!.fill(0);
  frame.pressureLevelsHpa = levels;
  frame.hgtM = profile.z.map(z => each(() => z));
  frame.tempK = profile.t.map(t => each(() => t + 273.15));
  frame.missing.hgt = levels.map(() => new Uint8Array(active.length));
  frame.missing.temp = levels.map(() => new Uint8Array(active.length));
  frame.auxSurface = { pblHeightM: aux(() => 1500), u10mMps: aux((x, y) => wind(x, y)[0]), v10mMps: aux((x, y) => wind(x, y)[1]) };
  frame.auxLevels = {
    spfhKgKg: levels.map(() => aux(() => 0.005)),
    uWindMps: levels.map((_, j) => aux((x, y) => wind(x, y, profile.z[j])[0])), vWindMps: levels.map((_, j) => aux((x, y) => wind(x, y, profile.z[j])[1])),
    omegaPaS: levels.map((p, j) => aux((x, y) => omegaFromGeometricWPaS(w(x, y, profile.z[j]!), p, profile.t[j]!, 0.005)))
  };
  const mask: CoverageMask = { grid, output: new Uint8Array(Math.ceil(size * size / 8)), halo: new Uint8Array(Math.ceil(size * size / 8)), tiles: Uint8Array.of(1), maxZoom: 0 };
  for (const index of active) setBit(mask.output, index);
  return { frame, mask };
}
const derive = ({ frame, mask }: ReturnType<typeof fixture>) => deriveFrame(frame, mask, { layers: [...layers] });

describe('boundary-layer convergence', () => {
  it('recovers a uniform updraft from omega and leaves calm flat ground at zero', () => {
    const fields = derive(fixture());
    expect(fields['bl-convergence']!.flags[centre]).toBe(STATUS_VALID);
    // Calm ground has w = 0, which tapers the layer's lowest part below the 600 m level.
    expect(fields['bl-convergence']!.values[centre]).toBeGreaterThan(0.48);
    expect(fields['bl-convergence']!.values[centre]).toBeLessThan(0.5);
    expect(fields['bl-terrain-w']!.values[centre]).toBe(0);
  });

  it('measures 10 m wind convergence with the grid\'s map factors', () => {
    // u = -1e-4 s⁻¹ × east distance: convergence 1e-4 s⁻¹.
    expect(derive(fixture(undefined, x => [-1e-4 * (x - 7) * metresPerCell, 0]))['bl-wind-convergence']!.values[centre]).toBeCloseTo(1e-4, 6);
    // A uniform northerly on a latitude-longitude grid diverges as the meridians spread towards the equator.
    const lat = 45, northerly = fixture(undefined, () => [0, -10]);
    northerly.frame.grid = { ...LATLON, lat0: lat + 0.14 } as Grid;
    const expected = -10 * Math.tan(lat * Math.PI / 180) / 6371229;
    expect(derive(northerly)['bl-wind-convergence']!.values[centre]).toBeCloseTo(expected, 7);
  });

  // A slope of `grade` rising eastward; the cell is wider than the decay floor, so flow over it decays over one cell.
  const slope = (grade: number) => (x: number) => 100 + grade * (x + (grade < 0 ? -14 : 0)) * metresPerCell;
  const onSlope = (grade: number, w: (x: number, y: number, z: number) => number, wind: (x: number, y: number, z?: number) => [number, number]) => {
    const fixed = fixture(w, wind);
    fixed.frame.terrainM = Float32Array.from(fixed.frame.activeIndices, i => slope(grade)(i % size));
    return derive(fixed);
  };

  it('removes air that follows the slope and reports it as the terrain part', () => {
    // 3% slope, 5 m/s westerly at every level: the model's air rises at 0.15 m/s near the ground and decays above.
    const terrain = slope(0.03), forced = (x: number, _y: number, z: number) => 0.15 * Math.exp(-(z - terrain(x)) / metresPerCell);
    const fields = onSlope(0.03, forced, () => [5, 0]);
    expect(Math.abs(fields['bl-convergence']!.values[centre]!)).toBeLessThan(0.01);
    expect(fields['bl-terrain-w']!.values[centre]).toBeGreaterThan(0.05);
    // An updraft on top of the slope flow survives it whole.
    const line = onSlope(0.03, (x, y, z) => forced(x, y, z) + 0.4, () => [5, 0]);
    expect(line['bl-convergence']!.values[centre]).toBeCloseTo(0.4, 1);
  });

  it('turns the slope to the earth basis the level winds use', () => {
    // A Lambert grid well east of its central meridian, rows running north or south: grid +x is not east.
    for (const dyM of [2200, -2200]) {
      const rotated: Grid = { kind: 'lambert-conformal', earthRadiusM: 6371229, width: size, height: size, wrapLongitude: false, centralMeridianDeg: -40, latitudeOfOriginDeg: 45,
        standardParallel1Deg: 40, standardParallel2Deg: 50, x0M: 2500000, y0M: dyM > 0 ? 0 : 15 * 2200, dxM: 2200, dyM };
      const geometry = prepareGridGeometry(rotated), at = geometry.gridToGeographic(7, 7)!, turn = geometry.rotationAndMetrics(at.lat, at.lon)!;
      expect(Math.abs(turn.sin)).toBeGreaterThan(0.3);
      const run = (alongX: boolean, wind: { east: number; north: number }) => {
        // Grid vectors point along the projection's axes, so the y slope rises towards its north whichever way rows run.
        const terrain = (x: number, y: number) => 100 + 0.03 * (alongX ? x * turn.metersPerColumn : (dyM > 0 ? y : 14 - y) * turn.metersPerRow);
        const fixed = fixture((x, y, z) => 0.15 * Math.exp(-(z - terrain(x, y)) / 2200), () => [wind.east, wind.north], 12, SHALLOW, rotated);
        fixed.frame.terrainM = Float32Array.from(fixed.frame.activeIndices, i => terrain(i % size, Math.floor(i / size)));
        return derive(fixed);
      };
      // 5 m/s up the slope along each grid axis is all terrain; the same wind along the contours is none.
      for (const alongX of [true, false]) {
        const up = run(alongX, gridVectorToEarth(alongX ? 5 : 0, alongX ? 0 : 5, turn)), across = run(alongX, gridVectorToEarth(alongX ? 0 : 5, alongX ? 5 : 0, turn));
        expect(Math.abs(up['bl-convergence']!.values[centre]!)).toBeLessThan(0.01);
        expect(up['bl-terrain-w']!.values[centre]).toBeGreaterThan(0.05);
        expect(Math.abs(across['bl-terrain-w']!.values[centre]!)).toBeLessThan(1e-4);
        expect(across['bl-convergence']!.values[centre]).toBeGreaterThan(0.05);
      }
    }
  });

  it('never turns flow that leaves a lee slope into lift', () => {
    // Wind aloft crosses a falling slope over calm ground while the model's air stays level.
    const fields = onSlope(-0.03, () => 0, (_x, _y, z) => z === undefined ? [0, 0] : [10, 0]);
    expect(fields['bl-convergence']!.values[centre]).toBe(0);
    expect(fields['bl-terrain-w']!.values[centre]).toBe(0);
    // Sink weaker than the slope flow predicts is all terrain; sink on a windward slope is none of it.
    const lee = onSlope(-0.03, () => -0.05, () => [10, 0]);
    expect(lee['bl-convergence']!.values[centre]).toBe(0);
    expect(lee['bl-terrain-w']!.values[centre]).toBeCloseTo(-0.05, 2);
    expect(onSlope(0.03, () => -0.2, () => [10, 0])['bl-convergence']!.values[centre]).toBeCloseTo(-0.2, 2);
  });

  // Calm at 10 m with `speed` m/s at every level, over flat ground with one corner cell `reliefM` higher, far outside the centre's filter weight.
  const aloftWind = (speed: number) => (_x: number, _y: number, z?: number): [number, number] => z === undefined ? [0, 0] : [speed, 0];
  const deep = (w: (z: number, x: number, y: number) => number, speed = 20, grid: Grid = LATLON, reliefM = 600) => {
    const fixed = fixture((x, y, z) => w(z, x, y), aloftWind(speed), 12, DEEP, grid);
    fixed.frame.terrainM[0] = fixed.frame.terrainM[centre]! + reliefM;
    return derive(fixed);
  };

  it('removes motion that continues above the boundary layer in wind and keeps motion confined to it', () => {
    // The boundary layer tops out at 1500 m AGL; the window above it spans 2500–4000 m.
    const wave = deep(() => 0.5);
    expect(wave['bl-convergence']!.values[centre]).toBe(0);
    expect(wave['bl-terrain-w']!.values[centre]).toBeGreaterThan(0.48);
    expect(deep(z => z >= 2500 ? 0 : 0.5)['bl-convergence']!.values[centre]).toBeGreaterThan(0.48);
    expect(deep(z => z >= 2500 ? -0.3 : 0.5)['bl-convergence']!.values[centre]).toBeGreaterThan(0.48);
    const partial = deep(z => z >= 2500 ? 0.2 : 0.5)['bl-convergence']!.values[centre]!;
    expect(partial).toBeGreaterThan(0.25);
    expect(partial).toBeLessThan(0.35);
    // A profile that ends inside the window removes nothing, and neither does a grid too coarse to resolve a wave.
    expect(derive(fixture(undefined, aloftWind(20)))['bl-convergence']!.values[centre]).toBeGreaterThan(0.48);
    const wide = { ...LATLON, lat0: 0.7, dx: 0.1, dy: -0.1 } as Grid, coarse = fixture(() => 0.5, aloftWind(20), 12, DEEP, wide);
    coarse.mask.grid = wide;
    expect(derive(coarse)['bl-convergence']!.values[centre]).toBeGreaterThan(0.48);
  });

  it('removes a wave whose band aloft sits a cell off the band in the boundary layer, and no farther', () => {
    // Rising air on column 7 below 2500 m, and on column 7 + offset above it.
    const tilted = (offset: number) => deep((z, x) => x === (z >= 2500 ? 7 + offset : 7) ? 1 : 0)['bl-convergence']!.values[centre]!;
    expect(tilted(1)).toBeLessThan(0.02);
    expect(tilted(-1)).toBeLessThan(0.02);
    expect(tilted(2)).toBeGreaterThan(0.3);
  });

  it('keeps a line beside wave sink, which a filter before removal would cancel', () => {
    // Columns 0–6 sink through the whole depth (wave); a boundary-layer line rises on columns 8–9.
    const fields = deep((z, x) => x <= 6 ? -1 : z < 2500 && (x === 8 || x === 9) ? 1 : 0);
    expect(fields['bl-convergence']!.values[centre + 1]).toBeGreaterThan(0.4);
    expect(fields['bl-convergence']!.values[centre - 3]).toBe(0);
    expect(fields['bl-terrain-w']!.values[centre - 3]).toBeLessThan(-0.9);
    // Where the filtered mean sinks, the kept part is bounded by it and shows no lift.
    expect(fields['bl-convergence']!.values[centre - 1]).toBe(0);
  });

  it('keeps a line whose ascent continues aloft when the wind there is too light for wave', () => {
    // A sea-breeze front or light-wind line under building cumulus: the same deep ascent, 3 m/s aloft.
    const line = deep(() => 0.5, 3);
    expect(line['bl-convergence']!.values[centre]).toBeGreaterThan(0.48);
    expect(line['bl-terrain-w']!.values[centre]).toBe(0);
    const half = deep(() => 0.5, 7.5)['bl-convergence']!.values[centre]!;
    expect(half).toBeGreaterThan(0.2);
    expect(half).toBeLessThan(0.3);
  });

  it('keeps a line whose ascent continues aloft over plains, whatever the wind', () => {
    // A dry line or front under 20 m/s aloft with under 200 m of relief around: no terrain to raise a wave.
    const line = deep(() => 0.5, 20, LATLON, 150);
    expect(line['bl-convergence']!.values[centre]).toBeGreaterThan(0.48);
    expect(line['bl-terrain-w']!.values[centre]).toBeLessThan(0.01);
    const foothills = deep(() => 0.5, 20, LATLON, 350)['bl-convergence']!.values[centre]!;
    expect(foothills).toBeGreaterThan(0.2);
    expect(foothills).toBeLessThan(0.3);
  });

  it('decides the removal of motion aloft once per grid, from its row spacing', () => {
    // 0.05° rows are 5.6 km apart; at 60°N the columns are 2.8 km, and no cell removes motion aloft.
    const high = { ...LATLON, lat0: 60.35, dx: 0.05, dy: -0.05 } as Grid, fields = deep(() => 0.5, 20, high);
    expect(fields['bl-convergence']!.values[centre]).toBeGreaterThan(0.48);
  });

  it('removes the larger of the terrain and aloft parts, not both', () => {
    // Slope flow under a weaker same-sign motion aloft: the aloft part adds nothing to the removal.
    const terrain = slope(0.03), w = (x: number, _y: number, z: number) => z >= 3000 ? 0.02 : 0.15 * Math.exp(-(z - terrain(x)) / metresPerCell) + 0.4;
    const run = (profile: typeof SHALLOW) => {
      const fixed = fixture(w, (_x, _y, z) => z !== undefined && z >= 3000 ? [20, 0] : [5, 0], 12, profile);
      fixed.frame.terrainM = Float32Array.from(fixed.frame.activeIndices, i => terrain(i % size));
      return derive(fixed)['bl-convergence']!.values[centre]!;
    };
    // Summed, the two would differ by the 0.02 m/s aloft.
    expect(run(DEEP)).toBeCloseTo(run(SHALLOW), 3);
    expect(run(DEEP)).toBeGreaterThan(0.38);
  });

  it('publishes two parts that sum to the filtered mean, the kept one never larger than it or opposed to it', () => {
    // Deterministic noise in w and wind over rough ground; calm level winds remove nothing, so that run is the mean itself.
    const noise = (a: number, b: number, c: number) => { const v = Math.sin(a * 12.9898 + b * 78.233 + c * 0.0137) * 43758.5453; return 2 * (v - Math.floor(v)) - 1; };
    const ground = (x: number, y: number) => 100 + 150 * (noise(x, y, 1) + 1);
    const run = (windy: boolean) => {
      const fixed = fixture((x, y, z) => 0.8 * noise(x, y, z), (x, y, z) => z === undefined || !windy ? [0, 0] : [15 * noise(x, y, z + 5), 15 * noise(y, x, z + 9)], 12, DEEP);
      fixed.frame.terrainM = Float32Array.from(fixed.frame.activeIndices, i => ground(i % size, Math.floor(i / size)));
      return derive(fixed);
    };
    const mean = run(false)['bl-convergence']!, fields = run(true), kept = fields['bl-convergence']!, removed = fields['bl-terrain-w']!, all = fields['bl-w']!;
    let reduced = 0;
    for (let i = 0; i < size * size; i++) {
      expect(kept.flags[i]).toBe(STATUS_VALID);
      const whole = mean.values[i]!, k = kept.values[i]!, r = removed.values[i]!;
      expect(k + r).toBeCloseTo(whole, 5);
      // `bl-w` is that mean, with the kept part's status.
      expect(all.values[i]).toBeCloseTo(whole, 5);
      expect(all.flags[i]).toBe(STATUS_VALID);
      expect(k * whole).toBeGreaterThanOrEqual(0);
      expect(Math.abs(k)).toBeLessThanOrEqual(Math.abs(whole) + 1e-6);
      if (Math.abs(k) < Math.abs(whole) - 1e-3) reduced++;
    }
    expect(reduced).toBeGreaterThan(size);
  });

  it('is unavailable without level winds', () => {
    const calm = fixture(); calm.frame.auxLevels!.uWindMps!.forEach(level => level!.missing.fill(1));
    const fields = derive(calm);
    expect(fields['bl-convergence']!.flags[centre]).toBe(STATUS_UNAVAILABLE);
    expect(fields['bl-terrain-w']!.flags[centre]).toBe(STATUS_UNAVAILABLE);
    expect(fields['bl-wind-convergence']!.flags[centre]).toBe(STATUS_VALID);
  });

  it('keeps most of a narrow line and little of a single cell', () => {
    // A north-south line with a Gaussian cross-section one cell wide (sigma), as a model resolves a front.
    const line = derive(fixture(x => Math.exp(-((x - 7) ** 2) / 2)))['bl-convergence']!.values[centre]!;
    expect(line).toBeGreaterThan(0.65);
    expect(line).toBeLessThan(0.75);
    const spike = derive(fixture((x, y) => x === 7 && y === 7 ? 1 : 0))['bl-convergence']!.values[centre]!;
    expect(spike).toBeLessThan(0.2);
  });

  it('filters at 1.5 km on a grid finer than that', () => {
    // 0.009° cells (1 km): the filter is 1.5 cells wide, so a line one cell wide keeps 1 / sqrt(1 + 1.5²) of its peak.
    const fine: Grid = { ...LATLON, dx: 0.009, dy: -0.009, lat0: 0.063 };
    const line = derive(fixture(x => Math.exp(-((x - 7) ** 2) / 2), undefined, undefined, undefined, fine))['bl-convergence']!.values[centre]!;
    expect(line).toBeGreaterThan(0.5);
    expect(line).toBeLessThan(0.61);
  });

  it('filters wind convergence at 6 km, wider than vertical motion', () => {
    // 10 m winds converge at 1e-4 s⁻¹ east of column 7 and not at all west of it.
    const wind = derive(fixture(undefined, x => [-1e-4 * Math.max(0, x - 7) * metresPerCell, 0]))['bl-wind-convergence']!.values;
    // Two cells (4.4 km) west of the edge a 6 km Gaussian still carries a quarter of the step; a one-cell filter would carry 2%.
    expect(wind[centre - 2]).toBeGreaterThan(0.15e-4);
    expect(wind[centre - 2]).toBeLessThan(0.35e-4);
  });

  it('filters like a direct masked 2-D Gaussian where a row centre is not acquired', () => {
    // (7, 8) is outside the acquired mask; (8, 8) beside it still sits in the centre's kernel.
    const hole = (x: number, y: number) => !(x === 7 && y === 8), impulse = (x: number, y: number) => x === 8 && y === 8 ? 1 : 0;
    const column = derive(fixture(() => 1))['bl-convergence']!.values[centre]!;
    const index = (x: number, y: number) => Uint32Array.from({ length: size * size }, (_, i) => i).filter(i => hole(i % size, Math.floor(i / size))).indexOf(y * size + x);
    const fields = derive(fixture(impulse, undefined, 12, SHALLOW, LATLON, hole));
    const { filterWidthCells, minimumFilterSigmaM, filterTruncationSigmas } = CONVERGENCE_PARAMETERS;
    const sigma = Math.max(filterWidthCells * metresPerCell, minimumFilterSigmaM), step = Math.round(metresPerCell / sigma * 256) / 256;
    const radius = Math.min(12, Math.ceil(filterTruncationSigmas / step));
    let total = 0, weight = 0;
    for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
      const x = 7 + dx, y = 7 + dy;
      if (x < 0 || y < 0 || x >= size || y >= size || !hole(x, y)) continue;
      const tap = Math.exp(-((dx * step) ** 2 + (dy * step) ** 2) / 2);
      total += tap * impulse(x, y) * column; weight += tap;
    }
    expect(fields['bl-convergence']!.flags[index(7, 7)]).toBe(STATUS_VALID);
    expect(fields['bl-convergence']!.values[index(7, 7)]).toBeCloseTo(total / weight, 4);
    expect(total / weight).toBeGreaterThan(0.05);
  });

  it('smooths a one-cell spike and keeps the filter centred', () => {
    const fields = derive(fixture((x, y) => x === 7 && y === 7 ? 1 : 0));
    const peak = fields['bl-convergence']!.values[centre]!, beside = fields['bl-convergence']!.values[centre + 1]!;
    expect(peak).toBeGreaterThan(beside);
    expect(peak).toBeLessThan(0.5);
    expect(fields['bl-convergence']!.values[centre - 1]).toBeCloseTo(beside, 6);
  });

  it('marks shallow, dark, showery and edge cells not evaluated and missing depth unavailable', () => {
    const shallow = fixture(); shallow.frame.auxSurface!.pblHeightM!.values.fill(250);
    expect(derive(shallow)['bl-convergence']!.flags[centre]).toBe(STATUS_NO_LIFT);
    const stable = fixture(); stable.frame.sensibleHeatFluxWm2.fill(-5);
    expect(derive(stable)['bl-convergence']!.flags[centre]).toBe(STATUS_NO_LIFT);
    const showers = fixture(); showers.frame.precipitationMmPerHour![centre + 1] = 2;
    expect(derive(showers)['bl-convergence']!.flags[centre]).toBe(STATUS_NO_LIFT);
    // The domain edge leaves the kernel's reach whole; a column of cells between neighbours without vertical motion keeps too little of it.
    const plain = derive(fixture())['bl-convergence']!;
    expect(plain.flags[0]).toBe(STATUS_VALID);
    expect(plain.flags[7]).toBe(STATUS_VALID);
    const strip = fixture(); strip.frame.auxLevels!.omegaPaS!.forEach(level => level!.missing.forEach((_, i) => { if (i % size !== 7) level!.missing[i] = 1; }));
    expect(derive(strip)['bl-convergence']!.flags[centre]).toBe(STATUS_NO_LIFT);
    expect(derive(strip)['bl-convergence']!.flags[centre + 1]).toBe(STATUS_UNAVAILABLE);
    // Not-evaluated cells carry a finite value, as sample packs require.
    const night = derive(stable);
    const cell = new DataView(new ArrayBuffer(5));
    for (const layer of layers) night[layer]!.flags.forEach((flags, i) => {
      cell.setFloat32(0, night[layer]!.values[i]!, true); cell.setUint8(4, flags);
      validateSampleCell(cell, 0, LAYERS[layer], layer);
    });
    const missing = fixture(); missing.frame.auxSurface!.pblHeightM!.missing.fill(1);
    expect(derive(missing)['bl-convergence']!.flags[centre]).toBe(STATUS_UNAVAILABLE);
    // Unknown flux or rain is unavailable, not a stable or dry answer.
    const noFlux = fixture(); noFlux.frame.missing.sensibleHeatFlux.fill(1);
    expect(derive(noFlux)['bl-convergence']!.flags[centre]).toBe(STATUS_UNAVAILABLE);
    // Unknown flux beside a daylight 3×3 that is otherwise stable may hide the heating; after dark it cannot.
    for (const [hour, status] of [[12, STATUS_UNAVAILABLE], [24, STATUS_NO_LIFT]] as const) {
      const besideFlux = fixture(undefined, undefined, hour); besideFlux.frame.sensibleHeatFluxWm2.fill(-5); besideFlux.frame.missing.sensibleHeatFlux[centre + 1] = 1;
      expect(derive(besideFlux)['bl-convergence']!.flags[centre]).toBe(status);
    }
    const noRain = fixture(); noRain.frame.missing.precipitation![centre] = 1;
    expect(derive(noRain)['bl-convergence']!.flags[centre]).toBe(STATUS_UNAVAILABLE);
    // Its own unknown rain still yields to a known shower beside it, and to a 3×3 with no convection.
    noRain.frame.precipitationMmPerHour![centre - 1] = 2;
    expect(derive(noRain)['bl-convergence']!.flags[centre]).toBe(STATUS_NO_LIFT);
    const darkNoRain = fixture(undefined, undefined, 24); darkNoRain.frame.missing.precipitation![centre] = 1;
    expect(derive(darkNoRain)['bl-convergence']!.flags[centre]).toBe(STATUS_NO_LIFT);
    // So is unknown rain beside the cell, unless a known shower there already excludes it.
    const besideRain = fixture(); besideRain.frame.missing.precipitation![centre + 1] = 1;
    expect(derive(besideRain)['bl-convergence']!.flags[centre]).toBe(STATUS_UNAVAILABLE);
    besideRain.frame.precipitationMmPerHour![centre - 1] = 2;
    expect(derive(besideRain)['bl-convergence']!.flags[centre]).toBe(STATUS_NO_LIFT);
  });

  it('gates on darkness whichever other layers are requested', () => {
    const night = fixture(undefined, undefined, 24);
    const alone = derive(night)['bl-convergence']!, withLift = deriveFrame(night.frame, night.mask, { layers: [...layers, 'usable-lift-agl'] })['bl-convergence']!;
    expect(alone.flags[centre]).toBe(STATUS_NO_LIFT);
    expect(withLift.flags).toEqual(alone.flags);
    expect(deriveFrame(night.frame, night.mask, { layers: [...layers], daylightOnly: false })['bl-convergence']!.flags[centre]).toBe(STATUS_VALID);
  });

  it('drops w beyond the sample encoding as a bad input', () => {
    expect(derive(fixture((x, y) => x === 7 && y === 7 ? 40 : 0.5))['bl-convergence']!.flags[centre]).toBe(STATUS_UNAVAILABLE);
  });
});
