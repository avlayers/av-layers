import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { canonicalGridJson, planWholeDomainGrid, setBit, sparseCoverageFromDense, sparseCoverageLookup, STATUS_MASK, STATUS_NO_LIFT, STATUS_UNAVAILABLE,
  STATUS_VALID, SUPPORT_PARCEL_CROSSING, SUPPORT_PROFILE_TOP, type Grid, type RegularLatLonGrid } from '@av/contracts';
import { normalizedFixtureFrame } from '../../../scripts/fixtures/normalized-provider.js';
import { cellMask, latlon } from '../../../tests/science-fixtures.js';
import { saturationVaporPressureHpa } from '@av/thermodynamics';
import { THERMODYNAMIC_CONSTANTS } from '@av/thermodynamics/constants';
import { clearanceCell } from './clearance-cell.js';
import { deriveFrame, FRAME_BRANCH } from './frame.js';
import type { NormalizedFrame } from './inputs.js';
import { preparePackedTerrainColumns, terrainColumnDaylightBufferBytes, type TerrainColumnNativeClearance } from './refinement.js';

const grid = latlon(), mask = cellMask(grid);
const day = { intervalStart: '2026-03-20T11:00:00Z', validTime: '2026-03-20T12:00:00Z' };
const night = { intervalStart: '2026-03-19T23:00:00Z', validTime: '2026-03-20T00:00:00Z' };

function frame() {
  const value = normalizedFixtureFrame(grid, Uint32Array.of(0), '2026-03-20T00:00:00Z', 12, 1);
  [value.terrainM[0], value.temp2mK[0], value.surfacePressurePa[0], value.specificHumidity2mKgKg[0], value.sensibleHeatFluxWm2[0], value.latentHeatFluxWm2[0]] =
    [1000, 293.15, 100000, 0.005, 200, 0];
  value.pressureLevelsHpa = [900, 850, 800, 750, 700];
  value.hgtM = [1500, 2000, 2500, 3000, 3500].map(h => Float32Array.of(h));
  value.tempK = [16, 13, 10, 7, 4].map(t => Float32Array.of(t + 273.15));
  value.missing.hgt = value.hgtM.map(() => Uint8Array.of(0));
  value.missing.temp = value.tempK.map(() => Uint8Array.of(0));
  return value;
}

/** `frame()` with surface pressure and levels raised so fine ground below 1000 m needs a below-ground bridge. */
function raisedFrame() {
  const value = frame();
  value.surfacePressurePa[0] = 90000;
  value.pressureLevelsHpa = [850, 800, 750, 700, 650];
  return value;
}

/**
 * Packed columns over `native` refined by `k` that cover the fine `cells` [x, y]. `derive` takes one elevation per cell
 * (NaN is invalid DEM), probes by cell position, and returns fields and probes in cell order.
 */
function columns(native: Grid, k: number, cells: readonly (readonly [number, number])[], active: Uint32Array, maxLevels: number,
  clearanceFallback?: 'unsupported' | 'none') {
  const plan = planWholeDomainGrid(native, k), { width, height } = plan.fine;
  const output = new Uint8Array(Math.ceil(width * height / 8));
  for (const [x, y] of cells) setBit(output, y * width + x);
  const gridHash = createHash('sha256').update(canonicalGridJson(plan.fine)).digest('hex');
  const coverage = sparseCoverageFromDense({ ...plan.fine, gridHash, output, halo: new Uint8Array(output.length) });
  const prepared = preparePackedTerrainColumns(plan, coverage, active, maxLevels, { clearanceFallback, maxBytes: 10_000_000, expectedGridHash: gridHash });
  const offsets = cells.map(([x, y]) => sparseCoverageLookup(coverage, x, y)!.offset), globals = cells.map(([x, y]) => y * width + x);
  const total = coverage.offsets[coverage.blockIds.length]!;
  return {
    derive(frame: NormalizedFrame, elevations: number | readonly number[], time: typeof day,
      options: { daylightOnly?: boolean; probeIndices?: number[]; nativeClearance?: TerrainColumnNativeClearance } = {}) {
      const terrain = { elevationM: new Float32Array(total), valid: new Uint8Array(total) };
      offsets.forEach((offset, i) => {
        const h = typeof elevations === 'number' ? elevations : elevations[i]!;
        terrain.elevationM[offset] = h; terrain.valid[offset] = Number.isNaN(h) ? 0 : 1;
      });
      const result = prepared.derive(frame, terrain, time, { ...options, probeIndices: options.probeIndices?.map(i => globals[i]!) });
      const pick = ({ values, flags }: { values: Float32Array; flags: Uint8Array }) =>
        ({ values: Float32Array.from(offsets, o => values[o]!), flags: Uint8Array.from(offsets, o => flags[o]!) });
      return { ...result, fields: { 'usable-lift-msl': pick(result.fields['usable-lift-msl']), 'usable-lift-agl': pick(result.fields['usable-lift-agl']) },
        probes: (options.probeIndices ?? []).map(i => result.probes.find(probe => probe.index === globals[i])!) };
    }
  };
}

/** Columns over the one-cell `frame()` grid. */
const single = (maxLevels = 5, clearanceFallback?: 'unsupported' | 'none') => columns(grid, 1, [[0, 0]], Uint32Array.of(0), maxLevels, clearanceFallback);

/** Native convective clearance with a uniform ceiling on every native cell. */
function nativeClearance(ceilingMslM = 2000, native: Grid = grid) {
  const cells = native.width * native.height;
  return { validTime: day.validTime, grid: native, flags: new Uint8Array(cells).fill(STATUS_VALID | SUPPORT_PROFILE_TOP), diagnostics: {
    ceilingMslM: new Float32Array(cells).fill(ceilingMslM), buoyancyM2S3: new Float32Array(cells).fill(1),
    branch: new Uint8Array(cells).fill(FRAME_BRANCH.profileTop) } };
}

/** The clearance AGL a uniform `nativeClearance(ceilingMslM)` yields at `height`. */
function clearanceAgl(height: number, ceilingMslM = 2000) {
  const { diagnostics, flags } = nativeClearance(ceilingMslM), out = { msl: 0, agl: 0, flags: 0 };
  clearanceCell(diagnostics, flags, Uint32Array.of(0), Float64Array.of(1), 0, 1, height, out);
  return out.agl;
}

it('preserves native bytes for one donor at its own terrain', () => {
  const input = frame(), native = deriveFrame(input, mask, { daylightOnly: false });
  const result = single().derive(input, 1000, day, { daylightOnly: false });
  for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) {
    expect(result.fields[layer].values).toEqual(native[layer]!.values);
    expect(result.fields[layer].flags).toEqual(native[layer]!.flags);
  }
});

it('resolves an analytic profile with the native surface excess', () => {
  const input = frame(), options = { daylightOnly: false, probeIndices: [0] };
  const control = single().derive(input, 2000, day, options);
  expect(control.probes[0]!.depthM).toBeCloseTo(263.1578947, 1);
  expect(control.probes[0]!.surfacePressurePa!).toBeLessThan(input.surfacePressurePa[0]);
});

it('skips weather admission in darkness and resets donor cache for every frame', () => {
  const input = frame(), prepared = single();
  input.missing.temp[1]![0] = 1;
  const dark = prepared.derive(input, 1000, night);
  expect(dark.metrics.dark).toBe(1);
  expect(dark.fields['usable-lift-agl'].flags[0]).toBe(STATUS_NO_LIFT);
  const bad = prepared.derive(input, 1000, day, { daylightOnly: false });
  expect(bad.metrics.missingDonor).toBe(1);
  expect(bad.fields['usable-lift-agl'].flags[0] & STATUS_MASK).toBe(STATUS_UNAVAILABLE);
  input.missing.temp[1]![0] = 0;
  const good = prepared.derive(input, 1000, day, { daylightOnly: false });
  expect(good.metrics.valid + good.metrics.noLift).toBe(1);
  input.activeIndices[0] = 1;
  expect(() => prepared.derive(input, 1000, day)).toThrow(/identity/);
});

it('preserves native output and missing-pressure screening for model-level columns', () => {
  const source = frame();
  const pressurePa = source.pressureLevelsHpa!.map(p => Float32Array.of(p * 100));
  const input = { ...source, pressureLevelsHpa: undefined, pressurePa,
    missing: { ...source.missing, pressure: pressurePa.map(() => Uint8Array.of(0)) } };
  const prepared = single();
  const result = prepared.derive(input, 1000, day, { daylightOnly: false });
  const native = deriveFrame(input, mask, { daylightOnly: false });
  expect(result.fields['usable-lift-agl']).toEqual(native['usable-lift-agl']);
  input.missing.pressure[1]![0] = 1;
  const missing = prepared.derive(input, 1000, day, { daylightOnly: false });
  expect(missing.metrics.missingDonor).toBe(1);
});

it('enforces the bridge bound without rejecting an admitted synthetic gap', () => {
  const input = raisedFrame(), prepared = single();
  expect(prepared.derive(input, -500, day, { daylightOnly: false }).metrics.belowGroundBridgeExceeded).toBe(1);
  const admitted = prepared.derive(input, 100, day, { daylightOnly: false, probeIndices: [0] });
  expect(admitted.metrics.belowGroundBridge).toBe(1);
  expect(admitted.metrics.valid + admitted.metrics.noLift).toBe(1);
  expect(admitted.probes[0]!.surfacePressurePa!).toBeGreaterThan(90000);
  expect(admitted.probes[0]!.surfaceTemperatureK!).toBeGreaterThan(input.temp2mK[0]);
});

it('validates raw donors before a non-convective flux decision', () => {
  const input = frame(), prepared = single();
  input.sensibleHeatFluxWm2[0] = -100;
  input.hgtM[1]![0] = 2600;
  const result = prepared.derive(input, 1100, day, { daylightOnly: false });
  expect(result.metrics.invalidDonorInput).toBe(1);
  input.hgtM[1]![0] = 2000;
  input.latentHeatFluxWm2[0] = 3000;
  const latent = prepared.derive(input, 1100, day, { daylightOnly: false, probeIndices: [0] });
  expect(latent.probes[0]!.branch).not.toBe('non-convective');
});

/** Four active donors on a 4x2 native grid; `at` prepares columns at fine points given in native lon/lat. */
function sparseFixture(targetLon = 1.5, targetLat = 0.5) {
  const sourceGrid: RegularLatLonGrid = { ...grid, width: 4, height: 2, lat0: 1 };
  const active = Uint32Array.of(1, 2, 5, 6), sourceMask = cellMask(sourceGrid, index => active.includes(index) ? 1 : 0);
  const at = (maxLevels: number, clearanceFallback?: 'unsupported', points: readonly (readonly [number, number])[] = [[targetLon, targetLat]]) =>
    columns(sourceGrid, 4, points.map(([lon, lat]) => [lon * 4, (1 - lat) * 4] as const), active, maxLevels, clearanceFallback);
  const input = normalizedFixtureFrame(sourceGrid, active, '2026-03-20T00:00:00Z', 12, 1);
  input.terrainM.set([100, 200, 300, 400]);
  input.temp2mK.fill(293.15);
  input.specificHumidity2mKgKg.fill(0.005);
  input.hgtM = [800, 1300, 1800].map(height => new Float32Array(4).fill(height));
  input.tempK = [289, 285, 280].map(temperature => new Float32Array(4).fill(temperature));
  return { input, active, sourceMask, at };
}

it('maps sparse global contributors to compact slots and conserves RH at zero displacement', () => {
  const { input, active, at } = sparseFixture();
  // Level donors: a donor above the fine ground carries less of the surface state, which would displace it.
  input.terrainM.fill(250);
  const prepared = at(3);
  const result = prepared.derive(input, 250, day, { daylightOnly: false, probeIndices: [0] });
  expect(result.daylightBufferBytes).toBe(0);
  const probe = result.probes[0]!;
  expect(probe).toMatchObject({ donorIndices: [1, 2, 5, 6], donorWeights: [0.25, 0.25, 0.25, 0.25], referenceTerrainM: 250 });
  const relativeHumidity = (q: number, p: number, t: number) => {
    const r = q / (1 - q);
    return p / 100 * r / (THERMODYNAMIC_CONSTANTS.waterDryAirMolarMassRatio + r) / saturationVaporPressureHpa(t - 273.15);
  };
  expect(relativeHumidity(probe.humidityKgKg!, probe.surfacePressurePa!, probe.surfaceTemperatureK!))
    .toBeCloseTo(relativeHumidity(input.specificHumidity2mKgKg[0]!, input.surfacePressurePa[0]!, input.temp2mK[0]!), 10);
  expect(probe.surfacePressurePa).toBe(input.surfacePressurePa[0]);
  const low = prepared.derive(input, 200, day, { daylightOnly: false, probeIndices: [0] });
  const high = prepared.derive(input, 300, day, { daylightOnly: false, probeIndices: [0] });
  expect(low.probes[0]!.surfacePressurePa!).toBeGreaterThan(probe.surfacePressurePa!);
  expect(high.probes[0]!.surfacePressurePa!).toBeLessThan(probe.surfacePressurePa!);
  active[0] = 0;
  expect(() => prepared.derive(input, 250, day)).toThrow(/identity/);
});

it('ignores zero-weight missing donors but rejects a missing positive-weight donor', () => {
  const { input, at } = sparseFixture(1, 1);
  input.missing.temp[0]![1] = 1;
  const prepared = at(3);
  const result = prepared.derive(input, 100, day, { daylightOnly: false, probeIndices: [0] });
  expect(result.probes[0]!.donorIndices).toEqual([1]);
  expect(result.metrics.valid + result.metrics.noLift).toBe(1);
  const middle = sparseFixture();
  middle.input.missing.temp[0]![1] = 1;
  const missing = middle.at(3).derive(middle.input, 250, day, { daylightOnly: false });
  expect(missing.metrics.missingDonor).toBe(1);
});

it('does not access weather for dark supported cells', () => {
  const input = frame(), prepared = single();
  Object.defineProperty(input, 'tempK', { get() { throw new Error('weather accessed'); } });
  const result = prepared.derive(input, 1000, night);
  expect(result.metrics.dark).toBe(1);
  expect(result.fields['usable-lift-msl'].values[0]).toBe(1000);
  expect(prepared.derive(input, NaN, night).metrics.invalidDem).toBe(1);
});

it('preserves dry-neutral profile-anomaly crossing across elevations', () => {
  const input = frame();
  input.tempK = [1500, 2000, 2500, 3000, 3500].map(h => Float32Array.of(273.15 + 19 - 0.0098 * (Math.min(h, 3000) - 1000)));
  const prepared = single();
  const options = { daylightOnly: false, probeIndices: [0] };
  const low = prepared.derive(input, 1500, day, options).probes[0]!;
  const high = prepared.derive(input, 2000, day, options).probes[0]!;
  expect(low.depthM! + 1500).toBeCloseTo(3102.040816, 1);
  expect(high.depthM! + 2000).toBeCloseTo(3102.040816, 1);
});

it.each(['isobaric', 'model-levels'] as const)('matches frozen native golden bytes in %s identity', coordinate => {
  const source = normalizedFixtureFrame(grid, Uint32Array.of(0), '2026-11-03T12:00:00Z', 21, 1);
  const pressures = source.pressureLevelsHpa!.map(p => Float32Array.of(p * 100));
  const input = coordinate === 'isobaric' ? source : { ...source, pressureLevelsHpa: undefined, pressurePa: pressures,
    missing: { ...source.missing, pressure: pressures.map(() => Uint8Array.of(0)) } };
  const { fields } = single(3).derive(input, 100, day, { daylightOnly: false });
  expect(fields).toMatchObject({ 'usable-lift-msl': { values: Float32Array.of(1253.84619140625), flags: Uint8Array.of(4) },
    'usable-lift-agl': { values: Float32Array.of(1153.84619140625), flags: Uint8Array.of(4) } });
});

it('charges regular and projected daylight buffers for the actual timestamp count', () => {
  const regular = { ...grid, width: 8, height: 7 };
  const projected = { kind: 'lambert-conformal' as const, earthRadiusM: 6371229, width: 8, height: 7,
    centralMeridianDeg: 10, latitudeOfOriginDeg: 40, standardParallel1Deg: 38, standardParallel2Deg: 42,
    x0M: 0, y0M: 0, dxM: 1000, dyM: -1000, wrapLongitude: false as const };
  expect([regular, projected].flatMap(target => [0, 1, 3].map(count => terrainColumnDaylightBufferBytes(target, count))))
    .toEqual([0, 16 * 7 + 8 * 8 + 16, 16 * 7 + 24 * 8 + 48, 0, 24, 72]);
  const input = frame(), prepared = single();
  expect(prepared.derive(input, 1000, day).daylightBufferBytes).toBe(88);
  expect(prepared.derive(input, 1000, { intervalStart: day.validTime, validTime: day.validTime }).daylightBufferBytes).toBe(40);
  expect(prepared.derive(input, 1000, day, { daylightOnly: false }).daylightBufferBytes).toBe(0);
  const projectedGrid = { ...projected, width: 1, height: 1 };
  const projectedInput = normalizedFixtureFrame(projectedGrid, Uint32Array.of(0), '2026-03-20T00:00:00Z', 12, 1);
  const projectedPrepared = columns(projectedGrid, 1, [[0, 0]], projectedInput.activeIndices, 3);
  expect(projectedPrepared.derive(projectedInput, 100, day).daylightBufferBytes).toBe(72);
  expect(projectedPrepared.derive(projectedInput, 100, { intervalStart: day.validTime, validTime: day.validTime }).daylightBufferBytes).toBe(24);
});

it.each(['isobaric', 'model-levels'] as const)('matches pre-extraction branch goldens in %s at native terrain', coordinate => {
  const cases = [
    { name: 'stable', temperatures: [17, 12, 7], msl: '0000c842', agl: '00000000', flag: 1, branch: 4 },
    { name: 'neutral', temperatures: [15.1, 10.2, 5.3], msl: '0000c844', agl: '0080bb44', flag: 8, branch: 3 },
    { name: 'crossing', temperatures: [13, 9, 8], msl: '14bb9c44', agl: '143b9044', flag: 4, branch: 2 },
    { name: 'profile-top', temperatures: [10, 0, -10], msl: '0000c844', agl: '0080bb44', flag: 8, branch: 3 },
    { name: 'missing', temperatures: [13, 9, 8], msl: '0000c07f', agl: '0000c07f', flag: 2, branch: 0 }
  ];
  for (const item of cases) {
    const source = normalizedFixtureFrame(grid, Uint32Array.of(0), '2026-06-21T00:00:00Z', 12, 1);
    source.tempK.forEach((level, i) => { level[0] = 273.15 + item.temperatures[i]!; });
    if (item.name === 'missing') source.missing.temp[1]![0] = 1;
    const pressure = source.pressureLevelsHpa!.map(value => Float32Array.of(value * 100));
    const input = coordinate === 'isobaric' ? source : { ...source, pressureLevelsHpa: undefined, pressurePa: pressure,
      missing: { ...source.missing, pressure: pressure.map(() => Uint8Array.of(0)) } };
    const diagnostics = { ceilingMslM: new Float32Array(1), buoyancyM2S3: new Float32Array(1), branch: new Uint8Array(1) };
    const native = deriveFrame(input, mask, { daylightOnly: false, diagnostics });
    expect(diagnostics.branch[0], item.name).toBe(item.branch);
      const refined = single(3)
        .derive(input, 100, day, { daylightOnly: false });
      for (const [layer, expected] of [['usable-lift-msl', item.msl], ['usable-lift-agl', item.agl]] as const) {
        expect(Buffer.from(native[layer]!.values.buffer).toString('hex'), item.name).toBe(expected);
        expect(Buffer.from(refined.fields[layer].values.buffer).toString('hex'), item.name).toBe(expected);
        expect(native[layer]!.flags[0], item.name).toBe(item.flag);
        expect(refined.fields[layer].flags[0], item.name).toBe(item.flag);
      }
  }
});

it('uses both original surface anomalies while excluding an unsupported high donor at fine ground', () => {
  const { input, at } = sparseFixture(1.5, 1);
  input.terrainM.set([800, 2800, 800, 2800]);
  input.temp2mK.fill(293.15);
  input.pressureLevelsHpa = [950, 900, 850, 800, 750, 700];
  input.hgtM = [0, 1, 2, 3, 4, 5].map(i => Float32Array.of(1300 + 500 * i, 3300 + 500 * i, 1300 + 500 * i, 3300 + 500 * i));
  input.tempK = [0, 1, 2, 3, 4, 5].map(i => Float32Array.of(285 - 3 * i, 280 - 3 * i, 285 - 3 * i, 280 - 3 * i));
  input.missing.hgt = input.hgtM.map(() => new Uint8Array(4));
  input.missing.temp = input.tempK.map(() => new Uint8Array(4));
  const prepared = at(6, 'unsupported');
  const result = prepared.derive(input, 1000, day, { daylightOnly: false, probeIndices: [0] });
  const probe = result.probes[0]!;
  expect(probe).toMatchObject({ referenceTerrainM: 1800, donorWeights: [0.5, 0.5], donorGroundWeights: [1, 0],
    donorGroundEnvironmentK: [expect.closeTo(288, 10), expect.closeTo(283, 10)], groundEnvironmentK: expect.closeTo(286.8, 10),
    surfaceExcessK: expect.closeTo(input.temp2mK[0]! - 285.5, 10) });
  expect(probe.surfaceTemperatureK).toBeCloseTo(probe.groundEnvironmentK! + probe.surfaceExcessK!, 10);
  expect(result.metrics.column).toBe(1);
  expect(result.fields['usable-lift-msl'].values[0]).toBeCloseTo(1000 + result.fields['usable-lift-agl'].values[0]!, 3);
  const offset = at(6, undefined, [[1.25, 1]]).derive(input, 1000, day, { daylightOnly: false, probeIndices: [0] });
  expect(offset.probes[0]).toMatchObject({ referenceTerrainM: 1300, donorWeights: [0.75, 0.25], donorGroundWeights: [1, 0] });
  expect(offset.metrics.column).toBe(1);
  const invalid = { ...input, missing: { ...input.missing, temp: input.missing.temp.map(a => a.slice()) } };
  invalid.missing.temp[1]![1] = 1;
  expect(prepared.derive(invalid, 1000, day, { daylightOnly: false }).metrics.missingDonor).toBe(1);
});

it('matches the original anomaly formula for equal donor terrain', () => {
  const { input, at } = sparseFixture();
  input.terrainM.fill(250);
  input.temp2mK.set([290, 291, 292, 293]);
  const result = at(3).derive(input, 300, day, { daylightOnly: false, probeIndices: [0] });
  const p = result.probes[0]!;
  const meanSurface = (290 + 291 + 292 + 293) / 4;
  const meanEnvironment = p.donorGroundEnvironmentK.reduce((sum, value) => sum + value / 4, 0);
  expect(p.surfaceTemperatureK).toBeCloseTo(p.groundEnvironmentK! + meanSurface - meanEnvironment, 10);
  expect(p.donorGroundWeights).toEqual(p.donorWeights);
});

it('uses fallback only beyond the bridge endpoint', () => {
  const input = raisedFrame(), prepared = single(5, 'unsupported'), bound = 1000, epsilon = 0.01;
  const sample = (depth: number) =>
    prepared.derive(input, Math.fround(1000 - depth), day, { daylightOnly: false, probeIndices: [0], nativeClearance: nativeClearance() });
  expect(sample(bound - epsilon).probes[0]!.provenance).toBe('column');
  expect(sample(bound).probes[0]!.provenance).toBe('column');
  const beyond = sample(bound + epsilon);
  expect(beyond.probes[0]).toMatchObject({ provenance: 'clearance', surfaceTemperatureK: null, surfacePressurePa: null, humidityKgKg: null,
    branch: null, depthM: null });
  expect(beyond.fields['usable-lift-agl'].values[0]).toBe(clearanceAgl(Math.fround(1000 - bound - epsilon)));
  expect(sample(bound + epsilon).metrics.filledBelowGroundBridgeExceeded).toBe(1);
});

it('uses empirical clearance beyond the bound without inventing a local surface state', () => {
  const input = raisedFrame();
  input.temp2mK[0] = 273.15 + 59;
  const prepared = single(5, 'unsupported');
  for (const height of [100, 0]) {
    const result = prepared.derive(input, height, day, { daylightOnly: false, probeIndices: [0], nativeClearance: nativeClearance() });
    expect(result.metrics).toMatchObject({ solverRejected: 1, clearance: 0 });
    expect(result.probes[0]!.reason).toBe('solverRejected');
    expect(result.fields['usable-lift-agl'].flags[0]! & STATUS_MASK).toBe(STATUS_UNAVAILABLE);
  }
  const result = prepared.derive(input, -1, day, { daylightOnly: false, probeIndices: [0], nativeClearance: nativeClearance() });
  expect(result.fields['usable-lift-agl'].values[0]).toBe(clearanceAgl(-1));
  expect(result.metrics).toMatchObject({ filledBelowGroundBridgeExceeded: 1, belowGroundBridgeExceededObserved: 1, solverRejected: 0 });
  expect(result.probes[0]).toMatchObject({ provenance: 'clearance', reason: 'belowGroundBridgeExceeded',
    surfaceTemperatureK: null, surfacePressurePa: null, humidityKgKg: null, branch: null, depthM: null });
});

it.each([
  { lon: 1.5, humidity: [0.99, 0.99], expected: 0.99 },
  { lon: 1.25, humidity: [0.4, 0.9], expected: 0.525 }
])('interpolates donor RH across different temperatures at longitude $lon', ({ lon, humidity, expected }) => {
  const { input, active, sourceMask, at } = sparseFixture(lon, 1);
  input.terrainM.fill(1000); input.surfacePressurePa.fill(100000); input.sensibleHeatFluxWm2.fill(200); input.latentHeatFluxWm2.fill(0);
  input.temp2mK.set([273.15, 293.15, 273.15, 293.15]);
  input.pressureLevelsHpa = [900, 850, 800, 750, 700];
  input.hgtM = [1500, 2000, 2500, 3000, 3500].map(h => new Float32Array(4).fill(h));
  input.tempK = [-4, -7, -10, -13, -16].map(t => Float32Array.of(t + 273.15, t + 293.15, t + 273.15, t + 293.15));
  input.missing.hgt = input.hgtM.map(() => new Uint8Array(4));
  input.missing.temp = input.tempK.map(() => new Uint8Array(4));
  const epsilon = THERMODYNAMIC_CONSTANTS.waterDryAirMolarMassRatio;
  for (let i = 0; i < active.length; i++) {
    const vapor = humidity[i % 2]! * saturationVaporPressureHpa(input.temp2mK[i]! - 273.15);
    const r = epsilon * vapor / (1000 - vapor);
    input.specificHumidity2mKgKg[i] = r / (1 + r);
  }
  const native = deriveFrame(input, sourceMask, { daylightOnly: false });
  for (const index of active) expect(native['usable-lift-agl']!.flags[index]! & STATUS_MASK).toBe(STATUS_VALID);
  const prepared = at(5, 'unsupported');
  const column = prepared.derive(input, 1100, day, { daylightOnly: false, probeIndices: [0] });
  expect(column.metrics).toMatchObject({ invalidSurfaceState: 0, column: 1 });
  const probe = column.probes[0]!, q = probe.humidityKgKg!, r = q / (1 - q);
  const rh = probe.surfacePressurePa! / 100 * r / (epsilon + r) / saturationVaporPressureHpa(probe.surfaceTemperatureK! - 273.15);
  expect(rh).toBeCloseTo(expected, 6);
  const fallback = prepared.derive(input, -1, day, { daylightOnly: false, nativeClearance: nativeClearance(2000, sourceMask.grid) });
  expect([fallback.metrics.clearance, fallback.fields['usable-lift-agl'].values[0]]).toEqual([1, clearanceAgl(-1)]);
});

it('rejects corrupt donor humidity before using column or clearance fields', () => {
  const { input, sourceMask, at } = sparseFixture();
  input.specificHumidity2mKgKg[0] = 0.1;
  const prepared = at(3, 'unsupported');
  for (const height of [-500, -700]) {
    const result = prepared.derive(input, height, day, { daylightOnly: false, probeIndices: [0],
      nativeClearance: nativeClearance(2000, sourceMask.grid) });
    expect(result.metrics).toMatchObject({ invalidDonorInput: 1, clearance: 0 });
    expect(result.fields['usable-lift-agl'].flags[0]! & STATUS_MASK).toBe(STATUS_UNAVAILABLE);
  }
});

it('does not fill missing raw surface fields or interior observations', () => {
  const input = raisedFrame();
  const prepared = single(5, 'unsupported');
  const options = { daylightOnly: false, nativeClearance: nativeClearance() };
  for (const missing of [input.missing.terrain, input.missing.surfacePressure, input.missing.temp2m,
    input.missing.humidity2m, input.missing.sensibleHeatFlux, input.missing.latentHeatFlux, input.missing.hgt[1]!, input.missing.temp[1]!]) {
    missing[0] = 1;
    expect(prepared.derive(input, -1, day, options).metrics).toMatchObject({ missingDonor: 1, clearance: 0 });
    missing[0] = 0;
  }
  input.tempK[1]![0] = NaN;
  expect(prepared.derive(input, -1, day, options).metrics).toMatchObject({ missingDonor: 1, clearance: 0 });
});

it('validates fallback fields without masking weather or terrain failures', () => {
  const input = raisedFrame(), prepared = single(5, 'unsupported');
  const height = -1, fallback = nativeClearance(), options = { daylightOnly: false, probeIndices: [0], nativeClearance: fallback };
  const filled = prepared.derive(input, height, day, options);
  expect(filled.probes[0]!.surfaceTemperatureK).toBeNull();
  expect(filled.metrics).toMatchObject({ filledBelowGroundBridgeExceeded: 1, belowGroundBridgeExceededObserved: 1, belowGroundBridgeExceeded: 0 });
  input.missing.temp[1]![0] = 1;
  expect(prepared.derive(input, height, day, options).metrics.missingDonor).toBe(1);
  input.missing.temp[1]![0] = 0;
  expect(prepared.derive(input, NaN, day, options).metrics.invalidDem).toBe(1);
  expect(prepared.derive(input, 3500, day, options).metrics.unsupportedHeight).toBe(1);
  fallback.diagnostics.ceilingMslM[0] = NaN;
  expect(prepared.derive(input, height, day, options).metrics.belowGroundBridgeExceeded).toBe(1);
  fallback.diagnostics.ceilingMslM[0] = 2000;
  fallback.flags[0] = STATUS_UNAVAILABLE;
  expect(prepared.derive(input, height, day, options).metrics.belowGroundBridgeExceeded).toBe(1);
  expect(prepared.derive(input, 200, day, options).metrics.column).toBe(1);
  const without = prepared.derive(input, 100, day, { daylightOnly: false });
  expect(prepared.derive(input, 100, day, options).fields).toEqual(without.fields);
  Object.assign(fallback, nativeClearance());
  fallback.diagnostics.branch[0] = FRAME_BRANCH.surfaceStable; fallback.diagnostics.buoyancyM2S3[0] = 0; fallback.flags[0] = STATUS_NO_LIFT;
  expect(prepared.derive(input, height, day, options).fields['usable-lift-agl'].flags[0]).toBe(STATUS_NO_LIFT);
});

it.each(['unsupported', 'none'] as const)('preserves a valid column with nonfinite clearance in %s mode', fallbackMode => {
  const input = raisedFrame(), prepared = single(5, fallbackMode);
  for (const height of [100, 1000]) {
    const expected = prepared.derive(input, height, day, { daylightOnly: false });
    for (const value of [NaN, Infinity, -Infinity]) {
      const actual = prepared.derive(input, height, day, { daylightOnly: false, nativeClearance: nativeClearance(value), probeIndices: [0] });
      expect(actual.fields).toEqual(expected.fields);
      expect([Number.isFinite(actual.fields['usable-lift-agl'].values[0]), actual.probes[0]!.provenance, actual.metrics.column]).toEqual([true, 'column', 1]);
    }
  }
  const unavailable = prepared.derive(input, -1, day, { daylightOnly: false, nativeClearance: nativeClearance(NaN) });
  expect(unavailable.fields['usable-lift-agl'].flags[0]! & STATUS_MASK).toBe(STATUS_UNAVAILABLE);
  expect(unavailable.metrics.belowGroundBridgeExceeded).toBe(1);
});

it.each(['isobaric', 'model-levels'] as const)('fills bridge-exceeded %s cells with their donors\' native clearance', coordinate => {
  const { input: source, active, sourceMask, at } = sparseFixture();
  source.terrainM.fill(1200);
  source.pressureLevelsHpa = [900, 850, 800];
  source.hgtM = [1700, 2200, 2700].map(height => new Float32Array(4).fill(height));
  source.tempK = [286, 282, 278].map(temperature => new Float32Array(4).fill(temperature));
  const pressure = source.pressureLevelsHpa.map(value => new Float32Array(4).fill(value * 100));
  const input = coordinate === 'isobaric' ? source : { ...source, pressureLevelsHpa: undefined, pressurePa: pressure,
    missing: { ...source.missing, pressure: pressure.map(() => new Uint8Array(4)) } };
  const dem = [200, 199, -50, 1200, 199, 2700, 199, 200, 0];
  const diagnostics = { ceilingMslM: new Float32Array(8), buoyancyM2S3: new Float32Array(8), branch: new Uint8Array(8) };
  const flags = deriveFrame(input, sourceMask, { daylightOnly: false, diagnostics })['usable-lift-agl']!.flags;
  const clearance = { validTime: day.validTime, grid: sourceMask.grid, diagnostics, flags };
  const prepared = at(3, 'unsupported', dem.map((_, i) => [1 + 0.5 * (i % 3), 1 - 0.5 * Math.floor(i / 3)] as const));
  const compare = () => {
    const result = prepared.derive(input, dem, day, { daylightOnly: false, nativeClearance: clearance, probeIndices: [0, 1, 2, 3, 4, 5, 6, 7, 8] });
    const out = { msl: 0, agl: 0, flags: 0 };
    result.probes.forEach((probe, i) => {
      if (probe.reason !== 'belowGroundBridgeExceeded') return;
      const filled = clearanceCell(diagnostics, flags, Uint32Array.from(probe.donorIndices), Float64Array.from(probe.donorWeights), 0,
        probe.donorIndices.length, dem[i]!, out);
      expect(probe.provenance === 'clearance').toBe(filled);
      if (filled) {
        expect([result.fields['usable-lift-msl'].values[i], result.fields['usable-lift-agl'].values[i], result.fields['usable-lift-agl'].flags[i]])
          .toEqual([out.msl, out.agl, out.flags]);
      }
    });
    return result;
  };
  const convective = compare();
  expect(convective.metrics.clearance).toBeGreaterThan(0);
  expect(convective.metrics.column).toBeGreaterThan(0);
  expect(convective.metrics.unsupportedHeight).toBe(1);
  diagnostics.branch[2] = FRAME_BRANCH.nonConvective;
  diagnostics.ceilingMslM[2] = 1200;
  diagnostics.buoyancyM2S3[2] = 0;
  flags[2] = STATUS_NO_LIFT;
  const mixed = compare();
  expect([mixed.probes[1]!.reason, mixed.probes[2]!.provenance, mixed.probes[4]!.provenance]).toEqual(['belowGroundBridgeExceeded', 'clearance', null]);
  diagnostics.branch[2] = FRAME_BRANCH.unavailable;
  diagnostics.ceilingMslM[2] = NaN;
  flags[2] = STATUS_UNAVAILABLE;
  const missing = compare();
  expect([missing.probes[6]!.provenance, missing.probes[1]!.provenance]).toEqual(['clearance', null]);
  for (const index of active) {
    diagnostics.branch[index] = FRAME_BRANCH.surfaceStable;
    diagnostics.ceilingMslM[index] = 1200;
    diagnostics.buoyancyM2S3[index] = 0;
    flags[index] = STATUS_NO_LIFT | SUPPORT_PROFILE_TOP;
  }
  const stable = compare();
  expect([stable.fields['usable-lift-agl'].flags[1], stable.fields['usable-lift-agl'].values[1]]).toEqual([STATUS_NO_LIFT | SUPPORT_PROFILE_TOP, 0]);
});

it('validates native clearance identity and reads diagnostics only on eligible fallback', () => {
  const input = frame(), diagnostics = { ceilingMslM: Float32Array.of(3000), buoyancyM2S3: Float32Array.of(1),
    branch: new Proxy(Uint8Array.of(FRAME_BRANCH.profileTop), { get(target, key) {
      if (key === '0') throw new Error('diagnostics accessed');
      return Reflect.get(target, key, target);
    } }) };
  const nativeClearance = { validTime: day.validTime, grid, diagnostics, flags: Uint8Array.of(STATUS_VALID) };
  const prepared = single(5, 'unsupported');
  expect(prepared.derive(input, 1000, day, { daylightOnly: false, nativeClearance }).metrics.column).toBe(1);
  expect(prepared.derive({ ...input, validAt: night.validTime }, -1, night,
    { nativeClearance: { ...nativeClearance, validTime: night.validTime }, daylightOnly: true }).metrics.dark).toBe(1);
  expect(single().derive(input, -1, day,
    { daylightOnly: false, nativeClearance }).metrics.belowGroundBridgeExceeded).toBe(1);
  expect(() => prepared.derive(input, -1, day, { daylightOnly: false, nativeClearance })).toThrow('diagnostics accessed');
  expect(() => prepared.derive(input, -1, day, { daylightOnly: false,
    nativeClearance: { ...nativeClearance, validTime: night.validTime } })).toThrow(/native terrain clearance/);
  expect(() => prepared.derive(input, -1, day, { daylightOnly: false,
    nativeClearance: { ...nativeClearance, grid: { ...grid, lon0: 1 } } })).toThrow(/native terrain clearance/);
});

it('does not lift sub-threshold convective donors in deep valleys while preserving valid clearance', () => {
  const out = { msl: 0, agl: 0, flags: 0 };
  const subThreshold = {
    ceilingMslM: Float32Array.of(2250),
    buoyancyM2S3: Float32Array.of((0.55 ** 3) / 250),
    branch: Uint8Array.of(FRAME_BRANCH.parcelCrossing)
  };
  const subFlags = Uint8Array.of(STATUS_NO_LIFT | SUPPORT_PARCEL_CROSSING);
  expect(clearanceCell(subThreshold, subFlags, Uint32Array.of(0), Float64Array.of(1), 0, 1, 500, out)).toBe(true);
  expect(out).toEqual({ msl: Math.fround(500), agl: 0, flags: STATUS_NO_LIFT | SUPPORT_PARCEL_CROSSING });

  // Mixed usable-lift and sub-threshold convective donors remain unavailable rather than fabricating lift.
  const mixed = {
    ceilingMslM: Float32Array.of(3200, 2250),
    buoyancyM2S3: Float32Array.of((1.8 ** 3) / 1200, (0.55 ** 3) / 250),
    branch: Uint8Array.of(FRAME_BRANCH.parcelCrossing, FRAME_BRANCH.parcelCrossing)
  };
  const mixedFlags = Uint8Array.of(STATUS_VALID | SUPPORT_PARCEL_CROSSING, STATUS_NO_LIFT | SUPPORT_PARCEL_CROSSING);
  expect(clearanceCell(mixed, mixedFlags, Uint32Array.of(0, 1), Float64Array.of(0.5, 0.5), 0, 2, 500, out)).toBe(false);

  // Genuinely soarable donors still produce valid clearance with msl === Math.fround(h + agl).
  const soarable = {
    ceilingMslM: Float32Array.of(3200),
    buoyancyM2S3: Float32Array.of((1.8 ** 3) / 1200),
    branch: Uint8Array.of(FRAME_BRANCH.parcelCrossing)
  };
  const soarableFlags = Uint8Array.of(STATUS_VALID | SUPPORT_PARCEL_CROSSING);
  expect(clearanceCell(soarable, soarableFlags, Uint32Array.of(0), Float64Array.of(1), 0, 1, 500, out)).toBe(true);
  expect(out.flags).toBe(STATUS_VALID | SUPPORT_PARCEL_CROSSING);
  expect(out.agl).toBeGreaterThan(0);
  expect(out.msl).toBe(Math.fround(500 + out.agl));
});

it('keeps deep valley cold-pool floors at no-lift through terrain-column clearance fallback', () => {
  // Single high-elevation donor (2,000 m) with shallow, weak convection (sub-threshold STATUS_NO_LIFT) over a 500 m valley.
  const input = frame();
  input.terrainM[0] = 2000;
  input.temp2mK[0] = 273.15 + 10;
  input.surfacePressurePa[0] = 80000;
  input.sensibleHeatFluxWm2[0] = 20;
  input.latentHeatFluxWm2[0] = 0;
  input.pressureLevelsHpa = [775, 750, 700, 650, 600];
  input.hgtM = [2250, 2500, 3000, 3500, 4000].map(h => Float32Array.of(h));
  input.tempK = [8, 9, 8, 6, 4].map(t => Float32Array.of(t + 273.15));
  const diagnostics = { ceilingMslM: new Float32Array(1), buoyancyM2S3: new Float32Array(1), branch: new Uint8Array(1) };
  const native = deriveFrame(input, mask, { daylightOnly: false, diagnostics });
  const nativeFlags = native['usable-lift-agl']!.flags;
  expect(nativeFlags[0]).toBe(STATUS_NO_LIFT | SUPPORT_PARCEL_CROSSING);
  expect(diagnostics.branch[0]).toBe(FRAME_BRANCH.parcelCrossing);
  expect(diagnostics.buoyancyM2S3[0]!).toBeGreaterThan(0);

  const valley = single(5, 'unsupported').derive(input, 500, day, {
    daylightOnly: false,
    probeIndices: [0],
    nativeClearance: { validTime: day.validTime, grid, diagnostics, flags: nativeFlags }
  });
  expect(valley.fields['usable-lift-agl'].values[0]).toBe(0);
  expect(valley.fields['usable-lift-msl'].values[0]).toBe(500);
  expect(valley.fields['usable-lift-agl'].flags[0]).toBe(STATUS_NO_LIFT | SUPPORT_PARCEL_CROSSING);
  expect(valley.fields['usable-lift-msl'].flags[0]).toBe(STATUS_NO_LIFT | SUPPORT_PARCEL_CROSSING);
  expect(valley.metrics).toMatchObject({ clearance: 1, filledBelowGroundBridgeExceeded: 1, noLift: 1, valid: 0 });
  expect(valley.probes[0]).toMatchObject({ provenance: 'clearance', reason: 'belowGroundBridgeExceeded', agl: 0, msl: 500 });

  // Multi-donor cold-pool valley combining surface-stable and sub-threshold convective ridge donors.
  const { input: coldPool, sourceMask, at } = sparseFixture();
  coldPool.terrainM.fill(2000);
  coldPool.surfacePressurePa.fill(80000);
  coldPool.temp2mK.set([273.15 + 10, 273.15 + 6, 273.15 + 10, 273.15 + 6]);
  coldPool.sensibleHeatFluxWm2.set([20, 0, 20, 0]);
  coldPool.latentHeatFluxWm2.fill(0);
  coldPool.pressureLevelsHpa = [775, 750, 700];
  coldPool.hgtM = [2250, 2500, 3000].map(h => new Float32Array(4).fill(h));
  coldPool.tempK = [8, 9, 8].map(t => new Float32Array(4).fill(t + 273.15));
  const poolDiag = { ceilingMslM: new Float32Array(8), buoyancyM2S3: new Float32Array(8), branch: new Uint8Array(8) };
  const poolNative = deriveFrame(coldPool, sourceMask, { daylightOnly: false, diagnostics: poolDiag });
  const poolFlags = poolNative['usable-lift-agl']!.flags;
  expect(poolDiag.branch[1]).toBe(FRAME_BRANCH.parcelCrossing);
  expect(poolDiag.branch[2]).toBe(FRAME_BRANCH.nonConvective);
  expect(poolFlags[1]! & STATUS_MASK).toBe(STATUS_NO_LIFT);
  expect(poolFlags[2]! & STATUS_MASK).toBe(STATUS_NO_LIFT);

  const poolValley = at(3, 'unsupported').derive(coldPool, 500, day, {
    daylightOnly: false,
    probeIndices: [0],
    nativeClearance: { validTime: day.validTime, grid: sourceMask.grid, diagnostics: poolDiag, flags: poolFlags }
  });
  expect(poolValley.fields['usable-lift-agl'].values[0]).toBe(0);
  expect(poolValley.fields['usable-lift-msl'].values[0]).toBe(500);
  expect(poolValley.fields['usable-lift-agl'].flags[0]! & STATUS_MASK).toBe(STATUS_NO_LIFT);
  expect(poolValley.metrics).toMatchObject({ clearance: 1, filledBelowGroundBridgeExceeded: 1, noLift: 1, valid: 0 });
});
