import { INDEXED_GRID } from '~tests/model-fixtures.js';
import { expect, it } from 'vitest';
import { assertSparseCoverageHalo, isCovered, publishedSparseCoverageDescriptorSchema, setBit, sparseCoverageDescriptorSchema } from './coverage.js';
import { sparseCoverageFromDense } from './sparse-coverage.js';
import { SPARSE_HEADER_BYTES } from './format.js';
import { denseCoverage } from '~tests/science-fixtures.js';

it.each([false, true])('validates exact sparse halo and preserves dense admission with wrap=%s', wrapLongitude => {
  const grid = { ...INDEXED_GRID, width: 35, height: 20, lon0: -20, lat0: 20, dx: 1, dy: -1, wrapLongitude };
  const { output, halo } = denseCoverage(grid.width, grid.height, wrapLongitude, [[0, 0], [15, 15], [16, 16], [34, 19], [25, 1]]);
  const input = { ...grid, gridHash: 'a'.repeat(64), output, halo }, coverage = sparseCoverageFromDense(input);
  expect(() => assertSparseCoverageHalo(coverage)).not.toThrow();
  const dense = { grid, output, halo, tiles: Uint8Array.of(1), maxZoom: 0 }, sparse = { grid, coverage, tiles: dense.tiles, maxZoom: 0 };
  for (const y of [0, 0.5, 1, 14.5, 15, 15.5, 16, 18.5, 19, 19.5]) {
    for (const x of [0, 0.5, 1, 14.5, 15, 15.5, 16, 24.5, 25, 33.5, 34, 34.5]) {
      const lat = grid.lat0 + y * grid.dy, lon = grid.lon0 + x * grid.dx;
      expect(isCovered(sparse, lat, lon)).toBe(isCovered(dense, lat, lon));
    }
  }
  const missing = halo.slice(); setBit(missing, 1, false);
  expect(() => assertSparseCoverageHalo(sparseCoverageFromDense({ ...input, halo: missing }))).toThrow('halo mismatch');
  const extra = halo.slice(); setBit(extra, 10);
  expect(() => assertSparseCoverageHalo(sparseCoverageFromDense({ ...input, halo: extra }))).toThrow('halo mismatch');
});

it('checks sparse halos at clipped, wrapped and missing block boundaries', () => {
  for (const [width, height] of [[1, 2], [2, 1], [15, 15], [16, 16], [17, 17], [31, 2], [32, 15], [33, 17]]) for (const wrapLongitude of [false, true]) {
    const points = [[0, 0], [width - 1, height - 1], [Math.floor(width / 2), Math.floor(height / 2)]] as const;
    const { output, halo } = denseCoverage(width, height, wrapLongitude, points), out = new Set(points.map(([x, y]) => y * width + x));
    const input = { width, height, wrapLongitude, gridHash: 'a'.repeat(64), output, halo };
    expect(() => assertSparseCoverageHalo(sparseCoverageFromDense(input)), `${width}x${height} wrap=${wrapLongitude}`).not.toThrow();
    for (let index = 0; index < width * height; index++) {
      if (out.has(index)) continue;
      const changed = halo.slice(); setBit(changed, index, !(halo[Math.floor(index / 8)] & (1 << (index % 8))));
      expect(() => assertSparseCoverageHalo(sparseCoverageFromDense({ ...input, halo: changed })), `${width}x${height} wrap=${wrapLongitude} cell=${index}`).toThrow('halo mismatch');
    }
  }
});

it('requires every halo-only neighbor block around output edges and corners', () => {
  for (const [width, height] of [[33, 49], [48, 48], [49, 33]]) for (const wrapLongitude of [false, true]) {
    for (const [x, y] of [[16, 16], [31, 16], [16, 31], [31, 31], [0, 16], [width - 1, 16], [16, 0], [16, height - 1]]) {
      const { output, halo } = denseCoverage(width, height, wrapLongitude, [[x, y]]);
      const input = { width, height, wrapLongitude, gridHash: 'a'.repeat(64), output, halo }, coverage = sparseCoverageFromDense(input), columns = Math.ceil(width / 16);
      expect(() => assertSparseCoverageHalo(coverage)).not.toThrow();
      for (const id of coverage.blockIds) {
        if (id === Math.floor(y / 16) * columns + Math.floor(x / 16)) continue;
        const missing = halo.slice(), x0 = id % columns * 16, y0 = Math.floor(id / columns) * 16;
        for (let yy = y0; yy < Math.min(y0 + 16, height); yy++) for (let xx = x0; xx < Math.min(x0 + 16, width); xx++) setBit(missing, yy * width + xx, false);
        expect(() => assertSparseCoverageHalo(sparseCoverageFromDense({ ...input, halo: missing }))).toThrow('halo mismatch');
      }
      const overlap = coverage.halo.slice();
      for (let byte = 0; byte < overlap.length; byte++) overlap[byte] |= coverage.output[byte];
      expect(() => assertSparseCoverageHalo({ ...coverage, halo: overlap })).toThrow('Invalid sparse coverage masks');
    }
  }
});

it('reads sparse coverage descriptors with and without the tile bitset; builds still write version 2', () => {
  const sha = 'a'.repeat(64), sparse = { bytes: SPARSE_HEADER_BYTES, sha256: sha }, tiles = { bytes: 1, sha256: sha };
  const common = { id: 'c', grid: INDEXED_GRID, gridHash: sha, bounds: [-10, 0, 10, 20], policy: 'p', maxZoom: 0, supportHaloCells: 1, sampleLayout: { format: 'cell-major-block-shards-v1', blockSize: 16 } };
  const v2 = { ...common, version: 2, files: { sparse, tiles } }, v3 = { ...common, version: 3, files: { sparse } };
  expect([v2, v3].map(value => publishedSparseCoverageDescriptorSchema.safeParse(value).success)).toEqual([true, true]);
  expect([v2, v3].map(value => sparseCoverageDescriptorSchema.safeParse(value).success)).toEqual([true, false]);
  for (const wrong of [{ ...v2, files: { sparse } }, { ...v3, files: { sparse, tiles } }, { ...v2, files: { sparse, tiles: { ...tiles, bytes: 2 } } }, { ...v3, bounds: [10, 0, 10, 20] }]) {
    expect(publishedSparseCoverageDescriptorSchema.safeParse(wrong).success).toBe(false);
  }
});
