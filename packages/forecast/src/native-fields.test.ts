import { expect, it } from 'vitest';
import { CLOUD_SUPPORT_MASK, LAYER_IDS, STATUS_MASK, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID,
  setBit, sparseCoverageFromDense, sparseCoverageLookup, type CoverageMask, type Grid, type LayerId } from '@av/contracts';
import { normalizedFixtureFrame } from '../../../scripts/fixtures/normalized-provider.js';
import { requiredAuxiliaryFields } from './direct-scalars.js';
import { deriveFrame } from './frame.js';
import { validateNormalizedFrame } from './inputs.js';
import { prepareNativeProfiles } from './native-fields.js';
import { readProfileRecord } from './profile-pack.js';
import type { AuxField } from './inputs.js';

const STAR_MODEL = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0 } as const;

function fixture(hour = 12) {
  const grid: Grid = { kind: 'regular-latlon', earthRadiusM: 6371229, width: 32, height: 2,
    lon0: 0, lat0: 1, dx: 0.1, dy: -0.1, wrapLongitude: false };
  const active = Uint32Array.of(0, 16, 32, 48), frame = normalizedFixtureFrame(grid, active, '2026-06-21T00:00:00Z', hour, 1);
  const values = (value: number) => new Float32Array(active.length).fill(value);
  const aux = (value: number): AuxField => ({ values: values(value), missing: new Uint8Array(active.length) });
  const mask: CoverageMask = { grid, output: new Uint8Array(8), halo: new Uint8Array(8), tiles: Uint8Array.of(1), maxZoom: 0 };
  for (const index of active) setBit(mask.output, index);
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
  for (const layer of ['sfc-temp-c', 'sfc-dewpoint-c', 'surface-lcl-msl', 'cape-jkg', 'cloud-cover-total', 'bl-mean-wind-u', 'bl-mean-wind-v'] as const) {
    expect(fields[layer]!.flags[slot] & STATUS_MASK).toBe(STATUS_VALID);
    expect(Number.isFinite(fields[layer]!.values[slot])).toBe(true);
  }
  expect(fields['thermal-velocity']!.values[slot]).toBe(0);
  expect(fields['thermal-top-msl']!.values[slot]).toBe(100);
  expect(fields['thermal-velocity']!.flags[slot] & CLOUD_SUPPORT_MASK).toBe(0);
  expect(fields['usable-lift-agl']!.flags[0]).toBe(STATUS_NO_LIFT);
  expect(fields['precip-rate']!.flags[0]).toBe(STATUS_VALID);
  expect(fields['precip-rate']!.values[0]).toBe(3);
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
    expect(fields['thermal-top-msl']!.flags[slot] & STATUS_MASK).toBe(missingColumn ? STATUS_UNAVAILABLE : STATUS_VALID);
    expect(fields['thermal-velocity']!.flags[slot] & STATUS_MASK).toBe(missing === 'flux' ? STATUS_VALID : STATUS_UNAVAILABLE);
    if (missingColumn) expect(fields['thermal-top-msl']!.values[slot]).toBeNaN();
    else expect(fields['thermal-top-msl']!.values[slot]).toBe(100);
    if (missing === 'flux') expect(fields['thermal-velocity']!.values[slot]).toBe(0);
    else expect(fields['thermal-velocity']!.values[slot]).toBeNaN();
    expect(fields['wind-10m-u']!.flags[slot]).toBe(STATUS_VALID);
    expect(fields['wind-10m-u']!.values[slot]).toBe(3);
    expect(fields['cloud-cover-total']!.values[slot]).toBe(60);
    expect(fields['precip-rate']!.values[0]).toBe(3);
    expect(fields['usable-lift-agl']!.flags[0]).toBe(STATUS_NO_LIFT);
    expect(fields['sfc-temp-c']!.flags[slot]).toBe(missing === 'surface-temperature' ? STATUS_UNAVAILABLE : STATUS_VALID);
    expect(fields['bl-mean-wind-u']!.flags[slot]).toBe(missing === 'level-height' ? STATUS_UNAVAILABLE : STATUS_VALID);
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
  expect(stars.surface).toEqual(['u10mMps', 'v10mMps', 'gust10mMps', 'pblHeightM', 'capeJkg', 'cloudLowPct']);
  expect(stars.levels).toEqual(expect.arrayContaining(['spfhKgKg', 'rhPercent', 'uWindMps', 'vWindMps']));
  for (const layers of [['star-rating'], ['bl-convergence']] as LayerId[][]) {
    const { frame } = fixture();
    delete frame.precipitationMmPerHour; delete frame.missing.precipitation;
    expect(() => validateNormalizedFrame(frame, frame.activeIndices, frame.grid, frame.hgtM.length, layers)).toThrow();
  }
});

it('rates the strongest level wind inside the climb, not only the summaries around it', () => {
  const heights = [200, 600, 900, 1200, 1600, 2000, 2600, 3200];
  const rate = (jetMps: number) => {
    const { frame, mask, coverage } = fixture(), n = frame.activeIndices.length;
    const values = (value: number) => new Float32Array(n).fill(value), aux = (value: number): AuxField => ({ values: values(value), missing: new Uint8Array(n) });
    // Dry-adiabatic 1 K cooler than the parcel to 2 km, isothermal above: a deep climb with one thin jet inside it.
    const temps = heights.map(h => 30 - 9.8 * (Math.min(h, 2000) - 100) / 1000 - 1);
    frame.precipitationMmPerHour!.fill(0); frame.temp2mK.fill(303.15);
    frame.hgtM = heights.map(values); frame.tempK = temps.map(t => values(t + 273.15));
    frame.pressureLevelsHpa = heights.map(h => 1000 * Math.exp(-h / 8400));
    frame.missing.hgt = heights.map(() => new Uint8Array(n)); frame.missing.temp = heights.map(() => new Uint8Array(n));
    frame.auxLevels = { rhPercent: heights.map(() => aux(50)), uWindMps: heights.map(h => aux(h === 1600 ? jetMps : 4)), vWindMps: heights.map(() => aux(0)) };
    const fields = deriveFrame(frame, mask, { layers: LAYER_IDS, nativeCoverage: coverage, starModel: STAR_MODEL });
    const slot = sparseCoverageLookup(coverage, 0, 0)!.offset;
    return { stars: fields['star-rating']!.values[slot]!, top: fields['thermal-top-msl']!.values[slot]! };
  };
  // 12 m/s at one level moves the boundary-layer mean too little to cost a star on its own.
  const calm = rate(4), jet = rate(12);
  expect(calm.top).toBeGreaterThan(2000);
  expect(jet.top).toBe(calm.top);
  expect(jet.stars).toBeLessThan(calm.stars - 2);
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
  expect(fields['wind-10m-u']!.flags[slot]).toBe(STATUS_UNAVAILABLE);
  expect(fields['surface-lcl-msl']!.flags[slot]).toBe(STATUS_UNAVAILABLE);
  expect(fields['wind-10m-v']!.flags[slot]).toBe(STATUS_VALID);
  expect(fields['sfc-temp-c']!.flags[slot]).toBe(STATUS_VALID);
});

it('preserves lift float bytes when adding native diagnostics and cloud support', () => {
  const { frame, mask, coverage } = fixture();
  const baseline = deriveFrame(frame, mask, { layers: ['usable-lift-msl', 'usable-lift-agl'] });
  const enriched = deriveFrame(frame, mask, { layers: LAYER_IDS, nativeCoverage: coverage, starModel: STAR_MODEL });
  for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) {
    expect(new Uint8Array(enriched[layer]!.values.buffer)).toEqual(new Uint8Array(baseline[layer]!.values.buffer));
    for (const index of frame.activeIndices) expect(enriched[layer]!.flags[index]! & ~CLOUD_SUPPORT_MASK).toBe(baseline[layer]!.flags[index]);
  }
});

it('retains complete nighttime profiles per covered cell with independent optional fields', () => {
  const { frame, coverage } = fixture(3);
  frame.auxLevels!.rhPercent![1]!.missing[0] = 1;
  frame.missing.temp[2]![1] = 1;
  const reader = prepareNativeProfiles(frame, coverage);
  for (let i = 0; i < frame.activeIndices.length; i++) {
    const profile = readProfileRecord(reader.readRecord(frame.activeIndices[i]!));
    expect(profile.status).toBe('valid');
    expect(profile.modelTerrainM).toBe(100);
    expect(profile.surfacePressureHpa).toBe(1000);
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
  expect(fields['cloud-cover-total']!.values[slot(0)]).toBe(0);
  expect(fields['cloud-cover-total']!.flags[slot(0)] & STATUS_MASK).toBe(STATUS_VALID);
  expect(fields['cloud-cover-total']!.values[slot(1)]).toBe(100);
  expect(fields['cloud-cover-total']!.flags[slot(1)] & STATUS_MASK).toBe(STATUS_VALID);
  expect(fields['cloud-cover-total']!.flags[slot(2)] & STATUS_MASK).toBe(STATUS_UNAVAILABLE);
  expect(fields['cloud-cover-total']!.flags[slot(3)] & STATUS_MASK).toBe(STATUS_UNAVAILABLE);
  expect(fields['cloud-cover-low']!.flags[slot(0)] & STATUS_MASK).toBe(STATUS_VALID);
  expect(fields['cloud-cover-low']!.values[slot(1)]).toBeCloseTo(-1e-4, 8);
  expect(fields['cloud-cover-low']!.flags[slot(2)] & STATUS_MASK).toBe(STATUS_UNAVAILABLE);
  expect(fields['cape-jkg']!.values[slot(0)]).toBe(0);
  expect(fields['cape-jkg']!.values[slot(1)]).toBe(1e7);
  expect(fields['cape-jkg']!.flags[slot(1)] & STATUS_MASK).toBe(STATUS_VALID);
  expect(fields['cape-jkg']!.flags[slot(2)] & STATUS_MASK).toBe(STATUS_UNAVAILABLE);
  expect(scalarRejections['cloud-cover-total']).toBe(1);
  expect(scalarRejections['cloud-cover-low']).toBe(1);
  expect(scalarRejections['cape-jkg']).toBe(1);
  expect(scalarRejections['precip-rate']).toBe(1);
  expect(fields['precip-rate']!.values[0]).toBe(3);
  expect(fields['precip-rate']!.flags[0]).toBe(STATUS_VALID);
  expect(fields['precip-rate']!.flags[frame.activeIndices[2]!] & STATUS_MASK).toBe(STATUS_UNAVAILABLE);
  expect(fields['precip-rate']!.flags[frame.activeIndices[3]!] & STATUS_MASK).toBe(STATUS_UNAVAILABLE);
});
