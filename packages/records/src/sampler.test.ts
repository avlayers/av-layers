import { INDEXED_GRID } from '~tests/model-fixtures.js';
import { describe, expect, it } from 'vitest';
import { CLOUD_SUPPORT_MASK, LAYERS, prepareGridGeometry, setBit, sparseCoverageFromDense, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED, SUPPORT_PARCEL_CROSSING, SUPPORT_PROFILE_TOP, type CoverageMask, type Grid, type LambertConformalGrid } from '@av/contracts';
import { donorPlan, profileDonor, samplingCovered } from './sampler.js';
import { planSample, publishedReduction, sampleCells } from '@av/contracts/sample-reduction';
import { sampleGrid } from '~tests/sample-grid.js';
import { cellMask, latlon } from '~tests/science-fixtures.js';
const grid: Grid = latlon({ width: 2, height: 2, lat0: 1 });
describe('scalar sampling', () => {
  it('interpolates physical no-lift with terrain as MSL reference', () => {
    const flags = Uint8Array.of(SUPPORT_PARCEL_CROSSING, STATUS_NO_LIFT | SUPPORT_PROFILE_TOP, STATUS_NO_LIFT, STATUS_NO_LIFT);
    const agl = { values: Float32Array.of(310, 0, 0, 0), flags };
    const msl = { values: Float32Array.of(410, 100, 100, 100), flags };
    expect(sampleGrid(grid, agl, 1, 0.5, 'usable-lift-agl')).toMatchObject({ value: 155, status: 0, support: SUPPORT_PARCEL_CROSSING | SUPPORT_PROFILE_TOP, interpolated: true });
    expect(sampleGrid(grid, msl, 1, 0.5, 'usable-lift-msl').value).toBe(255);
    expect(sampleGrid(grid, msl, 0, 0.5, 'usable-lift-msl')).toMatchObject({ value: null, status: STATUS_NO_LIFT });
  });
  it.each(['dense', 'packed'])('retains terrain MSL for rendering while preserving statuses and public samples (%s)', mode => {
    const mask = cellMask(grid);
    const coverage = sparseCoverageFromDense({ ...grid, gridHash: 'a'.repeat(64), output: mask.output, halo: mask.halo });
    const field = { values: Float32Array.of(100, 300, 200, 400), flags: Uint8Array.of(5, 0, 1, 0),
      ...(mode.startsWith('packed') ? { coverage } : {}) };
    const samplingMask = mode.startsWith('packed') ? { grid, coverage, tiles: mask.tiles, maxZoom: 0 } : mask;
    const sample = (lat: number, lon: number, layer: 'usable-lift-msl' | 'usable-lift-agl' = 'usable-lift-msl', retain = true) =>
      sampleGrid(grid, field, lat, lon, layer, samplingMask, retain);
    expect(sample(1, 0)).toEqual({ value: 100, status: STATUS_NO_LIFT, support: 4, interpolated: false });
    expect(sample(0.5, 0)).toMatchObject({ value: 150, status: STATUS_NO_LIFT });
    expect(sample(0.5, 0.25)).toMatchObject({ value: 200, status: STATUS_NO_LIFT, support: 4 });
    expect(sample(0.5, 0.5)).toMatchObject({ value: 250, status: 0 });
    expect(sample(0.5, 0.75)).toMatchObject({ value: 300, status: 0 });
    expect(sample(0.5, 0.25, 'usable-lift-msl', false)).toMatchObject({ value: null, status: STATUS_NO_LIFT });
    expect(sampleGrid(grid, field, 0.5, 0.25, 'usable-lift-msl')).toMatchObject({ value: null, status: STATUS_NO_LIFT });
    expect(sample(0.5, 0.25, 'usable-lift-agl', false)).toMatchObject({ value: 0, status: STATUS_NO_LIFT });
    field.flags.fill(STATUS_NO_LIFT);
    expect(sample(0.5, 0.5)).toMatchObject({ value: 250, status: STATUS_NO_LIFT });
    field.flags[1] = STATUS_UNAVAILABLE;
    expect(sample(0.75, 0.25)).toMatchObject({ value: 100, status: STATUS_NO_LIFT, interpolated: false });
    expect(sample(0.75, 0.75)).toMatchObject({ value: null, status: STATUS_UNAVAILABLE });
    field.flags[1] = STATUS_OUTSIDE;
    expect(sample(0.75, 0.75)).toMatchObject({ value: null, status: STATUS_OUTSIDE });
    field.values[0] = NaN;
    expect(() => sample(0.75, 0.25)).toThrow('known cell has non-finite value');
  });
  it('ignores zero-weight neighbors and snaps close to nodes', () => {
    const field = { values: Float32Array.of(4, NaN, NaN, NaN), flags: Uint8Array.of(0, 2, 2, 2) };
    expect(sampleGrid(grid, field, 1 - 1e-11, 1e-11, 'precip-rate')).toMatchObject({ value: 4, interpolated: false });
  });
  it('uses immutable supplied layer semantics instead of the current global registry', () => {
    const field = { values: Float32Array.of(100, 300, 100, 300), flags: Uint8Array.of(STATUS_NO_LIFT, 0, STATUS_NO_LIFT, 0) };
    const spec = { ...LAYERS['usable-lift-msl'], noLiftSampleValue: 17, zeroOnNoLiftInterpolation: true };
    expect(sampleGrid(grid, field, 1, 0, spec).value).toBe(17);
    expect(sampleGrid(grid, field, 1, 0.5, spec).value).toBe(150);
    expect(sampleGrid(grid, field, 1, 0.5, 'usable-lift-msl').value).toBe(200);
  });
  it('never blends a not-evaluated convergence cell as zero: mixed samples take the nearest cell', () => {
    for (const sign of [1, -1]) {
      const field = { values: Float32Array.of(0.5 * sign, 0.5 * sign, 0.5 * sign, 0), flags: Uint8Array.of(0, 0, 0, STATUS_NO_LIFT) };
      for (const [lat, lon, expected] of [[0.5, 0.5, 0.5 * sign], [0.9, 0.1, 0.5 * sign], [0.1, 0.9, null]] as const) {
        const sample = sampleGrid(grid, field, lat, lon, 'bl-convergence');
        expect(sample).toMatchObject({ value: expected, status: expected === null ? STATUS_NO_LIFT : STATUS_VALID, interpolated: false });
        // A build's published spec, as the API samples with it.
        const plan = planSample(grid, lat, lon)!, cells = plan.contributors.map(c => ({ value: field.values[c.index]!, flags: field.flags[c.index]! }));
        expect(sampleCells(plan, cells, publishedReduction('bl-convergence', structuredClone(LAYERS['bl-convergence'])))).toEqual(sample);
      }
    }
    const lift = structuredClone(LAYERS['usable-lift-agl']);
    expect(publishedReduction('usable-lift-agl', lift)).toBe(lift);
    const evaluated = { values: Float32Array.of(0.25, 0.25, 0.25, 0.25), flags: new Uint8Array(4) };
    expect(sampleGrid(grid, evaluated, 0.5, 0.5, 'bl-convergence')).toMatchObject({ value: 0.25, interpolated: true });
    const none = { values: new Float32Array(4), flags: new Uint8Array(4).fill(STATUS_NO_LIFT) };
    expect(sampleGrid(grid, none, 0.5, 0.5, 'bl-convergence')).toMatchObject({ value: null, status: STATUS_NO_LIFT });
  });
  it('samples star rating layers at the nearest cell', () => {
    // The rating marks hazards no-lift; the reason code is valid or unavailable.
    for (const [layer, far] of [['star-rating', STATUS_NO_LIFT], ['star-rating-reason', STATUS_UNAVAILABLE]] as const) {
      const field = { values: Float32Array.of(4, 2, 1, 0), flags: Uint8Array.of(0, 0, 0, far) };
      expect(sampleGrid(grid, field, 0.9, 0.1, layer)).toMatchObject({ value: 4, status: STATUS_VALID, interpolated: false });
      expect(sampleGrid(grid, field, 0.1, 0.9, layer)).toMatchObject({ status: far, interpolated: false });
      const plan = planSample(grid, 0.9, 0.1)!, cells = plan.contributors.map(c => ({ value: field.values[c.index]!, flags: field.flags[c.index]! }));
      expect(sampleCells(plan, cells, publishedReduction(layer, structuredClone(LAYERS[layer])))).toMatchObject({ value: 4, interpolated: false });
    }
  });
  it('falls back to nearest contributor without renormalizing, row then column on ties', () => {
    const field = { values: Float32Array.of(10, 20, 30, 40), flags: Uint8Array.of(0, STATUS_UNAVAILABLE, 0, 0) };
    expect(sampleGrid(grid, field, 0.5, 0.5, 'precip-rate')).toMatchObject({ value: 10, interpolated: false });
    expect(sampleGrid(grid, field, 0.9, 0.9, 'precip-rate')).toMatchObject({ value: null, status: STATUS_UNAVAILABLE });
    field.flags[0] = STATUS_OUTSIDE;
    expect(sampleGrid(grid, field, 0.9, 0.1, 'precip-rate').status).toBe(STATUS_OUTSIDE);
  });
  it('returns null for unavailable and outside exact nodes across layer semantics', () => {
    for (const layer of ['usable-lift-agl', 'usable-lift-msl', 'precip-rate'] as const) {
      for (const status of [STATUS_UNAVAILABLE, STATUS_OUTSIDE]) {
        const field = { values: Float32Array.of(0, 1, 2, 3), flags: Uint8Array.of(status, 0, 0, 0) };
        expect(sampleGrid(grid, field, 1, 0, layer)).toEqual({ value: null, status, support: 0, interpolated: false });
        expect(sampleCells(planSample(grid, 1, 0)!, [{ value: 0, flags: status }], layer)).toEqual({ value: null, status, support: 0, interpolated: false });
      }
    }
  });
  it('uses wrapped column as tie-breaker', () => {
    const g = { ...grid, wrapLongitude: true };
    const f = { values: Float32Array.of(8, 9, 0, 0), flags: Uint8Array.of(0, STATUS_UNAVAILABLE, 0, 0) };
    expect(sampleGrid(g, f, 1, 1.5, 'precip-rate')).toMatchObject({ value: 8, status: 0 });
    expect(planSample(g, 1, 2)?.contributors[0].column).toBe(0);
    expect(planSample(grid, 1, -0.1)).toBeNull();
  });
  it('keeps row-major contributors and exact fractional weights', () => {
    expect(planSample(grid, 0.25, 0.6)).toEqual({
      contributors: [
        { row: 0, column: 0, index: 0, weight: 0.1 },
        { row: 0, column: 1, index: 1, weight: 0.15 },
        { row: 1, column: 0, index: 2, weight: 0.30000000000000004 },
        { row: 1, column: 1, index: 3, weight: 0.44999999999999996 }
      ],
      byteRange: { offset: 0, length: 20 }
    });
  });
  it('retains repeated wrapped contributors in a one-column grid', () => {
    const singleColumn = { ...grid, width: 1, wrapLongitude: true };
    expect(planSample(singleColumn, 0.25, 0.5)).toEqual({
      contributors: [
        { row: 0, column: 0, index: 0, weight: 0.125 },
        { row: 0, column: 0, index: 0, weight: 0.125 },
        { row: 1, column: 0, index: 1, weight: 0.375 },
        { row: 1, column: 0, index: 1, weight: 0.375 }
      ],
      byteRange: { offset: 0, length: 10 }
    });
    const field = { values: Float32Array.of(10, 30), flags: new Uint8Array(2) };
    expect(sampleGrid(singleColumn, field, 0.25, 0.5, 'precip-rate')).toEqual({ value: 25, status: 0, support: 0, interpolated: true });
    expect(planSample(singleColumn, 1, 0)?.contributors).toEqual([{ row: -0, column: 0, index: 0, weight: 1 }]);
  });
  it('rejects lift-only rain flags and corrupt nearest values', () => {
    const plan = planSample(grid, 1, 0.5)!;
    expect(() => sampleCells(plan, [{ value: 1, flags: 4 }, { value: 2, flags: 0 }], 'precip-rate')).toThrow();
    expect(() => sampleCells(plan, [{ value: NaN, flags: 0 }, { value: 0, flags: STATUS_UNAVAILABLE }], 'precip-rate')).toThrow();
  });
  it('coalesces interior and dateline two-row reads', () => {
    expect(planSample(INDEXED_GRID, 10.125, 0.125)?.byteRange.length).toBe(7210);
    expect(planSample(INDEXED_GRID, 10.125, 179.875)?.byteRange.length).toBe(14400);
    expect(planSample(INDEXED_GRID, 10.125, -180)?.contributors).toHaveLength(2);
    expect(planSample(INDEXED_GRID, 90, -180)?.byteRange.length).toBe(5);
  });
});

describe('point sampling', () => {
  const coverage = (target: Grid): CoverageMask => {
    const bytes = Math.ceil(target.width * target.height / 8);
    return { grid: target, output: new Uint8Array(bytes).fill(255), halo: new Uint8Array(bytes), tiles: Uint8Array.of(1), maxZoom: 0 };
  };
  const lambert8 = (): LambertConformalGrid => ({ kind: 'lambert-conformal', earthRadiusM: 6371229, width: 8, height: 8, centralMeridianDeg: 10,
    latitudeOfOriginDeg: 40, standardParallel1Deg: 38, standardParallel2Deg: 42, x0M: 0, y0M: 0, dxM: 1000, dyM: -1000, wrapLongitude: false });
  it('uses stored MSL elevations at the center and continuously up to a cell edge when the build opts in', () => {
    const mask = coverage(grid), layer = 'usable-lift-msl';
    const field = { values: Float32Array.of(410, 100, 300, 200), flags: Uint8Array.of(0, STATUS_NO_LIFT | SUPPORT_PROFILE_TOP, 0, 0) };
    for (const [index, lat] of [0.5, 1 - 1e-8, 1].entries()) {
      const cells = sampleGrid(grid, field, lat, 0.5, layer, mask);
      expect(cells).toMatchObject({ status: 0, support: SUPPORT_PROFILE_TOP, interpolated: true });
      expect(cells.value).toBeCloseTo(index === 0 ? 252.5 : 255, 5);
    }
    expect(sampleGrid(grid, field, 0.9, 0.9, layer, mask)).toMatchObject({ value: null, status: STATUS_NO_LIFT });
    expect(sampleGrid(grid, field, 0.5, 0.5, 'usable-lift-agl', mask)).toMatchObject({ value: 227.5, status: 0 });
  });

  it('samples nodes exactly and returns outside off the grid', () => {
    const mask = coverage(grid), field = { values: Float32Array.of(10, 20, 30, 40), flags: new Uint8Array(4) };
    expect([[1, 0], [0, 1], [1, 1], [1.5, 0], [-0.1, 0.5]].map(([lat, lon]) => sampleGrid(grid, field, lat!, lon!, 'precip-rate', mask)))
      .toMatchObject([{ value: 10 }, { value: 40 }, { value: 20 }, { value: null, status: STATUS_OUTSIDE }, { value: null, status: STATUS_OUTSIDE }]);
  });
  it('refreshes Lambert geometry when the grid origin changes', () => {
    const lambert = lambert8();
    const { lat, lon } = prepareGridGeometry(lambert).gridToGeographic(3, 3)!;
    const dense = coverage(lambert);
    const output = new Uint8Array(dense.output.length), halo = new Uint8Array(dense.halo.length);
    setBit(output, 27); setBit(halo, 26);
    const sparse = { grid: lambert, tiles: dense.tiles, maxZoom: 0,
      coverage: sparseCoverageFromDense({ ...lambert, gridHash: 'a'.repeat(64), output, halo }) };

    expect(planSample(lambert, lat, lon)?.contributors.map(cell => cell.index)).toEqual([27]);
    expect(samplingCovered(sparse, lat, lon)).toBe(true);
    expect(profileDonor(sparse, lat, lon)?.index).toBe(27);
    lambert.x0M += lambert.dxM;
    expect(planSample(lambert, lat, lon)?.contributors.map(cell => cell.index)).toEqual([26]);
    expect(samplingCovered(sparse, lat, lon)).toBe(false);

    lambert.x0M = NaN;
    expect(planSample(lambert, lat, lon)).toBeNull();
    expect(samplingCovered(sparse, lat, lon)).toBe(false);
    expect(profileDonor(sparse, lat, lon)).toBeNull();
  });
  it('checks sparse coverage at column zero and chooses the first output donor on a wrapped tie', () => {
    const grid = latlon({ width: 4, height: 2, lon0: -180, lat0: 10, dx: 90, dy: -10, wrapLongitude: true });
    const mask = (output: number, halo = 0) => ({
      grid, tiles: Uint8Array.of(1), maxZoom: 0,
      coverage: sparseCoverageFromDense({ ...grid, gridHash: 'a'.repeat(64), output: Uint8Array.of(output), halo: Uint8Array.of(halo) })
    });
    const donor = profileDonor(mask(255), 5, 135)!;
    expect(donorPlan(donor).contributors).toEqual([{ index: 3, column: 3, row: 0, weight: 1 }]);
    expect(donor.weight).toBe(0.25);
    expect(profileDonor(mask(255), 2.5, 157.5)?.index).toBe(4);
    expect(profileDonor(mask(1, 8), 5, 135)?.index).toBe(0);
    expect(profileDonor(mask(8, 1), 5, 135)).toBeNull();
    expect(profileDonor(mask(8), 5, 135)).toBeNull();
    expect(profileDonor({ ...mask(255), bounds: [-180, 0, 100, 10] }, 5, 135)).toBeNull();
  });
  it('keeps the wrapped seam tie inside coverage', () => {
    const wrap = latlon({ width: 4, height: 4, lat0: 3, wrapLongitude: true });
    const wrapMask = coverage(wrap), wrapField = { values: Float32Array.from({ length: 16 }, (_, i) => i + 1), flags: new Uint8Array(16) };
    wrapMask.output.fill(0); for (const index of [0, 4]) setBit(wrapMask.output, index);
    for (const [lat, lon] of [[2.5, 0.5], [1.5, 3.5]]) expect(sampleGrid(wrap, wrapField, lat!, lon!, 'precip-rate', wrapMask).status).not.toBe(STATUS_OUTSIDE);
  });
  it('refreshes rotated-latlon geometry on mutation', () => {
    const rotated: Grid = { kind: 'rotated-latlon', width: 6, height: 6, earthRadiusM: 6371229, lon0: -14.82, lat0: -12.3025, dx: 0.0225, dy: 0.0225,
      southPoleLatDeg: -36.0885, southPoleLonDeg: -114.695, wrapLongitude: false };
    const geometry = prepareGridGeometry(rotated);
    const { lat, lon } = geometry.gridToGeographic(3, 3)!;
    expect(planSample(rotated, lat, lon)?.contributors.map(cell => cell.index)).toEqual([21]);
    rotated.lon0 += rotated.dx;
    expect(planSample(rotated, lat, lon)?.contributors.map(cell => cell.index)).toEqual([20]);
    rotated.southPoleLatDeg = 90;
    expect(planSample(rotated, lat, lon)).toBeNull();
  });
  it('takes dominant-donor cloud support across the antimeridian (#586)', () => {
    const wrapGrid = latlon({ width: 4, height: 2, lon0: -180, lat0: 10, dx: 90, dy: -10, wrapLongitude: true });
    const mask = coverage(wrapGrid);
    const field = {
      values: Float32Array.of(2500, 1500, 1500, 2000, 2500, 1500, 1500, 2000),
      flags: Uint8Array.of(
        STATUS_VALID | SUPPORT_PROFILE_TOP | SUPPORT_OVERDEVELOPED | SUPPORT_CUMULUS, STATUS_VALID, STATUS_VALID, STATUS_VALID | SUPPORT_PARCEL_CROSSING,
        STATUS_VALID | SUPPORT_OVERDEVELOPED, STATUS_VALID, STATUS_VALID, STATUS_VALID
      )
    };
    const blueSide = sampleGrid(wrapGrid, field, 9.99, 90 + 90 * 0.001, 'usable-lift-msl', mask);
    expect(blueSide.support & CLOUD_SUPPORT_MASK).toBe(0);
    expect(blueSide.support & (SUPPORT_PARCEL_CROSSING | SUPPORT_PROFILE_TOP)).toBe(SUPPORT_PARCEL_CROSSING | SUPPORT_PROFILE_TOP);
    const odSide = sampleGrid(wrapGrid, field, 9.99, 90 + 90 * 0.999, 'usable-lift-msl', mask);
    expect(odSide.support & CLOUD_SUPPORT_MASK).toBe(SUPPORT_OVERDEVELOPED | SUPPORT_CUMULUS);
  });
});

describe('stored weather scalars', () => {
  it('returns the stored cloud and CAPE value at a native grid node', () => {
    const field = { values: Float32Array.of(0, 100, 250, Number.NaN), flags: Uint8Array.of(0, 0, 0, STATUS_UNAVAILABLE) };
    expect([sampleGrid(grid, field, 1 - 1e-11, 1e-11, 'cloud-cover-total'), sampleGrid(grid, field, 1 - 1e-11, 1 - 1e-11, 'cloud-cover-low'),
      sampleGrid(grid, field, 1e-11, 1e-11, 'cape-jkg'), sampleGrid(grid, field, 1e-11, 1 - 1e-11, 'cape-jkg')]).toMatchObject([
      { value: 0, status: STATUS_VALID, interpolated: false }, { value: 100, status: STATUS_VALID, interpolated: false },
      { value: 250, status: STATUS_VALID, interpolated: false }, { value: null, status: STATUS_UNAVAILABLE }]);
  });
});
