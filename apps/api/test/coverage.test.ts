import { INDEXED_PRODUCT } from '~tests/model-fixtures';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { encodeJson, MemoryCache, r2Object, requestMetrics, sha256Hex } from './api-env';
import * as contracts from '@av/contracts';
import { canonicalGridJson, gridSchema, sparseCoverageFromDense, type ForecastSurfaceV5, type Grid } from '@av/contracts';
import { CoverageError, coverageMemory, openPointCoverage, resolveSparseCoverage } from '../src/coverage';
import { describeSparseCoverage } from '../../batch/src/coverage';
import { CACHE_MATCH_TIMEOUT_MS, inFlightAllocationBytes, reserveOptionalAllocation, type WaitContext } from '../src/resources';

const now = Date.parse('2026-11-01T00:00:00Z');
const regular: Grid = gridSchema.parse({ kind: 'regular-latlon', width: 3, height: 3, lon0: -1, lat0: 1, dx: 1, dy: -1, wrapLongitude: false, earthRadiusM: 6371229 });
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now); vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => undefined } }); });
afterEach(() => { vi.useRealTimers(); });

function sparseBlobFixture(version: 2 | 3 = 2) {
  const gridHash = sha256Hex(canonicalGridJson(regular));
  const coverage = sparseCoverageFromDense({ width: 3, height: 3, wrapLongitude: false, gridHash, output: Uint8Array.of(16, 0), halo: Uint8Array.of(239, 1) });
  const mask = { grid: regular, coverage, maxZoom: 0, tiles: Uint8Array.of(1) }, description = describeSparseCoverage(mask, INDEXED_PRODUCT);
  if (version === 3) {
    const { tiles: _, ...files } = description.descriptor.files;
    description.bytes = encodeJson({ ...description.descriptor, version, files });
    description.hash = sha256Hex(description.bytes);
  }
  const prefix = `coverage/${description.hash}`;
  const objects = new Map<string, Uint8Array>([[`${prefix}/manifest.json`, description.bytes], [`${prefix}/sparse.bin`, description.sparseBytes], ...(version === 2 ? [[`${prefix}/tiles.bin`, mask.tiles] as const] : [])]);
  const surface: ForecastSurfaceV5 = {
    id: 'fine', kind: 'fine', grid: regular, gridHash, coverage: { id: description.descriptor.id, hash: description.hash, maskKey: `${prefix}/manifest.json`, maxZoom: 0, gridHash }, layers: ['usable-lift-msl'],
    samples: { format: 'frame-group-block-shards-v1', blockSize: 16, channelOrder: 'frame-then-layer', channelCount: 1, blockCount: 1, storedCells: 9, coverageHash: description.hash, shards: [{ group: 0, firstFrame: 0, frameCount: 1, blockShard: 0, firstBlock: 0, blockCount: 1, storedCells: 9, bytes: 45, key: 'unused', sha256: 'a'.repeat(64) }] }
  };
  const get = vi.fn(async (key: string) => r2Object(objects.get(key)));
  return { coverage, mask, description, prefix, objects, surface, get, bucket: { get } as unknown as R2Bucket };
}

it('does not open a paged root when its descriptor is unavailable', async () => {
  const { surface } = sparseBlobFixture();
  const get = vi.fn(async (_key: string) => { throw new Error('descriptor down'); });
  const reference = { sha256: 'a'.repeat(64), bytes: 10 };
  await expect(openPointCoverage({ get } as unknown as R2Bucket, surface, [{ lat: 0, lon: 0 }], undefined, undefined, undefined, 'sample', reference)).rejects.toThrow('Storage read failed');
  expect(get.mock.calls.every(call => String(call[0]).endsWith('/manifest.json'))).toBe(true);
  expect(inFlightAllocationBytes()).toBe(0);
});

it('coalesces paged reads, releases caller leases, and preserves reads after one caller aborts', async () => {
  const { coverage, description, prefix, objects, surface, bucket, get } = sparseBlobFixture();
  const paged = await contracts.encodePagedSparseCoverage(coverage, coverage, description.hash, description.descriptor.files.sparse.sha256);
  const reference = { sha256: await contracts.sha256Hex(paged.rootBytes), bytes: paged.rootBytes.length };
  objects.set(`${prefix}/paged-v1/root.json`, paged.rootBytes);
  paged.pages.forEach((page, i) => objects.set(`${prefix}/paged-v1/p${i}.bin`, page));
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const original = get.getMockImplementation()!;
  get.mockImplementation(async key => { if (key.endsWith('/root.json')) await gate; return original(key); });
  const controller = new AbortController();
  const first = openPointCoverage(bucket, surface, [{ lat: 0, lon: 0 }], undefined, undefined, controller.signal, 'sample', reference);
  const abandoned = expect(first).rejects.toThrow('caller left');
  const second = openPointCoverage(bucket, surface, [{ lat: 0, lon: 0 }], undefined, undefined, undefined, 'sample', reference);
  controller.abort(new Error('caller left'));
  await abandoned;
  finish();
  const result = await second;
  expect(get.mock.calls.filter(([key]) => key.endsWith('/root.json'))).toHaveLength(1);
  expect(result.coverage.mask.coverage).toEqual(coverage);
  expect(inFlightAllocationBytes()).toBeGreaterThan(0);
  result.release(); result.release();
  expect(inFlightAllocationBytes()).toBe(0);
});

it('bounds a stalled paged read and cancels its late body', async () => {
  vi.useFakeTimers();
  const { surface } = sparseBlobFixture(), owners: Promise<unknown>[] = [];
  let finish!: (value: R2ObjectBody) => void;
  const get = vi.fn(() => new Promise<R2ObjectBody>(resolve => { finish = resolve; }));
  const context = { waitUntil(promise: Promise<unknown>) { owners.push(promise); } };
  const pending = openPointCoverage({ get } as unknown as R2Bucket, surface, [{ lat: 0, lon: 0 }], context, undefined, undefined, 'sample', { sha256: 'a'.repeat(64), bytes: 10 });
  const failed = expect(pending).rejects.toThrow('deadline');
  await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
  await vi.advanceTimersByTimeAsync(15_000);
  await failed;
  const cancel = vi.fn();
  finish({ size: 1, body: new ReadableStream({ cancel }) } as unknown as R2ObjectBody);
  await Promise.allSettled(owners);
  expect(cancel).toHaveBeenCalledOnce();
  expect(inFlightAllocationBytes()).toBe(0);
});

it('rejects inconsistent frame groups before caching them or loading the mask', async () => {
  const { surface, bucket, get } = sparseBlobFixture();
  surface.samples.shards.push({ ...surface.samples.shards[0]!, blockShard: 1, firstFrame: 1 });
  await expect(resolveSparseCoverage(bucket, surface)).rejects.toThrow(new CoverageError('Inconsistent frame group shard'));
  expect(get.mock.calls.some(([key]) => key.endsWith('sparse.bin'))).toBe(false);
  surface.samples.shards.pop();
  const lease = await resolveSparseCoverage(bucket, surface);
  expect(lease.coverage.groups[0]!.shards).toHaveLength(1);
  lease.release();
});

it('serves coverage whose descriptor has no tile bitset', async () => {
  const { coverage, surface, bucket } = sparseBlobFixture(3);
  const result = await resolveSparseCoverage(bucket, surface);
  expect(result.coverage.mask.coverage).toEqual(coverage);
  result.release();
});

it('lazily verifies sparse coverage and binds its canonical sample layout', async () => {
  const { coverage, description, prefix, objects, surface, get, bucket } = sparseBlobFixture();
  const binding = vi.spyOn(contracts, 'assertSampleLayoutBindingV5');
  const results = await Promise.all([resolveSparseCoverage(bucket, surface), resolveSparseCoverage(bucket, surface)]);
  expect(binding).toHaveBeenCalledTimes(1);
  expect(results[0].coverage.mask).toBe(results[1].coverage.mask);
  expect(results[0].coverage.mask.coverage).toEqual(coverage);
  expect(results[0].coverage.mask.tiles.byteLength).toBe(0);
  expect(results[0].coverage.layouts.get(1)!.storedCells).toBe(9);
  expect(coverageMemory(bucket).cachedBytes).toBe(coverageMemory(bucket).leasedBytes);
  for (const result of results) result.release();
  expect(get).toHaveBeenCalledTimes(2);
  expect(get.mock.calls.some(([key]) => key.endsWith('/tiles.bin'))).toBe(false);
  (await resolveSparseCoverage(bucket, surface)).release();
  expect(binding).toHaveBeenCalledTimes(1);
  await expect(resolveSparseCoverage(bucket, surface, undefined, [-1, -1, 1, 1])).rejects.toThrow('disagrees');
  await expect(resolveSparseCoverage(bucket, { ...surface, gridHash: '0'.repeat(64) })).rejects.toThrow('disagrees');
  const shortShard = { ...surface, samples: { ...surface.samples, shards: [{ ...surface.samples.shards[0]!, bytes: 44 }] } };
  await expect(resolveSparseCoverage(bucket, shortShard)).rejects.toThrow('disagrees');
  const corrupted = new Map(objects); corrupted.set(`${prefix}/sparse.bin`, Uint8Array.from(description.sparseBytes, (value, i) => i ? value : value ^ 1));
  await expect(resolveSparseCoverage({ get: async (key: string) => r2Object(corrupted.get(key)) } as unknown as R2Bucket, surface)).rejects.toThrow('hash mismatch');
  const { files } = description.descriptor;
  const oversized = encodeJson({ ...description.descriptor, files: { ...files, sparse: { ...files.sparse, bytes: 60 + 72 * 400000 } } });
  const oversizedHash = sha256Hex(oversized), oversizedKey = `coverage/${oversizedHash}/manifest.json`;
  const oversizedGet = vi.fn(async (key: string) => r2Object(key === oversizedKey ? oversized : undefined));
  const oversizedSurface = { ...surface, coverage: { ...surface.coverage, hash: oversizedHash, maskKey: oversizedKey }, samples: { ...surface.samples, coverageHash: oversizedHash } };
  await expect(resolveSparseCoverage({ get: oversizedGet } as unknown as R2Bucket, oversizedSurface)).rejects.toThrow('serving byte budget');
  expect(oversizedGet).toHaveBeenCalledTimes(1);
});

it('reuses verified sparse coverage blobs through storage-cache with Cache-Control on a cold isolate', async () => {
  const cache = new MemoryCache();
  vi.stubGlobal('caches', { default: cache });
  const { coverage, surface, get, bucket } = sparseBlobFixture();
  const waited: Promise<unknown>[] = [];
  const ctx: WaitContext = { cacheOrigin: 'https://api.test', waitUntil: (promise: Promise<unknown>) => { waited.push(promise); }, metrics: requestMetrics() };
  (await resolveSparseCoverage(bucket, surface, ctx)).release();
  await Promise.all(waited);
  expect(get).toHaveBeenCalledTimes(2);
  expect(ctx.metrics).toMatchObject({ r2Reads: 2, cacheHits: 0 });
  expect(cache.entries.size).toBe(0);
  expect(cache.internal.size).toBe(2);
  for (const [url, entry] of cache.internal) {
    expect(url.startsWith('https://api.test/__av-storage/v1/coverage%3A')).toBe(true);
    expect(entry.headers.get('cache-control')).toMatch(/^public, max-age=\d+$/);
    expect(Number(entry.headers.get('cache-control')!.split('max-age=')[1])).toBeGreaterThan(0);
  }
  const secondGet = vi.fn(get.getMockImplementation()!);
  const second: WaitContext = { cacheOrigin: 'https://api.test', waitUntil() {}, metrics: requestMetrics() };
  const hit = await resolveSparseCoverage({ get: secondGet } as unknown as R2Bucket, surface, second);
  hit.release();
  expect(secondGet).not.toHaveBeenCalled();
  expect(second.metrics).toMatchObject({ r2Reads: 0, cacheHits: 2 });
  expect(hit.coverage.mask.coverage).toEqual(coverage);
  for (const entry of cache.internal.values()) entry.bytes[0] ^= 1;
  const thirdGet = vi.fn(get.getMockImplementation()!);
  const thirdWaited: Promise<unknown>[] = [];
  const third: WaitContext = { cacheOrigin: 'https://api.test', waitUntil: promise => { thirdWaited.push(promise); }, metrics: requestMetrics() };
  const recovered = await resolveSparseCoverage({ get: thirdGet } as unknown as R2Bucket, surface, third);
  recovered.release();
  await Promise.all(thirdWaited);
  expect(third.metrics!.r2Reads).toBeGreaterThan(0);
  expect(recovered.coverage.mask.coverage).toEqual(coverage);
  expect(inFlightAllocationBytes()).toBe(0);
});

it('bounds oversized cached descriptors before falling back to R2', async () => {
  const { surface, get, bucket } = sparseBlobFixture();
  let sent = 0;
  const cancel = vi.fn(), waited: Promise<unknown>[] = [];
  vi.stubGlobal('caches', { default: {
    async match(request: Request) {
      if (!request.url.endsWith(encodeURIComponent(`coverage:${surface.coverage.hash}`))) return undefined;
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) { controller.enqueue(new Uint8Array(16 * 1024)); if (++sent === 64) controller.close(); }, cancel
      }, { highWaterMark: 0 }), {
        headers: {
          'x-av-bytes': String(1024 * 1024),
          'x-av-until': String(now + 60_000),
          'x-av-sha256': surface.coverage.hash
        }
      });
    },
    async put() {}
  } });
  (await resolveSparseCoverage(bucket, surface, { cacheOrigin: 'https://api.test', waitUntil: promise => { waited.push(promise); } })).release();
  await Promise.all(waited);
  expect(sent).toBe(0);
  expect(cancel).toHaveBeenCalledOnce();
  expect(get).toHaveBeenCalledTimes(2);
  expect(inFlightAllocationBytes()).toBe(0);
});

it('cancels a stalled cached body at its owner deadline and releases its allocation', async () => {
  vi.useFakeTimers(); vi.setSystemTime(now);
  const { surface, get, bucket } = sparseBlobFixture(), cancel = vi.fn(), owners: Promise<unknown>[] = [];
  vi.stubGlobal('caches', { default: {
    async match() {
      return new Response(new ReadableStream<Uint8Array>({ cancel }), {
        headers: { 'x-av-bytes': '1', 'x-av-until': String(now + 60_000), 'x-av-sha256': surface.coverage.hash }
      });
    },
    async put() {}
  } });
  const pending = resolveSparseCoverage(bucket, surface, { cacheOrigin: 'https://api.test', waitUntil: promise => { owners.push(promise); } });
  void pending.catch(() => {});
  await vi.waitFor(() => expect(inFlightAllocationBytes()).toBe(3));
  await vi.advanceTimersByTimeAsync(15_000);
  await expect(pending).rejects.toThrow('deadline');
  await Promise.allSettled(owners);
  expect(cancel).toHaveBeenCalledOnce();
  expect(get).not.toHaveBeenCalled();
  expect(inFlightAllocationBytes()).toBe(0);
});

it('times out a stalled coverage cache match after 1 s, falls back to R2, and cancels the late body', async () => {
  vi.useFakeTimers(); vi.setSystemTime(now);
  const { coverage, surface, get, bucket } = sparseBlobFixture(), owners: Promise<unknown>[] = [], cancel = vi.fn();
  let finish!: (response: Response) => void;
  const match = vi.fn<() => Promise<Response | undefined>>()
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
    .mockResolvedValue(undefined);
  vi.stubGlobal('caches', { default: { match, async put() {} } });
  const context: WaitContext = { cacheOrigin: 'https://api.test', metrics: requestMetrics(), waitUntil: (promise: Promise<unknown>) => { owners.push(promise); } };
  const pending = resolveSparseCoverage(bucket, surface, context);
  await vi.waitFor(() => expect(match).toHaveBeenCalledOnce());
  await vi.advanceTimersByTimeAsync(CACHE_MATCH_TIMEOUT_MS);
  const lease = await pending;
  expect(lease.coverage.mask.coverage).toEqual(coverage);
  lease.release();
  expect(context.metrics).toMatchObject({ r2Reads: 2, cacheMatchTimeouts: 1 });
  expect(get).toHaveBeenCalledTimes(2);
  finish(new Response(new ReadableStream<Uint8Array>({ cancel }), { headers: { 'content-length': '1' } }));
  await vi.advanceTimersByTimeAsync(0);
  await Promise.allSettled(owners);
  expect(cancel).toHaveBeenCalledOnce();
  expect(inFlightAllocationBytes()).toBe(0);
});

it('holds copied Cache API bodies in the optional allocation pool until every write settles', async () => {
  const { surface, bucket } = sparseBlobFixture(), owners: Promise<unknown>[] = [];
  const puts: { response: Response; finish(): void }[] = [];
  vi.stubGlobal('caches', { default: {
    async match() {},
    put(_request: Request, response: Response) { return new Promise<void>(finish => { puts.push({ response, finish }); }); }
  } });
  (await resolveSparseCoverage(bucket, surface, { cacheOrigin: 'https://api.test', waitUntil: promise => { owners.push(promise); } })).release();
  await vi.waitFor(() => expect(puts).toHaveLength(2));
  expect(inFlightAllocationBytes()).toBe(puts.reduce((sum, { response }) => sum + Number(response.headers.get('content-length')) * 2, 0));
  await Promise.all(puts.map(async ({ response, finish }) => { await response.arrayBuffer(); finish(); }));
  await Promise.all(owners);
  expect(inFlightAllocationBytes()).toBe(0);
});

it.each([true, false])('preserves coverage and releases write allocations when Cache API put fails (sync=%s)', async sync => {
  const { coverage, surface, bucket } = sparseBlobFixture(), owners: Promise<unknown>[] = [];
  vi.stubGlobal('caches', { default: {
    async match() {},
    put() { if (sync) throw new Error('cache unavailable'); return Promise.reject(new Error('cache unavailable')); }
  } });
  const lease = await resolveSparseCoverage(bucket, surface, { cacheOrigin: 'https://api.test', waitUntil: promise => { owners.push(promise); } });
  await Promise.all(owners);
  expect(lease.coverage.mask.coverage).toEqual(coverage);
  lease.release();
  expect(inFlightAllocationBytes()).toBe(0);
});

it('uses optional allocation for coverage cache writes so fills skip when optional share is full', async () => {
  const { coverage, surface, bucket } = sparseBlobFixture(), owners: Promise<unknown>[] = [], put = vi.fn(async () => {});
  vi.stubGlobal('caches', { default: { async match() {}, put } });
  const holdOptional = reserveOptionalAllocation(8 * 1024 * 1024)!;
  try {
    const lease = await resolveSparseCoverage(bucket, surface, { cacheOrigin: 'https://api.test', waitUntil: promise => { owners.push(promise); } });
    await Promise.all(owners);
    expect(lease.coverage.mask.coverage).toEqual(coverage);
    lease.release();
    expect(put).not.toHaveBeenCalled();
  } finally { holdOptional(); }
  expect(inFlightAllocationBytes()).toBe(0);
});
