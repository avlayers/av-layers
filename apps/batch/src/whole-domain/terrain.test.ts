import { INDEXED_PRODUCT } from '~tests/model-fixtures.js';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalGridJson, encodeSparseCoverage, planWholeDomainGrid, setBit, sparseCoverageFromDense, type CoverageMask, type ProductDefinition, type RegularLatLonGrid } from '@av/contracts';
import { describeSparseCoverage } from '../coverage.js';
import { sha256 } from '../local-file.js';
import { createTerrainReader } from '../terrain/reader.js';
import { seedTerrainCatalog } from '~tests/terrain-fixtures.js';
import { MemoryStorage } from '~tests/memory-storage.js';
import { prepareWholeDomain } from './prepare.js';
import { ensureWholeDomainTerrain } from './terrain.js';
import { loadSparsePreparedTerrain } from '../terrain/staging.js';
import { useTempDirs } from '~tests/temp-dirs.js';

const temp = useTempDirs();

vi.mock('../terrain/source.js', async importOriginal => ({ ...await importOriginal<typeof import('../terrain/source.js')>(), verifyTerrainCatalogInventory: async () => {} }));
vi.mock('../terrain/reader.js', async importOriginal => ({
  ...await importOriginal<typeof import('../terrain/reader.js')>(),
  createTerrainReader: vi.fn(async () => ({
    sourceBlocks: () => '', close() {},
    sampleBatch: async (points: readonly { latitude: number; longitude: number }[]) =>
      points.map(({ latitude, longitude }) => ({ elevationM: 2 * longitude + 3 * latitude - 10, source: 'dem' as const })),
    stats: () => ({ requests: 1, bytesRead: 100, readBytesBound: 100, decodedPixels: 4, outputPixels: 15, cacheHits: 0 })
  }))
}));

beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}); });

async function fixture() {
  const out = await temp.dir('av-whole-domain-terrain-');
  const native: RegularLatLonGrid = { kind: 'regular-latlon', width: 3, height: 2, earthRadiusM: 6371229,
    lon0: 0.25, lat0: 0.75, dx: 0.25, dy: -0.25, wrapLongitude: false };
  const product: ProductDefinition = { ...INDEXED_PRODUCT, grid: native, terrainSubdivisionFactor: 2,
    modelId: 'terrain-fixture', id: 'terrain-fixture', bounds: [0, 0, 1, 1], maxNativeZoom: 0 };
  const plan = planWholeDomainGrid(native, 2), grid = plan.fine;
  const dense = (cells: number) => {
    const output = new Uint8Array(Math.ceil(cells / 8));
    for (let index = 0; index < cells; index++) setBit(output, index);
    return { output, halo: new Uint8Array(output.length) };
  };
  const mask: CoverageMask = { grid: native, bounds: product.bounds, maxZoom: 0, tiles: Uint8Array.of(1), ...dense(6) };
  const fineMask = { grid, bounds: product.bounds, maxZoom: 0, tiles: Uint8Array.of(1),
    coverage: sparseCoverageFromDense({ ...grid, gridHash: sha256(canonicalGridJson(grid)), ...dense(grid.width * grid.height) }) };
  const fine = { mask: fineMask, ...describeSparseCoverage(fineMask, product) };
  const storage = new MemoryStorage(), catalogRef = seedTerrainCatalog(storage);
  return { out, product, mask, fine, storage, catalogRef, grid, coverage: fineMask.coverage, coverageDescriptor: fine.bytes };
}

describe('whole-domain terrain cache integration', () => {
  it('prewarms remote terrain once and stages the same verified bytes during cache-only planning', async () => {
    const input = await fixture();
    const prepare = () => prepareWholeDomain({ ...input, maxLevels: 3,
      wholeDomain: { catalogRef: input.catalogRef, storage: input.storage, fine: input.fine, cacheOnly: true } });
    await expect(prepare()).rejects.toThrow('Prepared terrain cache is missing');
    expect(createTerrainReader).not.toHaveBeenCalled();
    expect(input.storage.objects.size).toBe(1);

    const ref = await ensureWholeDomainTerrain(input);
    expect(createTerrainReader).toHaveBeenCalledTimes(2);
    await expect(readFile(join(input.out, ref.key))).rejects.toMatchObject({ code: 'ENOENT' });
    vi.mocked(createTerrainReader).mockClear();
    const writes = vi.spyOn(input.storage, 'put');
    const prepared = await prepare();
    expect(prepared.terrain).toEqual(ref);
    expect(createTerrainReader).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    for (const [key, { bytes }] of input.storage.objects) if (key.startsWith('terrain/prepared/')) {
      expect(await readFile(join(input.out, key))).toEqual(Buffer.from(bytes));
    }
    const loaded = await loadSparsePreparedTerrain({ ...input, ref });
    expect([...loaded.valid]).toEqual(new Array(15).fill(1));
    expect([...loaded.elevationM]).toEqual(Array.from({ length: 15 }, (_, index) => {
      const column = index % input.grid.width, row = Math.floor(index / input.grid.width);
      return 2 * (input.grid.lon0 + column * input.grid.dx) + 3 * (input.grid.lat0 + row * input.grid.dy) - 10;
    }));
  });

  it.each(['missing', 'corrupt', 'cancelled'] as const)('discards temporary files after a %s cache read', async defect => {
    const input = await fixture(), ref = await ensureWholeDomainTerrain(input);
    const key = ref.key.replace('manifest.json', 'valid-0.u8');
    const controller = new AbortController();
    if (defect === 'missing') input.storage.objects.delete(key);
    else if (defect === 'corrupt') input.storage.bytes(key)![0] ^= 1;
    else {
      const get = input.storage.get.bind(input.storage);
      vi.spyOn(input.storage, 'get').mockImplementation(async (...args) => {
        const result = await get(...args);
        if (args[0] === key) controller.abort(new Error('cancelled cache read'));
        return result;
      });
    }
    vi.mocked(createTerrainReader).mockClear();
    const writes = vi.spyOn(input.storage, 'put');
    await expect(prepareWholeDomain({ ...input, maxLevels: 3, signal: controller.signal,
      wholeDomain: { catalogRef: input.catalogRef, storage: input.storage, fine: input.fine, cacheOnly: true }
    })).rejects.toThrow({ missing: 'Sparse terrain asset missing', corrupt: 'integrity mismatch', cancelled: 'cancelled cache read' }[defect]);
    expect(createTerrainReader).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    expect(await readdir(dirname(join(input.out, ref.key)))).toEqual([]);
  });

  it('reuses published arrays for a higher tile zoom and stages them through unchanged cache-only planning', async () => {
    const input = await fixture(), source = await ensureWholeDomainTerrain(input);
    input.storage.set(`coverage/${input.fine.hash}/manifest.json`, input.fine.bytes);
    input.storage.set(`coverage/${input.fine.hash}/sparse.bin`, encodeSparseCoverage(input.coverage));
    const product = { ...input.product, maxNativeZoom: 1 }, mask = { ...input.mask, maxZoom: 1, tiles: Uint8Array.of(31) };
    const fineMask = { ...input.fine.mask, maxZoom: 1, tiles: Uint8Array.of(31) };
    const fine = { mask: fineMask, ...describeSparseCoverage(fineMask, product) };
    vi.mocked(createTerrainReader).mockClear();
    const reuseFrom = vi.fn(async () => source);
    const ref = await ensureWholeDomainTerrain({ ...input, coverageDescriptor: fine.bytes, reuseFrom });
    expect(ref.key).not.toEqual(source.key);
    expect(ref.arrayBytes).toEqual(source.arrayBytes);
    expect(createTerrainReader).not.toHaveBeenCalled();
    expect(reuseFrom).toHaveBeenCalledOnce();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('"stage":"cache-reuse"'));
    reuseFrom.mockClear();
    const writes = vi.spyOn(input.storage, 'put');
    const prepared = await prepareWholeDomain({ ...input, product, mask, maxLevels: 3,
      wholeDomain: { catalogRef: input.catalogRef, storage: input.storage, fine, cacheOnly: true, reuseFrom } });
    expect(prepared.terrain).toEqual(ref);
    expect(reuseFrom).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    expect(createTerrainReader).not.toHaveBeenCalled();
    const loaded = await loadSparsePreparedTerrain({ ...input, coverageDescriptor: fine.bytes, ref });
    expect([...loaded.valid]).toEqual(new Array(15).fill(1));
    expect([...loaded.elevationM]).toEqual(Array.from({ length: 15 }, (_, index) =>
      2 * (input.grid.lon0 + index % input.grid.width * input.grid.dx) + 3 * (input.grid.lat0 + Math.floor(index / input.grid.width) * input.grid.dy) - 10));
  });
});
