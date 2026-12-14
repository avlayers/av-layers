import { INDEXED_GRID, INDEXED_PRODUCT } from '../../../tests/model-fixtures.js';
import { describeCoverage, describeSparseCoverage, loadCoverage, readSparseCoverage, writeSparseCoverage } from './coverage.js';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getProduct } from '@av/contracts/models';
import { canonicalGridJson, coverageIndices, sparseCoverageFromDense, type CoverageMask } from '@av/contracts';
import { resolveProductFrameHours } from '@av/forecast';
import { validateBuild } from './validate.js';

import { rasterFreeManifest } from '../../../tests/forecast-fixture.js';
import { temporaryRoots } from '../../../tests/batch-fixtures.js';

const tempRoot = temporaryRoots();

let cachedIndexedCoverage: Promise<CoverageMask> | undefined;
const indexedCoverage = () => cachedIndexedCoverage ??= loadCoverage(INDEXED_PRODUCT);

describe('coverage integrity', () => {
  it('describes the bundled coverage exactly', async () => {
    const mask = await indexedCoverage(), description = describeCoverage(mask, INDEXED_PRODUCT);
    const bundled = await readFile(new URL('../../../packages/contracts/coverage/manifest.json', import.meta.url));
    expect(bundled.equals(description.bytes)).toBe(true);
    const source = JSON.parse(await readFile(new URL('../../../packages/contracts/coverage/source.json', import.meta.url), 'utf8'));
    for (const name of ['output', 'halo', 'tiles'] as const) expect(description.descriptor.files[name].sha256).toBe(source[name].sha256);
  });
  it('rejects incompatible grids, domains and targets above the coverage ceiling', async () => {
    const mask = await indexedCoverage();
    for (const product of [
      { ...INDEXED_PRODUCT, grid: { ...INDEXED_GRID, width: 4 } },
      { ...INDEXED_PRODUCT, bounds: [-180, -50, 180, 65] as const },
      { ...INDEXED_PRODUCT, maxNativeZoom: mask.maxZoom + 1 }
    ]) await expect(loadCoverage(product)).rejects.toThrow('trusted product');
  });
  it('reuses immutable coverage and its identity across rendered zoom targets', async () => {
    const original = await indexedCoverage(), hash = describeCoverage(original, INDEXED_PRODUCT).hash;
    for (const maxNativeZoom of [0, original.maxZoom]) {
      const configured = { ...INDEXED_PRODUCT, maxNativeZoom }, mask = await loadCoverage(configured);
      // Bitsets compare as bytes; a deep equal walks them element by element.
      const bitsets = { output: null, halo: null, tiles: null };
      expect({ ...mask, ...bitsets }).toEqual({ ...original, ...bitsets });
      for (const name of ['output', 'halo', 'tiles'] as const) expect(Buffer.compare(mask[name], original[name])).toBe(0);
      expect(describeCoverage(mask, configured).hash).toBe(hash);
    }
  });
  it('rejects a modified output, halo or tile bitset during v5 validation', async () => {
    const product = getProduct('gfs')!, original = await indexedCoverage();
    const manifest = rasterFreeManifest({ layers: [...product.layers] });
    for (const name of ['output', 'halo', 'tiles'] as const) {
      const changed: CoverageMask = { ...original, [name]: Uint8Array.from(original[name]) };
      changed[name][0] ^= 1;
      await expect(validateBuild('.', manifest, changed)).rejects.toThrow('Native coverage identity mismatch');
    }
  });
});

it('retains RRFS and HRDPS night hours throughout their native point horizons and verifies HRDPS coverage', async () => {
  for (const modelId of ['rrfs', 'hrdps'] as const) {
    const product = getProduct(modelId);
    if (!product) throw new Error(`${modelId} product`);
    const mask = await loadCoverage(product);
    expect(resolveProductFrameHours(product, mask, '2026-12-21T00:00:00Z', { outputIndices: coverageIndices(mask).output }))
      .toEqual(product.frameHours);
  }
});

it('writes and verifies sparse coverage artifacts without changing dense descriptors', async () => {
  const grid = { ...INDEXED_GRID, width: 3, height: 3, wrapLongitude: false }, gridHash = createHash('sha256').update(canonicalGridJson(grid)).digest('hex');
  const coverage = sparseCoverageFromDense({ width: 3, height: 3, wrapLongitude: false, gridHash, output: Uint8Array.of(0x10, 0), halo: Uint8Array.of(0xef, 1) });
  const mask = { grid, coverage, tiles: Uint8Array.of(1), maxZoom: 0 };
  const root = await tempRoot('sparse-coverage');
  const description = describeSparseCoverage(mask, INDEXED_PRODUCT), hash = await writeSparseCoverage(root, mask, INDEXED_PRODUCT);
  expect(hash).toBe(description.hash);
  expect(await writeSparseCoverage(root, mask, INDEXED_PRODUCT)).toBe(hash);
  expect(await readSparseCoverage(root, hash)).toEqual({ descriptor: description.descriptor, bytes: description.bytes, mask: { ...mask, bounds: INDEXED_PRODUCT.bounds } });
  for (const name of ['sparse', 'tiles'] as const) {
    const path = join(root, 'coverage', hash, `${name}.bin`), data = await readFile(path), changed = Buffer.from(data);
    changed[0] ^= 1; await writeFile(path, changed);
    await expect(readSparseCoverage(root, hash)).rejects.toThrow(`Coverage ${name} hash mismatch`);
    await writeFile(path, data);
  }
  await expect(writeSparseCoverage(root, { ...mask, coverage: { ...coverage, gridHash: '0'.repeat(64) } }, INDEXED_PRODUCT)).rejects.toThrow('grid mismatch');
});
