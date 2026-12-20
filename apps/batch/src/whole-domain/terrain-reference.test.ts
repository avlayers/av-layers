import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalGridJson, planWholeDomainGrid, setBit, sparseCoverageFromDense, type CoverageMask, type ProductDefinition, type RegularLatLonGrid } from '@av/contracts';
import { getProduct } from '@av/contracts/models';
import * as forecast from '@av/forecast';
import { describeSparseCoverage } from '../coverage.js';
import * as localFiles from '../local-file.js';
import { sha256 } from '../local-file.js';
import * as staging from '../terrain/staging.js';
import { prepareWholeDomain } from './prepare.js';
import { buildWholeDomainFrames } from './frames.js';
import { planWholeDomainCapacity, wholeDomainCapacityInput } from './capacity.js';
import { ensureWholeDomainTerrain, ensureWholeDomainTerrainReference } from './terrain.js';
import { buildShard, createBuildPlan, shardStorage } from '../parallel.js';
import { seedTerrainCatalog } from '~tests/terrain-fixtures.js';
import { MemoryStorage } from '~tests/memory-storage.js';
import { INDEXED_PRODUCT } from '~tests/model-fixtures.js';
import { useTempDirs } from '~tests/temp-dirs.js';
import { syntheticProvider } from '../../../../scripts/fixtures/normalized-provider.js';

const temp = useTempDirs();

vi.mock('../terrain/source.js', async importOriginal => ({
  ...await importOriginal<typeof import('../terrain/source.js')>(),
  verifyTerrainCatalogInventory: async () => {}
}));
vi.mock('../terrain/reader.js', async importOriginal => ({
  ...await importOriginal<typeof import('../terrain/reader.js')>(),
  createTerrainReader: vi.fn(async () => ({
    sourceBlocks: () => '',
    close() {},
    sampleBatch: async (points: readonly { latitude: number; longitude: number }[]) =>
      points.map(({ latitude, longitude }) => ({ elevationM: 500 + 80 * longitude + 40 * latitude, source: 'dem' as const })),
    stats: () => ({ requests: 1, bytesRead: 100, readBytesBound: 100, decodedPixels: 4, outputPixels: 15, cacheHits: 0 })
  }))
}));
vi.mock('@av/forecast', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/forecast')>();
  return { ...actual, terrainReference: vi.fn(actual.terrainReference) };
});
vi.mock('../terrain/staging.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../terrain/staging.js')>();
  return { ...actual, loadSparsePreparedTerrain: vi.fn(actual.loadSparsePreparedTerrain) };
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

async function fixture() {
  const out = await temp.dir('av-frames-terrain-ref-');
  const native: RegularLatLonGrid = {
    kind: 'regular-latlon', width: 4, height: 3, earthRadiusM: 6371229,
    lon0: 6.0, lat0: 46.5, dx: 0.2, dy: -0.2, wrapLongitude: false
  };
  const product: ProductDefinition = {
    ...INDEXED_PRODUCT,
    grid: native,
    terrainSubdivisionFactor: 2,
    modelId: 'ref-fixture',
    id: 'ref-fixture',
    bounds: [5.8, 45.9, 6.8, 46.7],
    maxNativeZoom: 0,
    frameHours: [12, 15],
    mapEndHour: 12,
    layers: getProduct('gfs')!.layers
  };
  const plan = planWholeDomainGrid(native, 2);
  const dense = (cells: number) => {
    const output = new Uint8Array(Math.ceil(cells / 8));
    for (let i = 0; i < cells; i++) setBit(output, i);
    return { output, halo: new Uint8Array(output.length) };
  };
  const mask: CoverageMask = { grid: native, bounds: product.bounds, maxZoom: 0, tiles: Uint8Array.of(1), ...dense(native.width * native.height) };
  const fineMask = {
    grid: plan.fine,
    bounds: product.bounds,
    maxZoom: 0,
    tiles: Uint8Array.of(1),
    coverage: sparseCoverageFromDense({ ...plan.fine, gridHash: sha256(canonicalGridJson(plan.fine)), ...dense(plan.fine.width * plan.fine.height) })
  };
  const fine = { mask: fineMask, ...describeSparseCoverage(fineMask, product) };
  const storage = new MemoryStorage();
  const catalogRef = seedTerrainCatalog(storage);
  const terrain = await ensureWholeDomainTerrain({
    catalogRef,
    storage,
    grid: plan.fine,
    coverage: fine.mask.coverage,
    coverageDescriptor: fine.bytes
  });
  return { out, product, mask, plan, fine, storage, catalogRef, terrain };
}

describe('frames.ts static terrainReference integration and deploy-order safety', () => {
  it('uses precomputed terrainReference without recomputing or loading fine DEM on non-map shards, and matches inline fallback byte-for-byte', async () => {
    const f = await fixture();
    // 1. Deploy-order safety: cacheOnly planning before terrainReference exists in R2 succeeds and falls back inline.
    const outFallback = await temp.dir('av-frames-fallback-');
    const createdAt = new Date().toISOString();
    const provider = syntheticProvider(f.product.grid, { cycle: '2026-06-15T00:00:00Z', intervalHours: f.product.intervalHours });
    const maxLevels = provider.maxLevels;
    const preparedWithoutRef = await prepareWholeDomain({
      product: f.product,
      mask: f.mask,
      out: outFallback,
      maxLevels,
      wholeDomain: { catalogRef: f.catalogRef, storage: f.storage, fine: f.fine, cacheOnly: true }
    });
    expect(preparedWithoutRef.terrainReference).toBeUndefined();
    vi.mocked(forecast.terrainReference).mockClear();
    vi.mocked(staging.loadSparsePreparedTerrain).mockClear();
    const fallbackResult = await buildWholeDomainFrames({
      product: f.product,
      mask: f.mask,
      provider,
      prepared: preparedWithoutRef,
      out: outFallback,
      buildId: '20260615T000000Z-00000000-0000-4000-8000-000000000001',
      createdAt,
      cycle: '2026-06-15T00:00:00Z',
      hours: [15], // tail (non-map) shard: mapFrames === 0
      journalPrefix: 'shards/tail'
    });
    expect(forecast.terrainReference).toHaveBeenCalledOnce();
    expect(staging.loadSparsePreparedTerrain).toHaveBeenCalledOnce();

    // 2. Populate static terrainReference in R2 (simulating forecast-terrain).
    const ref = await ensureWholeDomainTerrainReference({
      storage: f.storage,
      plan: f.plan,
      fineCoverage: f.fine.mask.coverage,
      fineCoverageDescriptor: f.fine.bytes,
      fineGridHash: f.fine.descriptor.gridHash,
      terrain: f.terrain,
      activeIndices: preparedWithoutRef.acquisitionActive
    });
    expect(ref).toBeDefined();

    const outCached = await temp.dir('av-frames-cached-');
    const preparedWithRef = await prepareWholeDomain({
      product: f.product,
      mask: f.mask,
      out: outCached,
      maxLevels,
      wholeDomain: { catalogRef: f.catalogRef, storage: f.storage, fine: f.fine, cacheOnly: true }
    });
    expect(preparedWithRef.terrainReference).toEqual(ref);

    // Non-map shard: neither terrainReference() nor loadSparsePreparedTerrain() is called!
    vi.mocked(forecast.terrainReference).mockClear();
    vi.mocked(staging.loadSparsePreparedTerrain).mockClear();
    const cachedTailResult = await buildWholeDomainFrames({
      product: f.product,
      mask: f.mask,
      provider,
      prepared: preparedWithRef,
      out: outCached,
      buildId: '20260615T000000Z-00000000-0000-4000-8000-000000000001',
      createdAt,
      cycle: '2026-06-15T00:00:00Z',
      hours: [15],
      journalPrefix: 'shards/tail'
    });
    expect(forecast.terrainReference).not.toHaveBeenCalled();
    expect(staging.loadSparsePreparedTerrain).not.toHaveBeenCalled();
    expect(cachedTailResult.surfaces[0]!.shards!.map(s => s.sha256)).toEqual(
      fallbackResult.surfaces[0]!.shards!.map(s => s.sha256)
    );

    // Map shard: loads fine DEM once for fine lift, does NOT recompute terrainReference().
    vi.mocked(forecast.terrainReference).mockClear();
    vi.mocked(staging.loadSparsePreparedTerrain).mockClear();
    await buildWholeDomainFrames({
      product: f.product,
      mask: f.mask,
      provider,
      prepared: preparedWithRef,
      out: outCached,
      buildId: '20260615T000000Z-00000000-0000-4000-8000-000000000002',
      createdAt,
      cycle: '2026-06-15T00:00:00Z',
      hours: [12],
      journalPrefix: 'shards/map'
    });
    expect(forecast.terrainReference).not.toHaveBeenCalled();
    expect(staging.loadSparsePreparedTerrain).toHaveBeenCalledOnce();

    // 3. Staged reference deleted/missing on disk: falls back cleanly to inline terrainReference() with identical output.
    await rm(join(outCached, ref!.key), { force: true });
    vi.mocked(forecast.terrainReference).mockClear();
    vi.mocked(staging.loadSparsePreparedTerrain).mockClear();
    const missingRefResult = await buildWholeDomainFrames({
      product: f.product,
      mask: f.mask,
      provider,
      prepared: preparedWithRef,
      out: outCached,
      buildId: '20260615T000000Z-00000000-0000-4000-8000-000000000003',
      createdAt,
      cycle: '2026-06-15T00:00:00Z',
      hours: [15],
      journalPrefix: 'shards/tail-fallback'
    });
    expect(forecast.terrainReference).toHaveBeenCalledOnce();
    expect(staging.loadSparsePreparedTerrain).toHaveBeenCalledOnce();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('"phase":"terrain-reference-fallback"'));
    expect(missingRefResult.surfaces[0]!.shards!.map(s => s.sha256)).toEqual(
      fallbackResult.surfaces[0]!.shards!.map(s => s.sha256)
    );
  });

  it('reduces terrainPhaseBytes on star-only tail shards when precomputed terrainReference is present', async () => {
    const f = await fixture();
    const gfs = getProduct('gfs')!;
    const prepared = await prepareWholeDomain({
      product: f.product,
      mask: f.mask,
      out: f.out,
      maxLevels: 3,
      wholeDomain: { catalogRef: f.catalogRef, storage: f.storage, fine: f.fine }
    });
    // Simulate a large fine DEM (200 MiB) on a star-only tail shard.
    const largeTerrain = { ...prepared.terrain, arrayBytes: 200 * 1024 * 1024 };
    const provider = { maxLevels: 3 };
    const withoutRef = planWholeDomainCapacity(wholeDomainCapacityInput(
      { ...f.product, mapEndHour: 12 },
      provider,
      { ...prepared, terrain: largeTerrain, terrainReference: undefined },
      [[15]]
    ));
    const withRef = planWholeDomainCapacity(wholeDomainCapacityInput(
      { ...f.product, mapEndHour: 12 },
      provider,
      { ...prepared, terrain: largeTerrain, terrainReference: prepared.terrainReference },
      [[15]]
    ));
    expect(withoutRef.capacity.mapFrames).toBe(0);
    expect(withRef.capacity.mapFrames).toBe(0);
    // Without precomputed reference: budgets 200 MiB fine DEM + 40 MiB validation buffer.
    // With precomputed reference: drops the entire fine DEM + 40 MiB validation buffer, keeping only reference validation.
    expect(withoutRef.capacity.terrainPhaseBytes - withRef.capacity.terrainPhaseBytes).toBeGreaterThan(230 * 1024 * 1024);
    expect(gfs.mapEndHour).toBeDefined();
  });

  it('stages warm arrays once, proves them remotely and reads each once on a fresh map shard', async () => {
    const f = await fixture();
    const cycle = '2026-06-15T00:00:00Z';
    const product = { ...f.product, frameHours: [12] };
    const provider = syntheticProvider(product.grid, { cycle, intervalHours: product.intervalHours });
    const inputs = { product, mask: f.mask, provider, cycle };
    const wholeDomain = { catalogRef: f.catalogRef, storage: f.storage, fine: f.fine };
    await prepareWholeDomain({ ...inputs, out: f.out, maxLevels: provider.maxLevels, wholeDomain });
    const get = vi.spyOn(f.storage, 'get');
    const out = await temp.dir('av-warm-plan-');
    const plan = await createBuildPlan({ ...inputs, out, store: f.storage, shards: 1, numericWind: true,
      wholeDomain: { ...wholeDomain, cacheOnly: true } });
    const arrays = plan.dependencies!.filter(({ key }) => key.startsWith('terrain/prepared/') && !key.endsWith('.json'));
    expect(arrays).toHaveLength(4);
    for (const { key, bytes } of arrays) {
      expect(get.mock.calls.filter(([name]) => name === key).map(([, range]) => range))
        .toEqual([undefined, { offset: 0, length: bytes }]);
    }
    await rm(join(out, 'terrain'), { recursive: true });
    const read = vi.spyOn(localFiles, 'readLocalFile');
    await buildShard({ ...inputs, out, plan, shard: 0, store: shardStorage(f.storage, plan, product) });
    for (const { key } of arrays) expect(read.mock.calls.filter(([path]) => path === join(out, key))).toHaveLength(1);
  });

  async function tailShard() {
    const f = await fixture();
    const product: ProductDefinition = {
      ...f.product,
      frameHours: [12, 15],
      mapEndHour: 12,
      tailFramesPerShard: 1,
      execution: { ...f.product.execution, shards: 2, parallelism: 2 }
    };
    const provider = syntheticProvider(product.grid, { cycle: '2026-06-15T00:00:00Z', intervalHours: product.intervalHours });
    const planOut = await temp.dir('av-parallel-plan-');
    const plan = await createBuildPlan({
      product,
      mask: f.mask,
      provider,
      out: planOut,
      cycle: '2026-06-15T00:00:00Z',
      store: f.storage,
      numericWind: true,
      wholeDomain: { catalogRef: f.catalogRef, storage: f.storage, fine: f.fine }
    });
    expect(plan.wholeDomain.terrainReference).toBeDefined();
    expect(plan.groups).toEqual([[12], [15]]);
    return { product, mask: f.mask, provider, plan, shard: 1, out: planOut, store: f.storage };
  }

  it('requires fine DEM receipts even on a reference-only tail shard', async () => {
    const inputs = await tailShard();
    inputs.plan.dependencies = inputs.plan.dependencies!.filter(({ key }) => !key.endsWith('/valid-0.u8'));
    await expect(buildShard(inputs)).rejects.toThrow('Forecast dependency receipt set mismatch');
  });

  it('skips downloading fine DEM chunks in buildShard on non-map tail shards when terrainReference is precomputed', async () => {
    const inputs = await tailShard();
    const getSpy = vi.spyOn(inputs.store, 'get');
    vi.mocked(forecast.terrainReference).mockClear();
    vi.mocked(staging.loadSparsePreparedTerrain).mockClear();
    await buildShard({ ...inputs, store: shardStorage(inputs.store, inputs.plan, inputs.product) });
    const fetchedKeys = getSpy.mock.calls.map(([key]) => key);
    expect(fetchedKeys.some(key => /\/(?:elevation|valid)-\d+\.(?:f32|u8)$/.test(key))).toBe(false);
    expect(fetchedKeys.some(key => key.startsWith('terrain/prepared/reference/'))).toBe(true);
    expect(forecast.terrainReference).not.toHaveBeenCalled();
    expect(staging.loadSparsePreparedTerrain).not.toHaveBeenCalled();
  });
});
