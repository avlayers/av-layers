import { describe, expect, it } from 'vitest';
import { sparseCoverageFromDense, sparseCoverageLookup, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, SUPPORT_PARCEL_CROSSING, SUPPORT_PBL_CLOSURE, SUPPORT_PROFILE_TOP, type CoverageMask } from '@av/contracts';
import type { PackedGridField, SparseSamplingMask } from './sampler.js';
import { sampleGrid } from '../../../tests/sample-grid.js';
import { denseCoverage } from '../../../tests/science-fixtures.js';

function fixture() {
  const grid = { kind: 'regular-latlon' as const, earthRadiusM: 6371229, width: 20, height: 4, lon0: -180, lat0: 3, dx: 18, dy: -1, wrapLongitude: true };
  const { output, halo } = denseCoverage(20, 4, true, [[0, 1], [19, 1], [16, 2], [17, 2]]);
  const mask: CoverageMask = { grid, output, halo, tiles: Uint8Array.of(1), maxZoom: 0 };
  const coverage = sparseCoverageFromDense({ ...grid, gridHash: 'a'.repeat(64), output: mask.output, halo: mask.halo });
  const dense = { values: Float32Array.from({ length: 80 }, (_, i) => i * 0.13), flags: new Uint8Array(80) };
  dense.flags[19 + 20] = STATUS_UNAVAILABLE; dense.flags[16 + 40] = STATUS_NO_LIFT | SUPPORT_PROFILE_TOP;
  const packed: PackedGridField = { values: new Float32Array(coverage.offsets[coverage.blockIds.length]), flags: new Uint8Array(coverage.offsets[coverage.blockIds.length]), coverage };
  for (let y = 0; y < grid.height; y++) for (let x = 0; x < grid.width; x++) {
    const cell = sparseCoverageLookup(coverage, x, y);
    if (cell) { packed.values[cell.offset] = dense.values[y * grid.width + x]; packed.flags[cell.offset] = dense.flags[y * grid.width + x]; }
  }
  const sparse: SparseSamplingMask = { grid, tiles: mask.tiles, maxZoom: 0, coverage };
  return { grid, mask, sparse, dense, packed };
}

/** Scalar sampling over packed fields equals its dense counterpart at every latitude/longitude pair. */
function expectPackedParity({ grid, mask, sparse, dense, packed }: ReturnType<typeof fixture>, lats: Float64Array, lons: Float64Array, layer: 'usable-lift-msl' | 'usable-lift-agl') {
  for (const lat of lats) for (const lon of lons) expect(sampleGrid(grid, packed, lat, lon, layer, sparse)).toEqual(sampleGrid(grid, dense, lat, lon, layer, mask));
}

describe('packed sampling', () => {
  it('matches dense sampling at wrap, block and output/halo boundaries', () => {
    const lats = Float64Array.of(2, 2, 2.25, 1.5, 1, 1.5, 3, 2), lons = Float64Array.of(-180, 162, 171, 126, 108, 135, 0, -90);
    for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) expectPackedParity(fixture(), lats, lons, layer);
  });

  it('matches dense sampling exactly across status and support flags', () => {
    const scene = fixture(), { grid, dense, packed } = scene;
    dense.flags.fill(0);
    dense.flags[0 + 20] = STATUS_NO_LIFT | SUPPORT_PROFILE_TOP;
    dense.flags[19 + 20] = STATUS_UNAVAILABLE | SUPPORT_PBL_CLOSURE;
    dense.flags[16 + 40] = STATUS_OUTSIDE;
    dense.flags[17 + 40] = SUPPORT_PARCEL_CROSSING;
    for (let y = 0; y < grid.height; y++) for (let x = 0; x < grid.width; x++) {
      const cell = sparseCoverageLookup(packed.coverage, x, y);
      if (cell) packed.flags[cell.offset] = dense.flags[y * grid.width + x];
    }
    const lats = Float64Array.of(2, 2, 2, 1, 2.25, 1.5, 2, 1), lons = Float64Array.of(-90, -180, 162, 108, 171, 126, 0, -175.5);
    expectPackedParity(scene, lats, lons, 'usable-lift-msl');
  });

  it('rejects mismatched packed layouts and inactive positive contributors', () => {
    const { grid, sparse, packed } = fixture();
    expect(() => sampleGrid(grid, { ...packed, flags: new Uint8Array(1) }, 2, -180, 'usable-lift-msl', sparse)).toThrow('Packed field');
    expect(() => sampleGrid(grid, { ...packed, coverage: { ...packed.coverage } }, 2, -180, 'usable-lift-msl', sparse)).toThrow('Packed field');
    const uncovered = { ...packed.coverage, halo: new Uint8Array(packed.coverage.halo.length) };
    const incompatible = { ...packed, coverage: uncovered };
    const mask = { ...sparse, coverage: uncovered };
    expect(() => sampleGrid(grid, incompatible, 2.25, -175.5, 'usable-lift-msl', mask)).toThrow('outside active coverage');
  });
});
