import { waitFor } from '~tests/wait-for.js';
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import { sha256Hex } from '@av/contracts';
import { admit, manifest, pointer, pointerCacheState } from '../src/publication';
import { matchStorageBytes, storeStorageBytes } from '../src/storage-cache';
import { verified } from '../src/wind-data';
import { CACHE_MATCH_TIMEOUT_MS, inFlightAllocationBytes, reserveAllocation, type WaitContext } from '../src/resources';
import { MemoryCache, narrowBounds, r2Object, requestMetrics } from './api-env';
import { NOW, createV5Fixture } from './v5-fixture';

let cache: MemoryCache, cacheMatch: MockInstance<MemoryCache['match']>, cachePut: MockInstance<MemoryCache['put']>;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); cache = new MemoryCache(); cacheMatch = vi.spyOn(cache, 'match'); cachePut = vi.spyOn(cache, 'put'); vi.stubGlobal('caches', { default: cache }); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
function context(origin = 'https://api.test') {
  const pending: Promise<unknown>[] = [];
  const ctx: WaitContext = { cacheOrigin: origin, metrics: requestMetrics(), waitUntil(promise) { pending.push(promise); } };
  return { ctx, async settle() { while (pending.length) await Promise.all(pending.splice(0)); } };
}
const retained = ({ manifest: { buildId, model, cycle, expiresAt } }: ReturnType<typeof createV5Fixture>) =>
  ({ buildId, manifestKey: `builds/${model}/${buildId}/manifest.json`, cycle, expiresAt });
/** Loads `fixture`'s manifest through `ctx` against `product`, default its own. */
const load = (fixture: ReturnType<typeof createV5Fixture>, ctx: WaitContext, product = fixture.product) =>
  manifest(fixture.bucket, fixture.manifest.model, fixture.buildId, retained(fixture), ctx, product);
const nextBuild = '20261101T000000Z-00000000-0000-0000-0000-000000000002';

it('shares validated publication bytes across cold bucket handles without extending pointer freshness', async () => {
  const first = createV5Fixture(), owner = context();
  const admitted = async (fixture: typeof first, ctx: WaitContext) => {
    const entry = await admit(fixture.bucket, fixture.manifest.model, fixture.buildId, ctx);
    return manifest(fixture.bucket, fixture.manifest.model, fixture.buildId, entry, ctx, fixture.product);
  };
  await admitted(first, owner.ctx); await owner.settle();
  expect(first.get).toHaveBeenCalledTimes(2);
  vi.setSystemTime(NOW + 10_000);
  const second = createV5Fixture(), visitor = context();
  expect(await admitted(second, visitor.ctx)).toEqual(first.manifest); await visitor.settle();
  expect(second.get).not.toHaveBeenCalled();
  expect(visitor.ctx.metrics).toMatchObject({ r2Reads: 0, cacheHits: 2 });
  expect(pointerCacheState(await pointer(second.bucket, second.manifest.model))).toMatchObject({ until: NOW + 15_000 });
  vi.setSystemTime(NOW + 15_000);
  await pointer(second.bucket, second.manifest.model, false, visitor.ctx); await visitor.settle();
  expect(second.get).toHaveBeenCalledTimes(1);
  expect(pointerCacheState(await pointer(second.bucket, second.manifest.model))).toMatchObject({ until: NOW + 30_000 });
});

it('bypasses shared pointer bytes for membership refresh and keeps API origins separate', async () => {
  const old = createV5Fixture(), first = context();
  await pointer(old.bucket, old.manifest.model, false, first.ctx); await first.settle();
  vi.setSystemTime(NOW + 2000);
  const next = createV5Fixture({ buildId: nextBuild }), second = context();
  const entry = await admit(next.bucket, next.manifest.model, next.buildId, second.ctx); await second.settle();
  expect(entry.buildId).toBe(nextBuild);
  expect(next.get).toHaveBeenCalledTimes(1);
  const separate = createV5Fixture(), staging = context('https://staging.test');
  expect((await pointer(separate.bucket, separate.manifest.model, false, staging.ctx)).latestBuildId).toBe(separate.buildId);
  await staging.settle(); expect(separate.get).toHaveBeenCalledTimes(1);
});

it('rechecks retained membership and deployed product compatibility before using a shared manifest', async () => {
  const fixture = createV5Fixture(), first = context();
  await pointer(fixture.bucket, fixture.manifest.model, false, first.ctx);
  await load(fixture, first.ctx);
  await first.settle();
  const second = createV5Fixture(), next = context();
  await expect(load(second, next.ctx, narrowBounds(second.product))).rejects.toThrow('admitted product');
  expect(second.get).not.toHaveBeenCalled();
  vi.setSystemTime(NOW + 15_000);
  const removed = createV5Fixture({ buildId: nextBuild }), third = context();
  await pointer(removed.bucket, removed.manifest.model, false, third.ctx);
  vi.setSystemTime(NOW + 16_000);
  await expect(admit(removed.bucket, removed.manifest.model, fixture.buildId, third.ctx)).rejects.toMatchObject({ code: 'not-retained' });
  await third.settle();
  expect(removed.get.mock.calls.every(([key]) => key.startsWith('catalog/'))).toBe(true);
});

it('recovers corrupt or schema-invalid shared bytes from R2 and never caches rejected manifests', async () => {
  const fixture = createV5Fixture(), first = context();
  await load(fixture, first.ctx); await first.settle();
  const [key, stored] = [...cache.internal][0]; stored.bytes[0] ^= 1;
  const second = createV5Fixture(), next = context();
  await load(second, next.ctx); await next.settle();
  expect(second.get).toHaveBeenCalledTimes(1);
  await storeStorageBytes(`manifest:${retained(fixture).manifestKey}:${fixture.manifest.cycle}:${fixture.manifest.expiresAt}`,
    { bytes: new TextEncoder().encode('{}'), until: Date.parse(fixture.manifest.expiresAt) }, next.ctx);
  const third = createV5Fixture();
  await load(third, next.ctx); await next.settle();
  expect(third.get).toHaveBeenCalledTimes(1);
  expect(cache.internal.get(key)!.bytes).toEqual(fixture.objects.get(retained(fixture).manifestKey));
  cache.internal.clear();
  const invalid = createV5Fixture();
  await expect(load(invalid, next.ctx, narrowBounds(invalid.product))).rejects.toThrow('admitted product');
  await next.settle(); expect(cache.internal.size).toBe(0);
});

it('treats cache outages as optional and releases failed cache-write reservations', async () => {
  cacheMatch.mockRejectedValue(new Error('cache unavailable'));
  cachePut.mockRejectedValue(new Error('cache unavailable'));
  const fixture = createV5Fixture(), owner = context();
  await pointer(fixture.bucket, fixture.manifest.model, false, owner.ctx);
  await load(fixture, owner.ctx);
  await owner.settle();
  expect(fixture.get).toHaveBeenCalledTimes(2);
  expect(inFlightAllocationBytes()).toBe(0);
});

it('holds the cache-write permit until settlement and preserves allocations on oversized cache reads', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  cachePut.mockImplementationOnce(async () => { await gate; });
  const owner = context(), bytes = new Uint8Array(1024);
  const put = storeStorageBytes('held', { bytes, until: NOW + 1000 }, owner.ctx);
  await waitFor(() => expect(cachePut).toHaveBeenCalledTimes(1));
  expect(inFlightAllocationBytes()).toBe(2048);
  release(); await put; expect(inFlightAllocationBytes()).toBe(0);
  await storeStorageBytes('oversized', { bytes, until: NOW + 1000 }, owner.ctx);
  expect(await matchStorageBytes('oversized', 512, owner.ctx, new AbortController().signal)).toBeUndefined();
  const free = reserveAllocation(32 * 1024 * 1024);
  try { expect(await matchStorageBytes('oversized', 1024, owner.ctx, new AbortController().signal)).toBeUndefined(); }
  finally { free(); }
  expect(inFlightAllocationBytes()).toBe(0);
});

it('honors cancellation and absolute expiry while consuming shared cache bytes', async () => {
  const owner = context(), bytes = Uint8Array.of(1, 2, 3), controller = new AbortController();
  await storeStorageBytes('data', { bytes, until: NOW + 1000 }, owner.ctx);
  const original = MemoryCache.prototype.match.bind(cache);
  cacheMatch.mockImplementationOnce(async request => { const response = await original(request); controller.abort(new Error('cancelled')); return response; });
  await expect(matchStorageBytes('data', 3, owner.ctx, controller.signal)).rejects.toThrow('cancelled');
  vi.setSystemTime(NOW + 1000);
  expect(await matchStorageBytes('data', 3, owner.ctx, new AbortController().signal)).toBeUndefined();
  expect(inFlightAllocationBytes()).toBe(0);
});

it('reads storage when a shared cache lookup stalls, and discards the late hit', async () => {
  vi.useFakeTimers(); vi.setSystemTime(NOW);
  const owner = context(), first = createV5Fixture();
  await pointer(first.bucket, first.manifest.model, false, owner.ctx); await owner.settle();
  let release!: () => void, cancelled = false;
  cacheMatch.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(new Response(new ReadableStream({ cancel() { cancelled = true; } }))); }));
  const fixture = createV5Fixture(), visitor = context();
  const pending = pointer(fixture.bucket, fixture.manifest.model, false, visitor.ctx);
  await vi.advanceTimersByTimeAsync(CACHE_MATCH_TIMEOUT_MS);
  expect((await pending).latestBuildId).toBe(fixture.buildId);
  expect(fixture.get).toHaveBeenCalledTimes(1);
  expect(visitor.ctx.metrics).toMatchObject({ cacheMatchTimeouts: 1 });
  release(); await vi.advanceTimersByTimeAsync(0); await visitor.settle();
  expect(cancelled).toBe(true);
  expect(inFlightAllocationBytes()).toBe(0);
});

it('skips optional cache fills once pending fills hold their share, keeping the rest for reads', async () => {
  const owner = context(), stalled: (() => void)[] = [];
  cachePut.mockImplementation(() => new Promise<void>(resolve => { stalled.push(resolve); }));
  const bytes = new Uint8Array(512 * 1024);
  const fills = Array.from({ length: 32 }, (_, i) => storeStorageBytes(`fill-${i}`, { bytes, until: NOW + 60_000 }, owner.ctx));
  await waitFor(() => expect(stalled).toHaveLength(8));
  expect(inFlightAllocationBytes()).toBe(8 * 1024 * 1024);
  const release = reserveAllocation(24 * 1024 * 1024);
  release();
  for (const resolve of stalled) resolve();
  await Promise.all(fills);
  expect(inFlightAllocationBytes()).toBe(0);
});

it('validates coalesced manifest callers independently and publishes bytes once after successful validation', async () => {
  const fixture = createV5Fixture(), owner = context();
  const results = await Promise.allSettled([load(fixture, owner.ctx, narrowBounds(fixture.product)), load(fixture, owner.ctx), load(fixture, owner.ctx)]);
  expect(results[0]).toMatchObject({ status: 'rejected', reason: { code: 'publication-invalid' } });
  expect(results[1]).toMatchObject({ status: 'fulfilled', value: fixture.manifest });
  expect(results[2]).toMatchObject({ status: 'fulfilled', value: fixture.manifest });
  await owner.settle();
  expect(fixture.get).toHaveBeenCalledTimes(1);
  expect(cachePut).toHaveBeenCalledTimes(1);
  const second = createV5Fixture(), visitor = context();
  await load(second, visitor.ctx);
  await visitor.settle(); expect(second.get).not.toHaveBeenCalled();
});

it('reuses a valid 64-hex sha256 in storeStorageBytes and falls back to hashing when absent or malformed', async () => {
  const owner = context();
  const payload = new TextEncoder().encode('verified-storage-payload');
  const expectedDigest = await sha256Hex(payload);
  const digestSpy = vi.spyOn(crypto.subtle, 'digest');

  await storeStorageBytes('verified-key', { bytes: payload, until: NOW + 60_000, verifiedSha256: expectedDigest }, owner.ctx);
  expect(digestSpy).not.toHaveBeenCalled();
  const storedValid = cache.internal.get('https://api.test/__av-storage/v1/verified-key');
  expect(storedValid?.headers.get('x-av-sha256')).toBe(expectedDigest);
  const matchedValid = await matchStorageBytes('verified-key', payload.byteLength, owner.ctx, new AbortController().signal);
  expect(matchedValid).toMatchObject({ bytes: payload, until: NOW + 60_000, sha256: expectedDigest });

  const malformed = [undefined, '', 'short', 'g'.repeat(64), expectedDigest.toUpperCase()];
  for (const [index, bad] of malformed.entries()) {
    digestSpy.mockClear();
    const key = `fallback-${index}`;
    await storeStorageBytes(key, { bytes: payload, until: NOW + 60_000, verifiedSha256: bad }, owner.ctx);
    expect(digestSpy).toHaveBeenCalledTimes(1);
    const stored = cache.internal.get(`https://api.test/__av-storage/v1/${key}`);
    expect(stored?.headers.get('x-av-sha256')).toBe(expectedDigest);
    const matched = await matchStorageBytes(key, payload.byteLength, owner.ctx, new AbortController().signal);
    expect(matched).toMatchObject({ bytes: payload, until: NOW + 60_000, sha256: expectedDigest });
  }
});

it('avoids rehashing already-verified wind objects and probed manifests when populating storage-cache', async () => {
  const owner = context();
  const windBytes = new Uint8Array([10, 20, 30, 40, 50]);
  const windDigest = await sha256Hex(windBytes);
  const bucket = { get: vi.fn(async () => r2Object(windBytes)) } as unknown as R2Bucket;
  const expiresAt = new Date(NOW + 60_000).toISOString();
  const digestSpy = vi.spyOn(crypto.subtle, 'digest');

  const loadedWind = await verified(bucket, 'builds/gfs/b1/map-data.json', { bytes: windBytes.byteLength, sha256: windDigest }, 1024, expiresAt, owner.ctx, new AbortController().signal);
  await owner.settle();
  expect(loadedWind).toEqual(windBytes);
  // One SHA-256 in readVerifiedObject; zero rehash in storeStorageBytes.
  expect(digestSpy).toHaveBeenCalledTimes(1);
  const windCacheEntry = [...cache.internal.values()][0];
  expect(windCacheEntry?.headers.get('x-av-sha256')).toBe(windDigest);

  // Verified probeDigest in manifest() also skips rehash in storeStorageBytes.
  cache.internal.clear();
  const fixture = createV5Fixture();
  const entry = retained(fixture);
  const manifestBytes = fixture.objects.get(entry.manifestKey)!;
  const manifestDigest = await sha256Hex(manifestBytes);
  digestSpy.mockClear();
  await manifest(fixture.bucket, fixture.manifest.model, fixture.buildId, entry, owner.ctx, fixture.product, undefined, manifestDigest);
  await owner.settle();
  const manifestCacheEntry = [...cache.internal.values()][0];
  expect(manifestCacheEntry?.headers.get('x-av-sha256')).toBe(manifestDigest);
  // Digest calls: 1 for probeDigest verification + 1 per surface gridHash in checkProduct; 0 extra in storeStorageBytes.
  expect(digestSpy).toHaveBeenCalledTimes(1 + fixture.manifest.surfaces.length);
});
