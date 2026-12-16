import { describe, expect, it } from 'vitest';
import { LAYERS, LAYER_IDS, setBit, type CoverageMask, type Grid, type LayerId } from '@av/contracts';
import { planSample, sampleCells, sampleGrid, samplingCovered, type GridField, type Sample } from './sampler.js';
import { prepareGridSampling } from '../../../tests/prepared-grid.js';

const representativeLayers = new Map<string, LayerId>();
for (const layer of LAYER_IDS) {
  const spec = LAYERS[layer];
  const policy = JSON.stringify([spec.supportsNoLift, spec.supportsLiftFlags, spec.noLiftSampleValue, spec.zeroOnNoLiftInterpolation]);
  if (!representativeLayers.has(policy)) representativeLayers.set(policy, layer);
}
const samplingPolicies = [...representativeLayers.values()].map(layer => ({ layer }));

function outcome<T>(fn: () => T): T | { error: string } {
  try { return fn(); } catch (error) { return { error: (error as Error).message }; }
}
/** Samples every (x, y) of each prepared binding and compares all outcomes with the scalar reference in one assertion. */
function expectParity(pairs: [(x: number, y: number, out: Sample) => void, (lat: number, lon: number) => Sample][],
  lats: Float64Array, lons: Float64Array, catching = true, start: Sample = { value: null, status: 3, support: 0, interpolated: false }) {
  const actual: unknown[] = [], expected: unknown[] = [];
  for (const [sample, reference] of pairs) {
    const out = { ...start };
    for (let y = 0; y < lats.length; y++) for (let x = 0; x < lons.length; x++) {
      if (catching) {
        actual.push(outcome(() => { sample(x, y, out); return { ...out }; }));
        expected.push(outcome(() => reference(lats[y]!, lons[x]!)));
      } else {
        sample(x, y, out);
        actual.push({ ...out }); expected.push(reference(lats[y]!, lons[x]!));
      }
    }
  }
  expect(actual).toEqual(expected);
}
function maskFor(grid: Grid, output = 255): CoverageMask {
  return { grid, bounds: [-180, -55, 180, 65], output: new Uint8Array(Math.ceil(grid.width * grid.height / 8)).fill(output), halo: new Uint8Array(Math.ceil(grid.width * grid.height / 8)), tiles: Uint8Array.of(1), maxZoom: 0 };
}

describe('prepared grid sampling parity', () => {
  it.each([false, true])('retains ordered positive contributors across repeated cells and coverage transitions (wrap %s)', wrapLongitude => {
    const grid: Grid = { kind: 'regular-latlon', earthRadiusM: 6371229, width: 4, height: 4, lon0: -180, lat0: 3, dx: 90, dy: -1, wrapLongitude };
    const mask = maskFor(grid, 0);
    for (const index of [0, 1, 4, 6, 9, 14, 15]) setBit(mask.output, index);
    const latitudes = Float64Array.from([3, 3, 2.9, 2.75, 2.5, 2.1, 2, 2.25, 1.5, 0, NaN, -1, 3]);
    const longitudes = Float64Array.from([0, 0, 0.1, 0.25, 0.5, 0.9, 1, 1.1, 1.5, 1.9, 2, 2.8, 3, 4, NaN, -1], x => grid.lon0 + x * grid.dx);
    const prepared = prepareGridSampling(mask, latitudes, longitudes), expected = new Set<number>();
    for (const lat of latitudes) for (const lon of longitudes) {
      if (samplingCovered(mask, lat, lon)) for (const contributor of planSample(grid, lat, lon)!.contributors) expected.add(contributor.index);
    }
    expect([...prepared.contributors]).toEqual([...expected]);
    const field = { values: Float32Array.from({ length: 16 }, (_, index) => index * 137.25), flags: new Uint8Array(16) };
    expectParity(samplingPolicies.map(({ layer }) => [prepared.bind(field, layer), (lat, lon) => sampleGrid(grid, field, lat, lon, layer, mask)]),
      latitudes, longitudes, false);
  });

  it('preserves exact four-valid-cell arithmetic across float32 exponents and support flags', () => {
    const grid: Grid = { kind: 'regular-latlon', earthRadiusM: 6371229, width: 2, height: 2, lon0: 0, lat0: 1, dx: 1, dy: -1, wrapLongitude: false };
    const mask = maskFor(grid), latitudes = Float64Array.of(0.125, 0.3000000001, 0.5, 0.999999), longitudes = Float64Array.of(0.000001, 0.2712345613, 0.5, 0.999999);
    const prepared = prepareGridSampling(mask, latitudes, longitudes);
    let seed = 934673;
    for (let n = 0; n < 100; n++) {
      const bits = Uint32Array.from({ length: 4 }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed & 0xfeffffff; // exclude the all-ones exponent (NaN/infinity)
      });
      const field = { values: new Float32Array(bits.buffer), flags: Uint8Array.from(n % 2 ? [4, 8, 16, 28] : [0, 0, 0, 0]) };
      expectParity(samplingPolicies.map(({ layer }) => [prepared.bind(field, layer), (lat, lon) => sampleGrid(grid, field, lat, lon, layer, mask)]),
        latitudes, longitudes);
    }
  });

  it('uses supplied layer semantics for mixed and all-no-lift quads without hiding non-finite cells', () => {
    const grid: Grid = { kind: 'regular-latlon', earthRadiusM: 6371229, width: 2, height: 2, lon0: 0, lat0: 1, dx: 1, dy: -1, wrapLongitude: false };
    const prepared = prepareGridSampling(maskFor(grid), Float64Array.of(0.5), Float64Array.of(0.5));
    const field = { values: Float32Array.of(100, 200, 300, 400), flags: Uint8Array.of(1, 0, 1, 0) };
    const spec = { ...LAYERS['usable-lift-msl'], zeroOnNoLiftInterpolation: true, noLiftSampleValue: -42 };
    const sample = prepared.bind(field, spec), out: Sample = { value: null, status: 3, support: 0, interpolated: false };
    sample(0, 0, out);
    expect(out).toEqual({ value: 150, status: 0, support: 0, interpolated: true });
    field.flags.fill(1);
    sample(0, 0, out);
    expect(out).toEqual({ value: -42, status: 1, support: 0, interpolated: true });
    field.values[0] = NaN;
    expect(() => sample(0, 0, out)).toThrow('known cell has non-finite value');
  });

  it('preserves scalar results and errors over irregular axes, flags, and grid boundaries', () => {
    let seed = 81471;
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let n = 0; n < 160; n++) {
      const width = 1 + Math.floor(random() * 8), height = 1 + Math.floor(random() * 8);
      const grid: Grid = { kind: 'regular-latlon', earthRadiusM: 6371229, width, height, lon0: -180, lat0: 65, dx: 360 / width, dy: -120 / height, wrapLongitude: n % 2 === 0 };
      const field: GridField = {
        values: Float32Array.from({ length: width * height }, () => random() < 0.08 ? NaN : random() * 9000 - 100),
        flags: Uint8Array.from({ length: width * height }, () => [0, 1, 2, 3, 4, 5, 8, 9, 12, 13, 16, 17][Math.floor(random() * 12)])
      };
      const mask = maskFor(grid, 0);
      for (let i = 0; i < width * height; i++) if (random() < 0.8) setBit(mask.output, i);
      const lats = Float64Array.from([65, -55, 65 - 1e-11, 65 + 1e-9, ...Array.from({ length: 10 }, (_, i) => grid.lat0 + (i % 3 === 0 ? Math.floor(random() * height) : random() * (height + 2) - 1) * grid.dy)]);
      const lons = Float64Array.from([-180, 180, -180 + 1e-11, -180 - 1e-9, ...Array.from({ length: 10 }, (_, i) => grid.lon0 + (i % 3 === 0 ? Math.floor(random() * width) : random() * (width + 2) - 1) * grid.dx)]);
      const prepared = prepareGridSampling(mask, lats, lons);
      expect(prepared.byteLength).toBe((lats.length + lons.length) * 24 + Math.ceil(lats.length * lons.length / 8) + prepared.contributors.byteLength);
      expectParity(samplingPolicies.map(({ layer }) => [prepared.bind(field, layer), (lat, lon) => sampleGrid(grid, field, lat, lon, layer, mask)]),
        lats, lons, true, { value: 99, status: 0, support: 255, interpolated: true });
    }
  }, 30000);

  it('keeps duplicate wrapped contributors, exact ties and non-wrap/latitude rejection', () => {
    for (const grid of [
      { kind: 'regular-latlon' as const, earthRadiusM: 6371229, width: 1, height: 2, lon0: 0, lat0: 1, dx: 1, dy: -1, wrapLongitude: true },
      { kind: 'regular-latlon' as const, earthRadiusM: 6371229, width: 2, height: 2, lon0: 0, lat0: 1, dx: -1, dy: -1, wrapLongitude: false },
      { kind: 'regular-latlon' as const, earthRadiusM: 6371229, width: 2, height: 1, lon0: 0, lat0: 0, dx: 1, dy: -1, wrapLongitude: false }
    ]) {
      const mask = maskFor(grid), lats = Float64Array.of(0, 0.25, 0.5, 1, 1 + 1e-11), lons = Float64Array.of(-1, -0.5, -1e-11, 0, 0.5, 1, 1.5);
      for (let combination = 0; combination < 256; combination++) {
        const field = { values: Float32Array.from({ length: grid.width * grid.height }, (_, i) => i % 2 ? -0 : 300), flags: Uint8Array.from({ length: grid.width * grid.height }, (_, i) => (combination >> (i * 2)) & 3) };
        const prepared = prepareGridSampling(mask, lats, lons);
        expectParity(samplingPolicies.map(({ layer }) => [prepared.bind(field, layer), (lat, lon) => sampleGrid(grid, field, lat, lon, layer, mask)]),
          lats, lons);
      }
    }
  }, 30000);

  it('validates field dimensions and sample plan counts', () => {
    const plan = { contributors: Array.from({ length: 5 }, (_, i) => ({ row: 0, column: i, index: i, weight: 0.2 })), byteRange: { offset: 0, length: 25 } };
    const fiveCellResult = sampleCells(plan, Array.from({ length: 5 }, (_, i) => ({ value: i - 2, flags: 0 })), 'usable-lift-msl');
    expect(fiveCellResult).toMatchObject({ status: 0, interpolated: true });
    expect(fiveCellResult.value).toBeCloseTo(0, 15);
    expect(() => sampleCells(plan, [{ value: '1' as unknown as number, flags: 0 }, ...Array.from({ length: 4 }, () => ({ value: 1, flags: 0 }))], 'usable-lift-msl')).toThrow('known cell has non-finite value');
    expect(() => sampleCells(plan, [{ value: NaN, flags: 0 }, { value: NaN, flags: 2 }, { value: 1, flags: 4 }, { value: 0, flags: 1 }, { value: 3, flags: 0 }], 'usable-lift-msl')).toThrow('known cell has non-finite value');
    const grid = { kind: 'regular-latlon' as const, earthRadiusM: 6371229, width: 2, height: 2, lon0: 0, lat0: 1, dx: 1, dy: -1, wrapLongitude: false };
    const prepared = prepareGridSampling(maskFor(grid), Float64Array.of(1), Float64Array.of(0));
    expect(() => prepared.bind({ values: new Float32Array(1), flags: new Uint8Array(1) }, 'precip-rate')).toThrow('field size differs from grid');
    expect(outcome(() => sampleCells({ ...plan, contributors: [] }, [], 'precip-rate' as LayerId))).toEqual({ error: 'cell count does not match sample plan' });
  });
});
