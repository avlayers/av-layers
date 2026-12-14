import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { storedModelPointerSchema, type CoverageMask, type ProductDefinition } from '@av/contracts';
import type { ForecastProvider } from './provider.js';
import { syntheticWholeDomain } from '../../../scripts/fixtures/whole-domain.js';
import { fixtureProvider, mask, product, PublicationStore } from '../parallel-fixtures.js';
import { workflowAuthority } from './authority.js';
import { buildShard, createBuildPlan, finalizeBuild, parseForecastShardReceipt, verifyBuildReceipts } from './parallel.js';
import { publish, rollback } from './publication.js';
import { buildObjects, forecastObjects } from './publication-objects.js';
import { validateBuild } from './validate.js';
import { sha256 } from './local-file.js';
import { laneBarrier } from '../../../tests/lane-barrier.js';

const overrides = vi.hoisted(() => ({ product: undefined as ProductDefinition | undefined, provider: undefined as ForecastProvider | undefined, mask: undefined as CoverageMask | undefined, fine: undefined as Awaited<ReturnType<typeof syntheticWholeDomain>>['fine'] | undefined }));
vi.mock('@av/contracts/models', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/contracts/models')>();
  return { ...actual, getProduct: (id: string) => id === 'gfs' && overrides.product ? overrides.product : actual.getProduct(id) };
});
vi.mock('./providers.js', async importOriginal => ({ ...await importOriginal<typeof import('./providers.js')>(), getForecastProvider: () => overrides.provider }));
vi.mock('./coverage.js', async importOriginal => ({ ...await importOriginal<typeof import('./coverage.js')>(), loadCoverage: async () => overrides.mask }));
vi.mock('./whole-domain/coverage.js', async importOriginal => ({ ...await importOriginal<typeof import('./whole-domain/coverage.js')>(), loadBundledFineCoverage: async () => overrides.fine }));
vi.mock('./raster-pool.js', async importOriginal => ({ ...await importOriginal<typeof import('./raster-pool.js')>(), rasterWorkerCount: () => 0 }));

it('publishes opted-in sharded numeric data and serves its retained HTTP chunk', async () => {
  const root = await mkdtemp(join(tmpdir(), 'av-numeric-workflow-')), store = new PublicationStore();
  try {
    const configured = { ...product, modelId: 'gfs', frameHours: [12, 24] }, source = fixtureProvider().provider;
    const provider: ForecastProvider = { ...source, async open(options) {
      const session = await source.open(options);
      return { ...session, async acquire(hour, target) {
        const frame = await session.acquire(hour, target), field = (value: number) => ({ values: new Float32Array(frame.activeIndices.length).fill(value), missing: new Uint8Array(frame.activeIndices.length) });
        frame.auxSurface = { u10mMps: field(4), v10mMps: field(2) };
        frame.auxLevels = { uWindMps: [field(6), field(8), field(10)], vWindMps: [field(3), field(4), field(5)] };
        return frame;
      } };
    } };
    overrides.product = configured; overrides.provider = provider; overrides.mask = mask;
    const cycle = new Date(Math.floor(Date.now() / 3600000) * 3600000 - 3600000).toISOString();
    const wholeDomain = await syntheticWholeDomain(root, configured); overrides.fine = wholeDomain.fine;
    const plan = await createBuildPlan({ out: root, cycle, product: configured, mask, provider, shards: 2, store, numericWind: true, wholeDomain });
    expect(plan.numericWind).toBe(true);
    for (const hash of new Set([plan.wholeDomain.nativeCoverageHash, plan.wholeDomain.fineCoverage.hash])) {
      const prefix = `coverage/${hash}/paged-v1`, rootKey = `${prefix}/root.json`, rootObject = store.objects.get(rootKey)!;
      expect(rootObject).toBeDefined();
      const paged = JSON.parse(Buffer.from(rootObject.bytes).toString());
      for (const [index, page] of paged.pages.entries()) {
        const key = `${prefix}/p${index}.bin`, object = store.objects.get(key)!;
        expect(object).toBeDefined();
        expect(plan.dependencies).toContainEqual({ key, bytes: page.bytes, sha256: page.sha256, etag: object.etag });
        expect(sha256(object.bytes)).toBe(page.sha256);
      }
    }
    const pageKey = plan.dependencies!.find(item => item.key.endsWith('/paged-v1/p0.bin'))!.key;
    const pageObject = store.objects.get(pageKey)!;
    store.objects.delete(pageKey);
    await expect(buildShard({ out: root, plan, shard: 0, product: configured, mask, provider, store })).rejects.toThrow('receipt mismatch');
    store.objects.set(pageKey, pageObject);
    await rm(join(root, 'shards/0'), { recursive: true, force: true });
    for (let shard = 0; shard < plan.groups.length; shard++) await buildShard({ out: root, plan, shard, product: configured, mask, provider, store });
    const receiptPath = join(root, 'shards/0/receipt.json'), original = await readFile(receiptPath), receipt = JSON.parse(original.toString());
    const manyObjects = structuredClone(receipt);
    manyObjects.numeric.objects = Array.from({ length: 257 }, (_, i) => ({ ...receipt.numeric.objects[0], key: `object-${i}` }));
    expect(parseForecastShardReceipt(Buffer.from(JSON.stringify(manyObjects)), plan, 0).numeric!.objects).toHaveLength(257);
    manyObjects.numeric.objects[0].bytes = 64 * 1024 * 1024 + 1;
    expect(() => parseForecastShardReceipt(Buffer.from(JSON.stringify(manyObjects)), plan, 0)).toThrow();
    delete receipt.numeric;
    await writeFile(receiptPath, JSON.stringify(receipt));
    await expect(finalizeBuild({ out: root, plan, product: configured, mask, provider, store })).rejects.toThrow('numeric frame mismatch');
    await writeFile(receiptPath, original);
    const invalidOverview = JSON.parse(original.toString());
    const overviewObject = invalidOverview.numeric.objects.find((object: { key: string }) => object.key.includes('/overview-'));
    expect(overviewObject).toBeDefined();
    expect(invalidOverview.numeric.objects.some((object: { key: string }) => /\/lift-2-0\.(bin|idx)$/.test(object.key))).toBe(true);
    overviewObject.key = overviewObject.key.replace('/overview-2-', '/overview-invalid-');
    await writeFile(receiptPath, JSON.stringify(invalidOverview));
    await expect(finalizeBuild({ out: root, plan, product: configured, mask, provider, store })).rejects.toThrow('numeric object mismatch');
    await writeFile(receiptPath, original);
    const authority = workflowAuthority({ GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'owner/repo', GITHUB_SHA: 'a'.repeat(40), GITHUB_REF: 'refs/heads/main', GITHUB_WORKFLOW_REF: 'owner/repo/.github/workflows/forecast.yml@refs/heads/main', GITHUB_RUN_ID: '123', TARGET_ENV: 'staging', MODEL: 'gfs' });
    const manifestPath = await finalizeBuild({ out: root, plan, product: configured, mask, provider, store,
      onValidated: async result => {
        const get = vi.spyOn(store, 'get'), key = [...store.objects.keys()].find(item => /\/map-data\/.*\/wind-0\.bin$/.test(item))!;
        const object = store.objects.get(key)!, etag = object.etag;
        object.etag = 'tampered';
        await expect(publish(store, root, result.manifest, { authority, validated: result, receiptsOnly: true, publishNumericWind: true })).rejects.toThrow('receipt mismatch');
        object.etag = etag;
        get.mockClear();
        await publish(store, root, result.manifest, { authority, validated: result, receiptsOnly: true, publishNumericWind: true });
        for (const [hash, reference] of Object.entries(result.manifest.tool.pagedCoverage!)) {
          const bytes = store.objects.get(`coverage/${hash}/paged-v1/root.json`)!.bytes;
          expect({ bytes: bytes.length, sha256: sha256(bytes) }).toEqual(reference);
        }
        expect(get.mock.calls.filter(([name, range]) => name.includes('/map-data/') && name.endsWith('.bin') && range)).toHaveLength(0);
        // The sealed receipts replace a second verifyBuildReceipts pass: each frame descriptor is read once, by verifyRemoteWind.
        const descriptorReads = get.mock.calls.filter(([name]) => /\/map-data\/[^/]+\.json$/.test(name) && !name.endsWith('/layout.json')).map(([name]) => name);
        expect(descriptorReads).toHaveLength(result.manifest.frames.length);
        expect(new Set(descriptorReads).size).toBe(descriptorReads.length);
        expect(get.mock.calls.some(([name]) => name.includes('/terrain/'))).toBe(false);
        object.bytes[0] ^= 1;
        await expect(publish(store, root, result.manifest, { authority, validated: result, receiptsOnly: true })).rejects.toThrow('object corrupt');
        object.bytes[0] ^= 1;
        get.mockClear();
        await publish(store, root, result.manifest, { authority, validated: result, receiptsOnly: true });
        expect(get.mock.calls.some(([name, range]) => name.includes('/map-data/') && name.endsWith('.bin') && range)).toBe(true);
        get.mockRestore();
        // Verify buildObjects includes wind artifacts and validateBuild(..., remote) rejects missing wind receipts.
        const allObjects = await buildObjects(root, result.manifest, { store });
        expect(allObjects.length).toBeGreaterThan(forecastObjects(result.manifest).length);
        const receipts = await verifyBuildReceipts(root, result.manifest, store);
        const wrongPin = structuredClone(result.manifest), coverageHash = wrongPin.surfaces[0]!.coverage.hash;
        wrongPin.tool.pagedCoverage![coverageHash]!.sha256 = 'a'.repeat(64);
        await expect(verifyBuildReceipts(root, wrongPin, store)).rejects.toThrow('Manifest paged coverage identity mismatch');
        // A forcing cycle the plan never pinned would relabel the run.
        const relabelled = { ...result.manifest, source: { ...result.manifest.source, forcingCycle: '2026-01-01T00:00:00.000Z' } };
        await expect(verifyBuildReceipts(root, relabelled, store)).rejects.toThrow('Manifest forecast plan identity mismatch');
        await expect(validateBuild(root, result.manifest, mask, configured, {
          store,
          objects: receipts.filter(item => !item.key.endsWith('map-data.json'))
        })).rejects.toThrow('Remote receipt artifact set mismatch');
        // Verify rollback checks wind shards concurrently (bounded <= 4).
        const rawGet = store.get.bind(store);
        let activeRange = 0, peakRange = 0;
        const rangesFilled = laneBarrier(2);
        const rangeSpy = vi.spyOn(store, 'get').mockImplementation(async (name, range, ...rest) => {
          if (!name.includes('/map-data/') || !range) return rawGet(name, range, ...rest);
          activeRange++; peakRange = Math.max(peakRange, activeRange);
          try { await rangesFilled(); await new Promise(resolve => setTimeout(resolve, 15)); return await rawGet(name, range, ...rest); }
          finally { activeRange--; }
        });
        try {
          await rollback(store, 'gfs', result.manifest.buildId, authority);
          expect(peakRange).toBeGreaterThan(1);
          expect(peakRange).toBeLessThanOrEqual(4);
        } finally { rangeSpy.mockRestore(); }
        const prefix = `builds/gfs/${result.manifest.buildId}`, rootKey = `${prefix}/map-data.json`, layoutKey = `${prefix}/map-data/layout.json`;
        const manifestKey = `${prefix}/manifest.json`, pointerKey = 'catalog/gfs/latest.json';
        const originals = new Map([rootKey, layoutKey, manifestKey, pointerKey].map(key => [key, store.objects.get(key)!]));
        const originalLayout = await readFile(join(root, layoutKey)), originalRoot = await readFile(join(root, rootKey));
        async function replaceLayout(bytes: Buffer) {
          const descriptor = JSON.parse(originalRoot.toString());
          descriptor.layout = { bytes: bytes.length, sha256: sha256(bytes) };
          const rootBytes = Buffer.from(JSON.stringify(descriptor)), mapData = { bytes: rootBytes.length, sha256: sha256(rootBytes) };
          const changedManifest = { ...result.manifest, mapData }, pointer = JSON.parse(Buffer.from(originals.get(pointerKey)!.bytes).toString());
          pointer.retained.find((item: { buildId: string }) => item.buildId === result.manifest.buildId).mapData = mapData;
          for (const [key, body] of [[layoutKey, bytes], [rootKey, rootBytes], [manifestKey, Buffer.from(JSON.stringify(changedManifest))], [pointerKey, Buffer.from(JSON.stringify(pointer))]] as const) {
            store.objects.set(key, { ...originals.get(key)!, bytes: body });
          }
          await writeFile(join(root, layoutKey), bytes); await writeFile(join(root, rootKey), rootBytes);
          return changedManifest;
        }
        try {
          // A valid layout can exceed the 16 KiB chunk-index limit while staying within its own 32 KiB limit.
          const padded = Buffer.from(originalLayout.toString().padEnd(20 * 1024, ' '));
          const changedManifest = await replaceLayout(padded);
          await expect(buildObjects(root, changedManifest, { store })).resolves.toEqual(allObjects.map(object => object.key === layoutKey
            ? { ...object, bytes: padded.length, sha256: sha256(padded) }
            : object.key === rootKey ? { ...object, ...changedManifest.mapData } : object));
          await expect(rollback(store, 'gfs', result.manifest.buildId, authority)).resolves.toBeUndefined();
          const differing = JSON.parse(originalLayout.toString()); differing.levels++;
          const mismatch = await replaceLayout(Buffer.from(JSON.stringify(differing)));
          await expect(buildObjects(root, mismatch, { store })).rejects.toThrow('Wind frame layout mismatch');
          await expect(rollback(store, 'gfs', result.manifest.buildId, authority)).rejects.toThrow('Wind frame layout mismatch');
        } finally {
          for (const [key, object] of originals) store.objects.set(key, object);
          await writeFile(join(root, layoutKey), originalLayout); await writeFile(join(root, rootKey), originalRoot);
        }
        const head = store.head.bind(store), put = store.put.bind(store);
        let active = 0, peak = 0, activeBytes = 0, peakBytes = 0, heads = 0, peakHeads = 0;
        const putsFilled = laneBarrier(2);
        let headsFilled = laneBarrier(2);
        const maxShard = Math.max(...[...store.objects].filter(([name]) => name.includes('/map-data/') && name.endsWith('.bin')).map(([, item]) => item.bytes.length));
        const wind = (name: string) => name.includes('/map-data/') || name.endsWith('/map-data.json');
        const putSpy = vi.spyOn(store, 'put').mockImplementation(async (name, bytes, ...rest) => {
          if (!wind(name)) return put(name, bytes, ...rest);
          active++; activeBytes += bytes.byteLength; peak = Math.max(peak, active); peakBytes = Math.max(peakBytes, activeBytes);
          try { await putsFilled(); await new Promise(resolve => setTimeout(resolve, 5)); return await put(name, bytes, ...rest); }
          finally { active--; activeBytes -= bytes.byteLength; }
        });
        const headSpy = vi.spyOn(store, 'head').mockImplementation(async name => {
          if (!wind(name)) return head(name);
          heads++; peakHeads = Math.max(peakHeads, heads);
          try { await headsFilled(); await new Promise(resolve => setTimeout(resolve, 5)); return await head(name); }
          finally { heads--; }
        });
        try {
          // A retained build proves its existing wind objects; the receipt HEADs before CAS run as one bounded batch.
          await publish(store, root, result.manifest, { authority, validated: result, publishNumericWind: true });
          expect(peak).toBe(0);
          expect(peakHeads).toBeGreaterThan(1);
          expect(peakHeads).toBeLessThanOrEqual(16);
          peakHeads = 0; headsFilled = laneBarrier(2);
          // Without the objects, the local path uploads them again in at most four lanes.
          for (const name of [...store.objects.keys()]) if (wind(name)) store.objects.delete(name);
          await publish(store, root, result.manifest, { authority, validated: result, publishNumericWind: true });
          expect(peak).toBeGreaterThan(1);
          expect(peak).toBeLessThanOrEqual(4);
          expect(peakBytes).toBeLessThanOrEqual(4 * maxShard);
          expect(activeBytes).toBe(0);
          // Receipt HEADs before the pointer commit run as one bounded batch.
          expect(peakHeads).toBeGreaterThan(1);
          expect(peakHeads).toBeLessThanOrEqual(16);
        } finally { putSpy.mockRestore(); headSpy.mockRestore(); }
      } });
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    const pointer = storedModelPointerSchema.parse(JSON.parse(Buffer.from(store.objects.get('catalog/gfs/latest.json')!.bytes).toString()));
    expect(pointer.retained[0].mapData).toBeDefined();
    const bucket = { async get(key: string, options?: { range?: { offset: number; length: number } }) {
      const object = store.objects.get(key);
      if (!object) return null;
      const range = options?.range, bytes = range ? object.bytes.slice(range.offset, range.offset + range.length) : object.bytes.slice();
      return { size: object.bytes.length, etag: object.etag, httpEtag: `"${object.etag}"`, customMetadata: object.metadata ?? {}, ...(range ? { range } : {}), body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }) };
    } };
    const path = '../../api/src/index.js';
    const api = await import(path) as { createApp(options: { products: Record<string, ProductDefinition> }): { fetch(request: Request, env: unknown, ctx: unknown): Promise<Response> } };
    const app = api.createApp({ products: { gfs: configured } }), limiter = { async limit() { return { success: true }; } };
    const env = { BUCKET: bucket, SAMPLE_RATE_LIMITER: limiter, NUMERIC_RATE_LIMITER: limiter, AV_LOCAL_DEVELOPMENT: 'true', AV_RESPONSE_CACHE: 'off' }, ctx = { waitUntil() {} };
    const base = `http://localhost/v1/models/gfs/runs/${plan.buildId}/data/${manifest.frames[0].id}`;
    const descriptor = await app.fetch(new Request(base), env, ctx);
    expect(descriptor.status).toBe(200);
    const chunk = await app.fetch(new Request(`${base}/wind/0`), env, ctx);
    expect(chunk.status).toBe(200);
    expect((await chunk.arrayBuffer()).byteLength).toBeLessThanOrEqual(256 * 1024);
    const overview = await app.fetch(new Request(`${base}/overview-2/0`), env, ctx);
    expect(overview.status).toBe(200);
    const overviewBytes = (await overview.arrayBuffer()).byteLength;
    expect(overviewBytes).toBeGreaterThan(0);
    expect(overviewBytes).toBeLessThanOrEqual(256 * 1024);
  } finally { overrides.product = undefined; overrides.provider = undefined; overrides.mask = undefined; overrides.fine = undefined; await rm(root, { recursive: true, force: true }); }
}, 120_000);

it.each([
  { name: 'an even split', frameHours: [12, 24], shards: 2 as number | undefined, tail: {} },
  { name: 'tail shards', frameHours: [12, 24, 36], shards: undefined, tail: { tailFramesPerShard: 2, execution: { ...product.execution, shards: 2 } } }
])('finalizes opted-in numeric wind when a trailing shard lies past mapEndHour ($name)', async ({ frameHours, shards, tail }) => {
  const root = await mkdtemp(join(tmpdir(), 'av-numeric-short-map-')), store = new PublicationStore();
  try {
    const configured = { ...product, modelId: 'gfs', frameHours, mapEndHour: 12, ...tail }, source = fixtureProvider().provider;
    const provider: ForecastProvider = { ...source, async open(options) {
      const session = await source.open(options);
      return { ...session, async acquire(hour, target) {
        const frame = await session.acquire(hour, target), field = (value: number) => ({ values: new Float32Array(frame.activeIndices.length).fill(value), missing: new Uint8Array(frame.activeIndices.length) });
        frame.auxSurface = { u10mMps: field(4), v10mMps: field(2) };
        frame.auxLevels = { uWindMps: [field(6), field(8), field(10)], vWindMps: [field(3), field(4), field(5)] };
        return frame;
      } };
    } };
    overrides.product = configured; overrides.provider = provider; overrides.mask = mask;
    const cycle = new Date(Math.floor(Date.now() / 3600000) * 3600000 - 3600000).toISOString();
    const wholeDomain = await syntheticWholeDomain(root, configured); overrides.fine = wholeDomain.fine;
    const plan = await createBuildPlan({ out: root, cycle, product: configured, mask, provider, shards, store, numericWind: true, wholeDomain });
    expect(plan.groups).toEqual([[12], frameHours.slice(1)]);
    for (let shard = 0; shard < plan.groups.length; shard++) await buildShard({ out: root, plan, shard, product: configured, mask, provider, store });
    const tailReceiptPath = join(root, 'shards/1/receipt.json'), tailReceipt = JSON.parse(await readFile(tailReceiptPath, 'utf8'));
    expect(tailReceipt.numeric).toEqual({ frames: [], objects: [] });
    delete tailReceipt.numeric;
    await writeFile(tailReceiptPath, JSON.stringify(tailReceipt));
    const manifestPath = await finalizeBuild({ out: root, plan, product: configured, mask, provider, store });
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    expect(manifest.mapFrameCount).toBe(1);
    expect(manifest.mapData).toBeDefined();
    const mapData = JSON.parse(Buffer.from(store.objects.get(`builds/gfs/${plan.buildId}/map-data.json`)!.bytes).toString());
    expect(mapData.frames).toHaveLength(1);
  } finally { overrides.product = undefined; overrides.provider = undefined; overrides.mask = undefined; overrides.fine = undefined; await rm(root, { recursive: true, force: true }); }
}, 120_000);

it('renders the sharded raster fallback below the numeric detail zoom', async () => {
  const root = await mkdtemp(join(tmpdir(), 'av-numeric-coarse-')), store = new PublicationStore();
  try {
    const configured = { ...product, modelId: 'gfs', frameHours: [12, 24], maxNativeZoom: 2 }, source = fixtureProvider().provider;
    const provider: ForecastProvider = { ...source, async open(options) {
      const session = await source.open(options);
      return { ...session, async acquire(hour, target) {
        const frame = await session.acquire(hour, target), field = (value: number) => ({ values: new Float32Array(frame.activeIndices.length).fill(value), missing: new Uint8Array(frame.activeIndices.length) });
        frame.auxSurface = { u10mMps: field(4), v10mMps: field(2) };
        frame.auxLevels = { uWindMps: [field(6), field(8), field(10)], vWindMps: [field(3), field(4), field(5)] };
        return frame;
      } };
    } };
    const zoomed = { ...mask, maxZoom: 2, tiles: Uint8Array.of(255, 255, 31) };
    overrides.product = configured; overrides.provider = provider; overrides.mask = zoomed;
    const cycle = new Date(Math.floor(Date.now() / 3600000) * 3600000 - 3600000).toISOString();
    const wholeDomain = await syntheticWholeDomain(root, configured); overrides.fine = wholeDomain.fine;
    const plan = await createBuildPlan({ out: root, cycle, product: configured, mask: zoomed, provider, shards: 2, store, numericWind: true, coarseRaster: true, wholeDomain });
    expect(plan.coarseRaster).toBe(true);
    for (let shard = 0; shard < plan.groups.length; shard++) await buildShard({ out: root, plan, shard, product: configured, mask: zoomed, provider, store });
    const manifest = JSON.parse(await readFile(await finalizeBuild({ out: root, plan, product: configured, mask: zoomed, provider, store }), 'utf8'));
    const fine = manifest.surfaces.find((surface: { kind: string }) => surface.kind === 'fine');
    expect(manifest.mapData).toBeDefined();
    expect(fine.coverage.maxZoom).toBe(2);
    expect(manifest.artifacts.length).toBeGreaterThan(0);
    expect(manifest.artifacts.every((artifact: { maxZoom?: number }) => artifact.maxZoom === 0)).toBe(true);
    expect(manifest.metrics.capacity.rasterMaxZoom).toBe(0);
  } finally { overrides.product = undefined; overrides.provider = undefined; overrides.mask = undefined; overrides.fine = undefined; await rm(root, { recursive: true, force: true }); }
}, 120_000);
