import { expect, it, vi } from 'vitest';
import * as soaring from '@av/soaring';
import { CLOUD_SUPPORT_MASK, LAYER_IDS, STATUS_MASK, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID,
  sparseCoverageFromDense, sparseCoverageLookup, type LayerId } from '@av/contracts';
import { cellMask, latlon } from '~tests/science-fixtures.js';
import { normalizedFixtureFrame } from '../../../scripts/fixtures/normalized-provider.js';
import { requiredAuxiliaryFields } from './direct-scalars.js';
import { deriveFrame } from './frame.js';
import { validateNormalizedFrame } from './inputs.js';
import { cloudBaseBits, columnReader, prepareNativeProfiles, starInput } from './native-fields.js';
import { CLOUD_BLUE, CLOUD_CUMULUS, CLOUD_HILLS, CLOUD_LAND, CLOUD_MAYBE, CLOUD_SPREADS, CLOUD_TIER_SHIFT } from '@av/contracts/wind-data';
import { readProfileRecord } from '@av/records/profile-pack';
import type { AuxField } from './inputs.js';

const STAR_MODEL = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 } as const;

function fixture(hour = 12) {
  const grid = latlon({ width: 32, height: 2, lat0: 1, dx: 0.1, dy: -0.1 });
  const active = Uint32Array.of(0, 16, 32, 48), frame = normalizedFixtureFrame(grid, active, '2026-06-21T00:00:00Z', hour, 1);
  const values = (value: number) => new Float32Array(active.length).fill(value);
  const aux = (value: number): AuxField => ({ values: values(value), missing: new Uint8Array(active.length) });
  const mask = cellMask(grid, index => active.includes(index) ? 1 : 0);
  const coverage = sparseCoverageFromDense({ ...grid, gridHash: 'a'.repeat(64), output: mask.output, halo: mask.halo });
  frame.temp2mK.fill(298.15);
  frame.hgtM = [200, 600, 1200, 1800].map(values);
  frame.tempK = [23, 20, 15, 12].map(t => values(t + 273.15));
  frame.pressureLevelsHpa = [980, 940, 880, 820];
  frame.missing.hgt = frame.hgtM.map(() => new Uint8Array(active.length));
  frame.missing.temp = frame.tempK.map(() => new Uint8Array(active.length));
  frame.auxSurface = { mslpPa: aux(101325), u10mMps: aux(3), v10mMps: aux(-4), gust10mMps: aux(8),
    pblHeightM: aux(800), capeJkg: aux(250), cloudTotalPct: aux(60), cloudLowPct: aux(25) };
  frame.auxLevels = { rhPercent: [60, 70, 90, 90].map(aux), uWindMps: [4, 5, 6, 7].map(aux), vWindMps: [-1, -2, -3, -4].map(aux) };
  return { frame, mask, coverage };
}

it('emits synoptic fields, LCL and PBL winds through darkness while skipping convection', () => {
  const { frame, mask, coverage } = fixture(3);
  const fields = deriveFrame(frame, mask, { layers: LAYER_IDS, nativeCoverage: coverage, starModel: STAR_MODEL });
  const slot = sparseCoverageLookup(coverage, 0, 0)!.offset;
  const synoptic = ['sfc-temp-c', 'sfc-dewpoint-c', 'surface-lcl-msl', 'cape-jkg', 'cloud-cover-total', 'bl-mean-wind-u', 'bl-mean-wind-v'] as const;
  expect(synoptic.map(layer => [fields[layer]!.flags[slot]! & STATUS_MASK, Number.isFinite(fields[layer]!.values[slot])]))
    .toEqual(synoptic.map(() => [STATUS_VALID, true]));
  expect([fields['thermal-velocity']!.values[slot], fields['thermal-top-msl']!.values[slot], fields['thermal-velocity']!.flags[slot]! & CLOUD_SUPPORT_MASK,
    fields['usable-lift-agl']!.flags[0], fields['precip-rate']!.flags[0], fields['precip-rate']!.values[0]])
    .toEqual([0, 100, 0, STATUS_NO_LIFT, STATUS_VALID, 3]);
});

it.each(['surface-temperature', 'level-temperature', 'level-height', 'surface-pressure', 'surface-humidity', 'flux'] as const)(
  'retains nighttime native dependencies when %s is missing', missing => {
    const { frame, mask, coverage } = fixture(3);
    if (missing === 'surface-temperature') frame.missing.temp2m[0] = 1;
    if (missing === 'level-temperature') frame.missing.temp[1]![0] = 1;
    if (missing === 'level-height') frame.missing.hgt[1]![0] = 1;
    if (missing === 'surface-pressure') frame.missing.surfacePressure[0] = 1;
    if (missing === 'surface-humidity') frame.missing.humidity2m[0] = 1;
    if (missing === 'flux') { frame.missing.sensibleHeatFlux[0] = 1; frame.missing.latentHeatFlux[0] = 1; }
    const fields = deriveFrame(frame, mask, { layers: LAYER_IDS, nativeCoverage: coverage, starModel: STAR_MODEL });
    const slot = sparseCoverageLookup(coverage, 0, 0)!.offset;
    const missingColumn = ['surface-temperature', 'level-temperature', 'level-height'].includes(missing);
    const status = (unavailable: boolean) => unavailable ? STATUS_UNAVAILABLE : STATUS_VALID;
    expect([fields['thermal-top-msl']!.flags[slot]! & STATUS_MASK, fields['thermal-velocity']!.flags[slot]! & STATUS_MASK,
      fields['thermal-top-msl']!.values[slot], fields['thermal-velocity']!.values[slot]])
      .toEqual([status(missingColumn), status(missing !== 'flux'), missingColumn ? NaN : 100, missing === 'flux' ? 0 : NaN]);
    expect([fields['wind-10m-u']!.flags[slot], fields['wind-10m-u']!.values[slot], fields['cloud-cover-total']!.values[slot], fields['precip-rate']!.values[0],
      fields['usable-lift-agl']!.flags[0], fields['sfc-temp-c']!.flags[slot], fields['bl-mean-wind-u']!.flags[slot]])
      .toEqual([STATUS_VALID, 3, 60, 3, STATUS_NO_LIFT, status(missing === 'surface-temperature'), status(missing === 'level-height')]);
  }
);

it('gates native thermals on darkness whichever other layers are requested', () => {
  const { frame, mask, coverage } = fixture(3), slot = sparseCoverageLookup(coverage, 0, 0)!.offset;
  const alone = deriveFrame(frame, mask, { layers: ['thermal-velocity', 'thermal-top-msl'], nativeCoverage: coverage });
  const withLift = deriveFrame(frame, mask, { layers: ['thermal-velocity', 'thermal-top-msl', 'usable-lift-agl'], nativeCoverage: coverage });
  expect(alone['thermal-velocity']!.values[slot]).toBe(0);
  expect(alone['thermal-velocity']!.values).toEqual(withLift['thermal-velocity']!.values);
  expect(alone['thermal-top-msl']!.values).toEqual(withLift['thermal-top-msl']!.values);
});

it('asks the source for everything the star rating reads, and requires rain for it and convergence', () => {
  const stars = requiredAuxiliaryFields(['star-rating', 'star-rating-reason']);
  expect(stars.surface).toEqual(['u10mMps', 'v10mMps', 'gust10mMps', 'pblHeightM', 'capeJkg', 'capeMostUnstableJkg', 'lightningThreat', 'cloudTotalPct', 'cloudLowPct']);
  expect(stars.levels).toEqual(expect.arrayContaining(['spfhKgKg', 'rhPercent', 'uWindMps', 'vWindMps']));
  for (const layers of [['star-rating'], ['bl-convergence']] as LayerId[][]) {
    const { frame } = fixture();
    delete frame.precipitationMmPerHour; delete frame.missing.precipitation;
    expect(() => validateNormalizedFrame(frame, frame.activeIndices, frame.grid, frame.hgtM.length, layers)).toThrow();
  }
});

type WindLevel = [aglM: number, uKmh: number | null];
const above = (jet: number | null = 14.4, wind: number | null = 14.4): WindLevel[] =>
  [[1100, wind], [1500, jet], [1900, wind], [2500, wind], [3100, wind]];

// Dry-adiabatic 1 K cooler than the parcel to 2 km, isothermal above. Terrain is 100 m MSL.
function rateWinds(levels: WindLevel[], ridgeAglM = 0) {
  const { frame, mask, coverage } = fixture(), n = frame.activeIndices.length;
  const values = (value: number) => new Float32Array(n).fill(value);
  const aux = (value: number | null): AuxField => ({ values: values(value ?? NaN), missing: new Uint8Array(n).fill(value === null ? 1 : 0) });
  const heights = levels.map(([agl]) => agl + 100);
  frame.precipitationMmPerHour!.fill(0); frame.temp2mK.fill(303.15);
  frame.hgtM = heights.map(values);
  frame.tempK = heights.map(h => values(303.15 - 9.8 * (Math.min(h, 2000) - 100) / 1000 - 1));
  frame.pressureLevelsHpa = heights.map(h => 1000 * Math.exp(-h / 8400));
  frame.missing.hgt = heights.map(() => new Uint8Array(n)); frame.missing.temp = heights.map(() => new Uint8Array(n));
  frame.auxLevels = { rhPercent: heights.map(() => aux(50)), uWindMps: levels.map(([, u]) => aux(u === null ? null : u / 3.6)), vWindMps: heights.map(() => aux(0)) };
  const terrainReference = { ridgeM: new Float32Array(64).fill(100 + ridgeAglM), floorM: new Float32Array(64).fill(100) };
  const rate = vi.spyOn(soaring, 'rateStarColumn');
  try {
    const fields = deriveFrame(frame, mask, { layers: LAYER_IDS, nativeCoverage: coverage, starModel: STAR_MODEL, terrainReference });
    const slot = sparseCoverageLookup(coverage, 0, 0)!.offset;
    return { input: rate.mock.calls[0]![0], reason: soaring.decodeStarReason(fields['star-rating-reason']!.values[slot]!),
      stars: fields['star-rating']!.values[slot]!, top: fields['thermal-top-msl']!.values[slot]!, status: fields['star-rating']!.flags[slot]! };
  } finally { rate.mockRestore(); }
}

it('keeps the gale at 500 m with and without a redundant level above it', () => {
  for (const extra of [[], [[525, 39.1]]] satisfies WindLevel[][]) {
    const { input, reason, status } = rateWinds([[100, 10], [450, 43], ...extra, [700, 30], ...above()]);
    expect(input.nearWindMps).toBe(0);
    expect(input.clearWindMps! * 3.6).toBeCloseTo(40.4);
    expect(input.clearHazardWindMps! * 3.6).toBeCloseTo(40.4);
    expect(input.windProfileMissing).toBe(false);
    expect(status).toBe(STATUS_VALID);
    expect(reason.factor).toBe('wind-aloft');
    expect(reason.checks & soaring.STAR_CHECK_WIND_ALOFT).toBe(soaring.STAR_CHECK_WIND_ALOFT);
  }
});

it('shares the interpolated boundary across a shallow ridge band and the clear bands', () => {
  const { input } = rateWinds([[100, 10], [450, 43], [700, 30], ...above()], 50);
  expect(input.nearWindMps! * 3.6).toBeCloseTo(40.4);
  expect(input.clearWindMps! * 3.6).toBeCloseTo(37.8);
  expect(input.clearHazardWindMps! * 3.6).toBeCloseTo(37.8);
});

it('interpolates vectors through a reversal and includes the column gale threshold', () => {
  const turning = rateWinds([[100, 10], [450, 43], [550, -30], ...above()]);
  expect(turning.input.clearHazardWindMps! * 3.6).toBeCloseTo(30);
  expect(turning.status).toBe(STATUS_VALID);
  const exact = rateWinds([[100, 10], [460, 39.6], [550, 36], ...above()]);
  expect(exact.input.clearHazardWindMps! * 3.6).toBe(38);
  expect(exact.reason.factor).toBe('wind-aloft');
});

it('retains observations and bracketed boundaries across missing levels and truncated winds', () => {
  for (const { levels, expected } of [
    { levels: [[100, 10], [450, null], [700, 30], ...above()], expected: 30 },
    { levels: [[100, null], [450, 43], [700, 30], ...above()], expected: 40.4 },
    { levels: [[100, 10], [450, 43], [700, 30], ...above(null, null)], expected: 40.4 }
  ] satisfies { levels: WindLevel[]; expected: number }[]) {
    const { input } = rateWinds(levels);
    expect(input.windProfileMissing).toBe(true);
    expect(input.clearHazardWindMps! * 3.6).toBeCloseTo(expected);
  }
});

it('rates the strongest level wind inside the climb, not only the summaries around it', () => {
  const rate = (jetMps: number, ridgeAglM?: number) =>
    rateWinds([[100, 14.4], [500, 14.4], [800, 14.4], ...above(jetMps * 3.6)], ridgeAglM);
  // 12 m/s at one level moves the boundary-layer mean too little to cost a star on its own.
  const calm = rate(4), jet = rate(12);
  expect(calm.top).toBeGreaterThan(2000);
  expect(jet.top).toBe(calm.top);
  expect(jet.stars).toBeLessThan(calm.stars - 2);
  // 11 m/s (39.6 km/h) at 1,500 m AGL: a near-terrain ½★ gale caution under a 1,200 m ridge (clearance 1,700 m), clear wind
  // under the 40 km/h mountain caution over a 1,000 m ridge (clearance 1,500 m); 14 m/s (50.4 km/h) under the ridge or only
  // 600 m above a 1,000 m ridge stays hard, while crossing 50 km/h >= 1,000 m above a 550 m ridge softens to ½★.
  expect([rate(11), rate(11, 1100), rate(11, 900)].map(cell => Boolean(cell.reason.checks & soaring.STAR_CHECK_WIND_ALOFT))).toEqual([false, true, false]);
  expect([rate(14), rate(14, 1100), rate(14, 900), rate(14, 450)].map(cell => cell.status)).toEqual([STATUS_VALID, STATUS_NO_LIFT, STATUS_NO_LIFT, STATUS_VALID]);
});

it('keeps positive thermal velocity below the map sink threshold', () => {
  const { frame, mask, coverage } = fixture();
  frame.sensibleHeatFluxWm2.fill(1); frame.latentHeatFluxWm2.fill(0);
  const fields = deriveFrame(frame, mask, { layers: LAYER_IDS, nativeCoverage: coverage, starModel: STAR_MODEL });
  const slot = sparseCoverageLookup(coverage, 0, 0)!.offset;
  expect(fields['thermal-velocity']!.flags[slot] & STATUS_MASK).toBe(STATUS_VALID);
  expect(fields['thermal-velocity']!.values[slot]).toBeGreaterThan(0);
  expect(fields['thermal-velocity']!.values[slot]).toBeLessThan(1.2);
  expect(fields['thermal-top-msl']!.values[slot]).toBeGreaterThan(frame.terrainM[0]!);
  expect(fields['usable-lift-agl']!.flags[0] & STATUS_MASK).toBe(STATUS_NO_LIFT);
});

it('stores native fields in sparse block order and leaves the input arrays intact', () => {
  const { frame, mask, coverage } = fixture();
  frame.temp2mK.set([298.15, 299.15, 300.15, 301.15]);
  const before = frame.temp2mK.slice();
  const fields = deriveFrame(frame, mask, { layers: ['sfc-temp-c', 'mslp-hpa'], nativeCoverage: coverage });
  expect(fields['sfc-temp-c']!.values).toHaveLength(frame.activeIndices.length);
  for (let i = 0; i < frame.activeIndices.length; i++) {
    const index = frame.activeIndices[i]!, slot = sparseCoverageLookup(coverage, index % 32, Math.floor(index / 32))!.offset;
    expect(fields['sfc-temp-c']!.values[slot]).toBeCloseTo(25 + i, 4);
    expect(fields['mslp-hpa']!.values[slot]).toBeCloseTo(1013.25, 3);
  }
  expect(frame.temp2mK).toEqual(before);
});

it('preserves per-field missingness without erasing independent surface observations', () => {
  const { frame, mask, coverage } = fixture();
  frame.auxSurface!.u10mMps!.missing[0] = 1;
  frame.missing.surfacePressure[0] = 1;
  const fields = deriveFrame(frame, mask, { layers: ['wind-10m-u', 'wind-10m-v', 'sfc-temp-c', 'surface-lcl-msl'], nativeCoverage: coverage });
  const slot = sparseCoverageLookup(coverage, 0, 0)!.offset;
  expect((['wind-10m-u', 'surface-lcl-msl', 'wind-10m-v', 'sfc-temp-c'] as const).map(layer => fields[layer]!.flags[slot]))
    .toEqual([STATUS_UNAVAILABLE, STATUS_UNAVAILABLE, STATUS_VALID, STATUS_VALID]);
});

it('preserves lift float bytes when adding native diagnostics and cloud support', () => {
  const { frame, mask, coverage } = fixture();
  const baseline = deriveFrame(frame, mask, { layers: ['usable-lift-msl', 'usable-lift-agl'] });
  const enriched = deriveFrame(frame, mask, { layers: LAYER_IDS, nativeCoverage: coverage, starModel: STAR_MODEL });
  for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) {
    expect(new Uint8Array(enriched[layer]!.values.buffer)).toEqual(new Uint8Array(baseline[layer]!.values.buffer));
    const active = [...frame.activeIndices];
    expect(active.map(index => enriched[layer]!.flags[index]! & ~CLOUD_SUPPORT_MASK)).toEqual(active.map(index => baseline[layer]!.flags[index]));
  }
});

it('retains complete nighttime profiles per covered cell with independent optional fields', () => {
  const { frame, coverage } = fixture(3);
  frame.auxLevels!.rhPercent![1]!.missing[0] = 1;
  frame.missing.temp[2]![1] = 1;
  const reader = prepareNativeProfiles(frame, coverage);
  for (let i = 0; i < frame.activeIndices.length; i++) {
    const profile = readProfileRecord(reader.readRecord(frame.activeIndices[i]!));
    expect(profile).toMatchObject({ status: 'valid', modelTerrainM: 100, surfacePressureHpa: 1000 });
    expect(profile.levels).toHaveLength(4);
    if (i === 1) expect(profile.levels[2]).toMatchObject({ temperatureC: null, uWindMps: 6 });
    expect(profile.levels[0]!.uWindMps).toBe(4);
    expect(profile.levels[0]!.omegaPaS).toBeNull();
    if (i === 0) expect(profile.levels[1]!.dewPointC).toBeNull();
  }
  expect(() => reader.readRecord(1)).toThrow('not acquired');
});

it('reuses the checked profile index across independently borrowed frame records', () => {
  const { frame, coverage } = fixture(3), next = fixture(4).frame;
  next.tempK[0]![0] += 5;
  next.missing.temp[1]![0] = 1;
  const first = prepareNativeProfiles(frame, coverage), firstBytes = first.readRecord(0).slice();
  const reader = first.forFrame(next), nextBytes = reader.readRecord(0).slice();
  expect(nextBytes).toEqual(prepareNativeProfiles(next, coverage).readRecord(0));
  expect(readProfileRecord(nextBytes).levels[0]!.temperatureC).toBe(28);
  expect(readProfileRecord(nextBytes).levels[1]!.temperatureC).toBeNull();
  expect(first.readRecord(0)).toEqual(firstBytes);
  expect(reader.forFrame).toBe(first.forFrame);
  const mutated = fixture(5).frame;
  mutated.activeIndices[1] = 17;
  expect(() => reader.forFrame(mutated)).toThrow('prepared index');
  expect(() => reader.forFrame({ ...next, activeIndices: next.activeIndices.subarray(1) })).toThrow('prepared index');
  expect(() => reader.forFrame({ ...next, grid: { ...next.grid, width: 33 } })).toThrow('prepared index');
});

it('withholds negative gusts in output and halo, counting only rejected output cells', () => {
  const { frame } = fixture();
  const mask = cellMask(frame.grid, i => i === 32 ? 2 : frame.activeIndices.includes(i) ? 1 : 0);
  const coverage = sparseCoverageFromDense({ ...frame.grid, gridHash: 'a'.repeat(64), output: mask.output, halo: mask.halo });
  frame.auxSurface!.gust10mMps!.values.set([-1, 0, -1, 8]);
  const scalarRejections = {};
  const gust = deriveFrame(frame, mask, { layers: ['wind-gust-10m', 'star-rating'], nativeCoverage: coverage, scalarRejections, starModel: STAR_MODEL })['wind-gust-10m']!;
  for (const y of [0, 1]) {
    const slot = sparseCoverageLookup(coverage, 0, y)!.offset;
    expect(gust.flags[slot]).toBe(STATUS_UNAVAILABLE);
    expect(gust.values[slot]).toBeNaN();
  }
  expect(scalarRejections).toEqual({ 'wind-gust-10m': 1 });
});

it('keeps zero, missing, and out-of-range weather scalars independent of precipitation', () => {
  const { frame, mask, coverage } = fixture(3);
  frame.auxSurface!.cloudTotalPct!.values.set([0, 100, 100.1, Number.NaN]);
  frame.auxSurface!.cloudTotalPct!.missing.set([0, 0, 0, 1]);
  frame.auxSurface!.cloudLowPct!.values.set([100, -1e-4, -1, 40]);
  frame.auxSurface!.capeJkg!.values.set([0, 1e7, -1, 12]);
  frame.precipitationMmPerHour![2] = -5;
  frame.missing.precipitation![3] = 1;
  const scalarRejections: Partial<Record<LayerId, number>> = {};
  const fields = deriveFrame(frame, mask, { layers: ['cloud-cover-total', 'cloud-cover-low', 'cape-jkg', 'precip-rate'], nativeCoverage: coverage, scalarRejections });
  const slot = (ordinal: number) => {
    const index = frame.activeIndices[ordinal]!;
    return sparseCoverageLookup(coverage, index % 32, Math.floor(index / 32))!.offset;
  };
  const status = (layer: LayerId, ordinal: number) => fields[layer]!.flags[slot(ordinal)]! & STATUS_MASK;
  const value = (layer: LayerId, ordinal: number) => fields[layer]!.values[slot(ordinal)];
  expect([value('cloud-cover-total', 0), status('cloud-cover-total', 0), value('cloud-cover-total', 1), status('cloud-cover-total', 1),
    status('cloud-cover-total', 2), status('cloud-cover-total', 3), status('cloud-cover-low', 0), value('cloud-cover-low', 1), status('cloud-cover-low', 2),
    value('cape-jkg', 0), value('cape-jkg', 1), status('cape-jkg', 1), status('cape-jkg', 2)])
    .toEqual([0, STATUS_VALID, 100, STATUS_VALID, STATUS_UNAVAILABLE, STATUS_UNAVAILABLE, STATUS_VALID, expect.closeTo(-1e-4, 8), STATUS_UNAVAILABLE,
      0, 1e7, STATUS_VALID, STATUS_VALID]);
  // Negative CAPE (HRDPS's -1 where no parcel is buoyant) reads as none.
  expect(value('cape-jkg', 2)).toBe(0);
  expect(scalarRejections).toEqual({ 'cloud-cover-total': 1, 'cloud-cover-low': 1, 'precip-rate': 1 });
  const rain = fields['precip-rate']!;
  expect([rain.values[0], rain.flags[0], rain.flags[frame.activeIndices[2]!]! & STATUS_MASK, rain.flags[frame.activeIndices[3]!]! & STATUS_MASK])
    .toEqual([3, STATUS_VALID, STATUS_UNAVAILABLE, STATUS_UNAVAILABLE]);
});

it('tiers each column for the Cloud base Field: cumulus, spreads out, maybe within 200 m, blue', () => {
  const column = (over: Partial<Parameters<typeof cloudBaseBits>[0]> = {}) => ({ cumulus: false, overdeveloped: false, thermalVelocityMps: 1.5, thermalTopM: 1500, surfaceLclM: 2000, ...over });
  const tier = (over: Partial<Parameters<typeof cloudBaseBits>[0]> = {}, daylight = true) => cloudBaseBits(column(over), daylight, 0, 0) >> CLOUD_TIER_SHIFT & 3;
  expect(tier({ cumulus: true, thermalTopM: 2100 })).toBe(CLOUD_CUMULUS);
  expect(tier({ cumulus: true, overdeveloped: true, thermalTopM: 2100 })).toBe(CLOUD_SPREADS);
  // Overdeveloped without cumulus has its base above the thermals: blue.
  expect(tier({ overdeveloped: true })).toBe(CLOUD_BLUE);
  // Maybe is thermals 0–200 m short of the base, with thermals and daylight.
  expect([tier({ thermalTopM: 1800 }), tier({ thermalTopM: 1999 }), tier({ thermalTopM: 1799 }), tier({ thermalTopM: 2000 })]).toEqual([CLOUD_MAYBE, CLOUD_MAYBE, CLOUD_BLUE, CLOUD_BLUE]);
  expect([tier({ thermalTopM: 1900, thermalVelocityMps: 0 }), tier({ thermalTopM: 1900 }, false), tier({ thermalTopM: null })]).toEqual([CLOUD_BLUE, CLOUD_BLUE, CLOUD_BLUE]);
});

it('marks a base near the hilltops on any tier, only on land with relief, and marks land', () => {
  const column = { cumulus: false, overdeveloped: false, thermalVelocityMps: 1, thermalTopM: 1500, surfaceLclM: 2300 };
  const bits = (terrainM: number, ridgeM: number, over: Partial<typeof column> = {}, daylight = true) => cloudBaseBits({ ...column, ...over }, daylight, terrainM, ridgeM) & (CLOUD_HILLS | CLOUD_LAND);
  // Base 2,300 m, ridge 2,000 m: within the 400 m margin, ridge 800 m above the ground.
  expect(bits(1200, 2000)).toBe(CLOUD_HILLS | CLOUD_LAND);
  expect(bits(1200, 1900)).toBe(CLOUD_LAND);
  // Relief below 300 m, the sea (terrain at or below 1 m), no thermals, or night: no hatch.
  expect([bits(1800, 2000), bits(0, 2000), bits(1200, 2000, { thermalVelocityMps: 0 }), bits(1200, 2000, {}, false)]).toEqual([CLOUD_LAND, 0, CLOUD_LAND, CLOUD_LAND]);
  expect(bits(1200, 2000, { cumulus: true, thermalTopM: 2400 })).toBe(CLOUD_HILLS | CLOUD_LAND);
});

it('gives the surface-LCL field cloud bits on map frames only, and leaves its flags to the status', () => {
  const { frame, mask, coverage } = fixture(12), slot = sparseCoverageLookup(coverage, 0, 0)!.offset;
  const withStars = deriveFrame(frame, mask, { layers: LAYER_IDS, nativeCoverage: coverage, starModel: STAR_MODEL, cloudBits: true });
  const lcl = withStars['surface-lcl-msl']!;
  expect(lcl.cloud).toHaveLength(lcl.values.length);
  expect(lcl.cloud![slot]! & CLOUD_LAND).toBe(CLOUD_LAND);
  // Samples read the flags: status only, never the cloud bits.
  expect(lcl.flags[slot]).toBe(STATUS_VALID);
  // Sample-only frames skip the bits; asking for them without the star pass is an error.
  expect(deriveFrame(frame, mask, { layers: LAYER_IDS, nativeCoverage: coverage, starModel: STAR_MODEL })['surface-lcl-msl']!.cloud).toBeUndefined();
  expect(() => deriveFrame(frame, mask, { layers: ['surface-lcl-msl'], nativeCoverage: coverage, cloudBits: true })).toThrow('need the star pass');
});

it('exposes subInversionWindMps from starInput as a lazy callback matching inversion wind calculation', () => {
  const { frame } = fixture(12), n = frame.activeIndices.length;
  const values = (v: number) => new Float32Array(n).fill(v);
  const aux = (v: number): AuxField => ({ values: values(v), missing: new Uint8Array(n) });
  frame.terrainM.fill(800);
  frame.surfacePressurePa.fill(101325 * Math.exp(-800 / 8400));
  frame.temp2mK.fill(8 + 273.15);
  frame.sensibleHeatFluxWm2.fill(0);
  frame.latentHeatFluxWm2.fill(0);
  frame.hgtM = [920, 1050, 1250, 1600].map(values);
  frame.tempK = [9.0, 11.5, 10.0, 7.5].map(t => values(t + 273.15));
  frame.pressureLevelsHpa = [920, 1050, 1250, 1600].map(h => 1013.25 * Math.exp(-h / 8400));
  frame.missing.hgt = frame.hgtM.map(() => new Uint8Array(n));
  frame.missing.temp = frame.tempK.map(() => new Uint8Array(n));
  frame.auxSurface!.u10mMps = aux(3);
  frame.auxSurface!.v10mMps = aux(0);
  frame.auxLevels = { rhPercent: [40, 40, 40, 40].map(aux), uWindMps: [4.0, 6.5, 15.0, 15.0].map(aux), vWindMps: [0, 0, 0, 0].map(aux) };
  const reader = columnReader(frame);
  const count = reader.read(0);
  reader.input.daylight = true;
  const diagnostic = soaring.deriveNativeColumnDiagnostics(reader.input, count);
  const input = starInput(frame, 0, reader.input, count, diagnostic, { ridgeM: 1020, reliefM: 600 }, true);
  expect(typeof input.subInversionWindMps).toBe('function');
  const resolved = (input.subInversionWindMps as () => number | null)();
  // Lid sits at ridgeM = 1020 m between 920 m (4.0 m/s) and 1050 m (6.5 m/s): 4.0 + (100/130) * 2.5.
  expect(resolved).toBeCloseTo(4 + (100 / 130) * 2.5, 5);
  expect(soaring.rateStarColumn(input, STAR_MODEL, true))
    .toEqual(soaring.rateStarColumn({ ...input, subInversionWindMps: resolved }, STAR_MODEL, true));
});
