import { waitFor } from '~tests/wait-for.js';
import { FINE_TOP, FINE_TOP_BYTES, WIND_FRAME_LIMIT, WIND_OVERVIEW_CHUNK_BYTES, WIND_PACK_MAX_BYTES, WIND_PACK_MAX_SPANS } from '@av/contracts/wind-data';
import { expect, it, vi } from 'vitest';
import { bytesResponse, deferred, fakeFetch, fetchInOrder, untilAbort } from '~tests/client-fetch.ts';
import { FramePacks, WindTransport } from './client-wind-transport.ts';
import type { ForecastRequestSpec } from './client-request-scheduler.ts';
import { createPreparationBudget } from './client-preparation-budget.ts';
import { WindCapacityError, WindDataCache } from './client-wind-cache.ts';

const url = 'https://api.test/v1/models/m/runs/b/data/f001/field-star-rating/7', bytes = 4096, later = () => Date.now() + 60_000;

it('refreshes an unavailable build without displacing another until the cache fills', () => {
  const cache = new WindDataCache();
  for (let i = 0; i < 64; i++) cache.markBuildUnavailable(String(i), 0);
  cache.markBuildUnavailable('0', 1);
  expect(cache.isBuildUnavailable('1', 1)).toBe(true);
  cache.markBuildUnavailable('64', 1);
  expect(cache.isBuildUnavailable('1', 1)).toBe(false);
  expect(cache.isBuildUnavailable('0', 30_000)).toBe(true);
  expect(cache.isBuildUnavailable('0', 30_001)).toBe(false);
});

it('serves a fresh entry for a chunk whose cancelled fill is still settling, and keeps it when that fill ends', async () => {
  const cache = new WindDataCache();
  const first = cache.take(url, bytes, later());
  let finish!: () => void;
  const pending = cache.start([first], () => new Promise(resolve => { finish = () => resolve(null); }));
  cache.release(first);
  expect(pending.controller.signal.aborted).toBe(true);
  // A quick jump back asks for the same chunk before the cancelled read has settled.
  const second = cache.take(url, bytes, later());
  expect(second).not.toBe(first);
  expect(cache.allocatedBytes).toBe(bytes);
  await Promise.resolve(); finish(); await pending.promise;
  second.used = bytes;
  expect(cache.hasReady(url, bytes)).toBe(true);
  expect(cache.allocatedBytes).toBe(bytes);
  cache.release(second);
  expect(cache.take(url, bytes, later())).toBe(second);
});

it('finds ready chunks by URL and forgets removed ones', () => {
  const cache = new WindDataCache();
  const entry = cache.take(url, bytes, later());
  expect(cache.hasReady(url, bytes)).toBe(false);
  entry.used = bytes; cache.release(entry);
  expect(cache.hasReady(url, bytes)).toBe(true);
  expect(cache.hasReady(url, bytes * 2)).toBe(false);
  expect(cache.evictUnreferenced()).toBe(bytes);
  expect(cache.hasReady(url, bytes)).toBe(false);
  expect(cache.allocatedBytes).toBe(0);
});

it('admits lazy slots separately from bytes and evicts the least recently used idle tile for either limit', () => {
  const cache = new WindDataCache(WIND_FRAME_LIMIT, 3), size = WIND_FRAME_LIMIT / 2;
  for (const key of ['a', 'b']) cache.seedReady(key, new Uint8Array(size), later());
  cache.release(cache.take('a', size, later()));
  const lazy = (key: string) => cache.take(key, size, later(), true, true);
  const c = lazy('c');
  expect(cache.has('b')).toBe(true);
  cache.allocate(c, true);
  expect([cache.has('a'), cache.has('b')]).toEqual([true, false]);
  const d = lazy('d'), e = lazy('e');
  expect(cache.has('a')).toBe(false);
  expect(cache.allocatedBytes).toBe(size);
  expect(() => lazy('f')).toThrow(WindCapacityError);
  cache.allocate(d, true);
  expect(() => cache.allocate(e, true)).toThrow(WindCapacityError);
  for (const tile of [c, d, e]) cache.release(tile);
  expect(cache.allocatedBytes).toBe(0);
});

it('reclaims only the bytes requested and keeps active and settling reads leased through a clear', async () => {
  const budget = createPreparationBudget(4 * bytes), cache = new WindDataCache(undefined, undefined, budget);
  const empty = cache.take('empty', bytes, later(), true, true);
  empty.used = 0; cache.release(empty);
  const active = cache.take('active', bytes, later()), pending = cache.take('pending', bytes, later());
  active.used = bytes;
  const fill = cache.start([pending], async () => null);
  cache.release(pending);
  for (const key of ['old', 'recent']) cache.seedReady(key, new Uint8Array(bytes), later());
  const other = budget.reserve('other', 1)!;
  expect([cache.has('empty'), cache.has('old'), cache.has('recent')]).toEqual([true, false, true]);
  expect(cache.evictUnreferenced()).toBe(bytes);
  expect(cache.has('empty')).toBe(false);
  cache.clear();
  expect(cache.hasReady('active', bytes)).toBe(false);
  expect(budget.used).toBe(2 * bytes + 1);
  await fill.promise;
  expect(budget.used).toBe(bytes + 1);
  cache.release(active); other.release();
  expect(budget.used).toBe(0);
});

it('counts only the first live backing of each tile, prioritising the selected frame then cache order', () => {
  const cache = new WindDataCache(), expiry = later();
  const earlier = root.replace('f001', 'f002'), laterFrame = root.replace('f001', 'f003');
  // The first backing in cache order has the wrong capacity for this plan.
  cache.take(laterFrame + '/fine/1', bytes / 2, expiry);
  cache.take(earlier, WIND_FRAME_LIMIT, expiry);
  cache.take(laterFrame + '/fine/1', bytes, expiry);
  cache.take(root + '/fine/1', bytes, expiry);
  cache.take(root + '/fine/2', bytes, Date.now() - 1);
  cache.take(root + '/fine/2', bytes / 2, expiry);
  cache.take(root.replace('/b/', '/c/') + '/fine/2', bytes, expiry);
  const twin = cache.take(root + '/fine/3', bytes, Date.now() - 1, true, true);
  cache.take(twin.url, bytes, expiry);
  twin.expiresAt = expiry;
  cache.start([cache.take(root + '/fine/4', bytes, expiry)], () => Promise.resolve(null)).controller.abort();

  const scan = cache.horizonScan(root), resources = [1, 2, 3, 4, 4].map(fine);
  expect(scan(resources, 1).remaining).toBe(WIND_FRAME_LIMIT + 3 * bytes);
  expect(scan(resources, 2).remaining).toBe(WIND_FRAME_LIMIT + 7 * bytes);
  expect(scan(resources, 3).remaining).toBe(2 * WIND_FRAME_LIMIT + 10 * bytes);
  expect(scan([fine(2)], 1).remaining).toBe(bytes);
  expect(scan([{ ...fine(1), kind: 'wind' }], 1).remaining).toBe(bytes);
});

it('reclaims only idle tiles outside the horizon and reserves space for the response', () => {
  const limit = WIND_FRAME_LIMIT + 2 * bytes;
  const budget = createPreparationBudget(limit + 2 * bytes), cache = new WindDataCache(limit, undefined, budget);
  budget.reserve('raster', bytes);
  for (const tile of [1, 2]) expect(cache.seedReady(root + '/fine/' + tile, new Uint8Array(bytes), later())).toBe(true);
  const scan = cache.horizonScan(root);
  expect(scan([fine(1), fine(3)], 1, bytes)).toEqual({ remaining: WIND_FRAME_LIMIT + bytes, fits: true, resource: null });
  expect(scan([fine(1), fine(3)], 1, bytes + 1).resource).toBe('preparation');
  expect(scan([fine(1), fine(2), fine(3)], 1).resource).toBe('numeric');
  cache.take(root + '/fine/2', bytes, later());
  expect(cache.horizonScan(root)([fine(1), fine(3)], 1).resource).toBe('numeric');
});

it('clearFailuresFor only lifts cooldowns for the matching build and frame', () => {
  const cache = new WindDataCache();
  const now = 1_000_000;
  const targetDesc = 'https://api.test/v1/models/gfs/runs/build-a/data/f001';
  const targetChunk = 'https://api.test/v1/models/gfs/runs/build-a/data/f001/wind/7';
  const prefixFrame = 'https://api.test/v1/models/gfs/runs/build-a/data/f0010/wind/7';
  const otherFrame = 'https://api.test/v1/models/gfs/runs/build-a/data/f002/wind/7';
  const otherBuild = 'https://api.test/v1/models/gfs/runs/build-b/data/f001/wind/7';
  for (const item of [targetDesc, targetChunk, prefixFrame, otherFrame, otherBuild]) cache.recordFailure(item, now);

  cache.clearFailuresFor('build-a', 'f001');

  expect(cache.failureRemaining(targetDesc, now)).toBe(0);
  expect(cache.failureRemaining(targetChunk, now)).toBe(0);
  expect(cache.failureRemaining(prefixFrame, now)).toBeGreaterThan(0);
  expect(cache.failureRemaining(otherFrame, now)).toBeGreaterThan(0);
  expect(cache.failureRemaining(otherBuild, now)).toBeGreaterThan(0);
});

const root = 'https://api.test/v1/models/m/runs/b/data/f001';
const fine = (tile: number) => ({ kind: 'fine', tile, bytes });
const decode = (_kind: string, data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

it.each(['seconds', 'date', 'abort'])('respects numeric Retry-After without holding the response or tile (%s)', async kind => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 20) });
  try {
    const budget = createPreparationBudget(1024 * 1024), cache = new WindDataCache(undefined, undefined, budget);
    const retry = kind === 'date' ? new Date(Date.now() + 10_000).toUTCString() : '10';
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': retry } }))
      .mockResolvedValueOnce(bytesResponse(new Uint8Array(bytes)));
    const source = new WindTransport(cache, budget, { fetchImpl }), cancel = new AbortController();
    const pending = source.fetchChunks(root, later(), [fine(1)], cancel.signal, decode);
    await vi.advanceTimersByTimeAsync(9999);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(budget.used).toBe(0);
    if (kind === 'abort') {
      cancel.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(fetchImpl).toHaveBeenCalledOnce();
    } else {
      await vi.advanceTimersByTimeAsync(1000);
      expect(await pending).toHaveLength(1);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    }
    source.releaseAll(); cache.clear();
    expect(budget.used).toBe(0);
  } finally { vi.useRealTimers(); }
});

it('keeps a numeric server deadline beyond the normal cooldown with retries exhausted', async () => {
  const cache = new WindDataCache();
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }));
  const source = new WindTransport(cache, undefined, { fetchImpl, retries: 0 });
  await expect(source.fetchChunks(root, later(), [fine(1)], new AbortController().signal, decode)).rejects.toThrow('429');
  for (const reset of [() => cache.clearFailuresFor('b', 'f001'), () => cache.clearFailures()]) {
    reset();
    expect(cache.failureRemaining(root + '/fine/1')).toBeGreaterThan(110_000);
    await expect(source.fetchChunks(root, later(), [fine(1)], new AbortController().signal, decode)).rejects.toThrow('cooling');
  }
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it.each(['wind', 'map'])('applies a fine 404 to just the readers of the missing tile, %s first', async first => {
  // Native needs 0–2, map can draw any of 1–3. A span 404 retries its tiles individually.
  for (const missing of [0, 1, 3]) {
    const budget = createPreparationBudget(1024 * 1024), expires = later();
    const windCache = new WindDataCache(undefined, undefined, budget), mapCache = new WindDataCache(undefined, undefined, budget);
    mapCache.shareFineWith(windCache);
    const fetchImpl = fakeFetch(url => {
      const [lo, hi = lo] = url.split('/').at(-1)!.split('-').map(Number);
      return lo! <= missing && missing <= hi! ? new Response(null, { status: 404 }) : bytesResponse(new Uint8Array((hi! - lo! + 1) * bytes));
    });
    const options = { fetchImpl, coalesceSpans: true }, signal = new AbortController().signal;
    const wind = new WindTransport(windCache, budget, options), map = new WindTransport(mapCache, budget, options);
    const loadWind = () => wind.fetchChunks(root, expires, [0, 1, 2].map(fine), signal, decode);
    const loadMap = () => map.fetchChunks(root, expires, [1, 2, 3].map(fine), signal, decode, true);
    const result = first === 'wind' ? [loadWind(), loadMap()] : [loadMap(), loadWind()];
    const [native, mosaic] = await Promise.allSettled(first === 'wind' ? result : result.reverse());
    expect(native?.status).toBe(missing === 3 ? 'fulfilled' : 'rejected');
    if (native?.status === 'rejected') expect(native.reason.message).toBe('Numeric chunk missing');
    expect(mosaic?.status === 'fulfilled' && mosaic.value.map(item => item.tile)).toEqual([1, 2, 3].filter(tile => tile !== missing));
    // After the span splits, each cache can request the tile once for its own reader.
    expect(fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/fine/1')).length).toBeLessThanOrEqual(2);
    wind.releaseAll(); map.releaseAll(); windCache.clear(); mapCache.clear();
    expect(budget.used).toBe(0);
  }
});

it('promotes a shared fine fill and cancels only after its last reader leaves, allowing immediate retry', async () => {
  const budget = createPreparationBudget(1024 * 1024), expires = later();
  const windCache = new WindDataCache(undefined, undefined, budget), mapCache = new WindDataCache(undefined, undefined, budget);
  mapCache.shareFineWith(windCache);
  const started = deferred(), cancelled = deferred(), finish = deferred(), promote = vi.fn();
  const request = vi.fn((spec: ForecastRequestSpec) => {
    started.resolve();
    const response = deferred<Response>();
    return { response: response.promise, settled: finish.promise.finally(() => spec.responseLease?.lease.release()), promote, cancel(reason?: unknown) { cancelled.resolve(); response.reject(reason); } };
  });
  const map = new WindTransport(mapCache, budget, { request }, 'background');
  const wind = new WindTransport(windCache, budget, { request });
  const one = new AbortController(), two = new AbortController();
  const a = map.fetchChunks(root, expires, [fine(1)], one.signal, decode, true);
  await started.promise;
  expect(request.mock.calls[0]![0].priority).toBe('background');
  const b = wind.fetchChunks(root, expires, [fine(1)], two.signal, decode);
  const settled = Promise.allSettled([a, b]);
  expect(request).toHaveBeenCalledTimes(1);
  expect(promote).toHaveBeenCalled();
  expect([windCache.allocatedBytes, mapCache.allocatedBytes]).toEqual([0, bytes]);
  one.abort();
  await expect(a).rejects.toMatchObject({ name: 'AbortError' });
  expect(request.mock.calls[0]![0].init!.signal!.aborted).toBe(false);
  two.abort();
  await cancelled.promise;
  const retry = new WindTransport(windCache, budget, { fetchImpl: fakeFetch(() => bytesResponse(new Uint8Array(bytes))) });
  expect(await retry.fetchChunks(root, expires, [fine(1)], new AbortController().signal, decode)).toHaveLength(1);
  expect(budget.snapshot()['wind-numeric']).toBe(2 * bytes);
  finish.resolve();
  expect((await settled).map(item => item.status)).toEqual(['rejected', 'rejected']);
  expect(budget.used).toBe(bytes);
  retry.releaseAll(); windCache.clear(); mapCache.clear();
  expect(budget.used).toBe(0);
});

it.each(['truncated', '503'])('retries the borrowed tile independently after a %s shared span', async failure => {
  const cache = new WindDataCache(), peer = new WindDataCache(), expires = later();
  cache.shareFineWith(peer);
  const broken = failure === '503' ? new Response(null, { status: 503 }) : bytesResponse(new Uint8Array(bytes));
  const fetchImpl = fetchInOrder([broken, bytesResponse(new Uint8Array(bytes).fill(7)), bytesResponse(new Uint8Array(bytes * 2))]);
  const options = { fetchImpl, coalesceSpans: true, retries: 0 }, signal = new AbortController().signal;
  const map = new WindTransport(cache, undefined, options), wind = new WindTransport(peer, undefined, options);
  const load = () => map.fetchChunks(root, expires, [fine(0), fine(1)], signal, decode, true);
  const results = await Promise.allSettled([load(), wind.fetchChunks(root, expires, [fine(0)], signal, decode)]);
  expect(results.map(item => item.status)).toEqual(['rejected', 'fulfilled']);
  expect(cache.allocatedBytes).toBe(0);
  expect(peer.peekReady(`${root}/fine/0`, bytes)?.bytes[0]).toBe(7);
  cache.clearFailures();
  expect(await load()).toHaveLength(2);
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([`${root}/fine/0-1`, `${root}/fine/0`, `${root}/fine/0-1`]);
  wind.releaseAll(); map.releaseAll();
});

it.each([404, 503])('stops native singles at the first 404 before a later %i', async status => {
  const cache = new WindDataCache();
  const fetchImpl = fakeFetch(url => new Response(null, { status: url.endsWith('/fine/2') ? status : 404 }));
  const wind = new WindTransport(cache, undefined, { fetchImpl, coalesceSpans: true, retries: 0 });
  const tiles = Array.from({ length: 8 }, (_, i) => fine(i + 1));
  await expect(wind.fetchChunks(root, later(), tiles, new AbortController().signal, decode)).rejects.toThrow('Numeric chunk missing');
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([`${root}/fine/1-8`, `${root}/fine/1`]);
  expect(cache.allocatedBytes).toBe(0);
});

it.each(['wind', 'map'])('falls back before a later map tile fails, %s first', async first => {
  const windCache = new WindDataCache(), mapCache = new WindDataCache();
  mapCache.shareFineWith(windCache);
  const last = deferred<Response>();
  const fetchImpl = fakeFetch(url => url.endsWith('/fine/3') ? last.promise : new Response(null, { status: 404 }));
  const options = { fetchImpl, coalesceSpans: true, retries: 0 }, signal = new AbortController().signal, expires = later();
  const wind = new WindTransport(windCache, undefined, options), map = new WindTransport(mapCache, undefined, options);
  const native = () => wind.fetchChunks(root, expires, [1, 2, 3].map(fine), signal, decode);
  const mosaic = () => map.fetchChunks(root, expires, [1, 3].map(fine), signal, decode, true);
  const a = first === 'wind' ? native() : mosaic(), b = first === 'wind' ? mosaic() : native();
  await expect(first === 'wind' ? a : b).rejects.toThrow('Numeric chunk missing');
  if (first === 'wind') expect(fetchImpl.mock.calls.some(([url]) => String(url).endsWith('/fine/2'))).toBe(false);
  last.resolve(new Response(null, { status: 503 }));
  await expect(first === 'wind' ? b : a).rejects.toThrow('Transient numeric response 503');
  expect(windCache.allocatedBytes + mapCache.allocatedBytes).toBe(0);
});

it('lets foreground wind resume a map fill parked at the background budget', async () => {
  const reserve = WIND_FRAME_LIMIT + 2 * bytes;
  const budget = createPreparationBudget(3 * reserve, { foregroundReserveBytes: reserve }), expires = later();
  const pressure = budget.reserve('busy', budget.backgroundLimit)!;
  const windCache = new WindDataCache(undefined, undefined, budget), mapCache = new WindDataCache(undefined, undefined, budget);
  mapCache.shareFineWith(windCache);
  const parked = vi.spyOn(budget, 'onRelease'), charged = vi.spyOn(budget, 'reserve');
  const fetchImpl = fakeFetch(() => bytesResponse(new Uint8Array(2 * bytes)));
  const options = { fetchImpl, coalesceSpans: true }, signal = new AbortController().signal;
  const wind = new WindTransport(windCache, budget, options), map = new WindTransport(mapCache, budget, options, 'background');
  const mosaic = map.fetchChunks(root, expires, [fine(1), fine(2)], signal, decode, true);
  await waitFor(() => expect(parked).toHaveBeenCalled());
  expect(fetchImpl).not.toHaveBeenCalled();
  const native = wind.fetchChunks(root, expires, [fine(2)], signal, decode);
  const [tiles, shared] = await Promise.all([mosaic, native]);
  expect(tiles[1]!.decoded).toBe(shared[0]!.decoded);
  expect(charged).toHaveBeenCalledWith('response', 2 * bytes, 'foreground');
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(budget.used).toBe(pressure.bytes + 2 * bytes);
  map.releaseAll(); wind.releaseAll(); mapCache.clear(); windCache.clear(); pressure.release();
  expect(budget.used).toBe(0);
});

it('keeps foreground fine reads independent of a lane queued behind a parked background fill', async () => {
  const budget = createPreparationBudget(1024 * 1024, { foregroundReserveBytes: 256 * 1024 }), expires = later();
  const pressure = budget.reserve('busy', budget.backgroundLimit)!;
  const windCache = new WindDataCache(undefined, undefined, budget), mapCache = new WindDataCache(undefined, undefined, budget);
  mapCache.shareFineWith(windCache);
  const parked = vi.spyOn(budget, 'onRelease'), fetchImpl = fakeFetch(() => bytesResponse(new Uint8Array(bytes)));
  const wind = new WindTransport(windCache, budget, { fetchImpl }), map = new WindTransport(mapCache, budget, { fetchImpl }, 'background');
  const signal = new AbortController().signal;
  const mosaic = map.fetchChunks(root, expires, [0, 45, 90, 135, 180].map(fine), signal, decode, true);
  await waitFor(() => expect(parked).toHaveBeenCalledTimes(4));
  const native = wind.fetchChunks(root, expires, [fine(180)], signal, decode);
  try {
    await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    expect((await native)[0]!.tile).toBe(180);
  } finally {
    pressure.release();
    await Promise.all([native, mosaic]);
    map.releaseAll(); wind.releaseAll(); mapCache.clear(); windCache.clear();
  }
  expect(budget.used).toBe(0);
});

it.each(['map', 'wind'])('releases a valid borrowed tile before the %s span’s last retry fails', async first => {
  const primary = new WindDataCache(), peer = new WindDataCache(), expires = later();
  primary.shareFineWith(peer);
  const last = deferred<Response>(), stalled = deferred();
  const fetchImpl = fakeFetch(url => {
    if (url.endsWith('/fine/2')) { stalled.resolve(); return last.promise; }
    if (url.endsWith('/fine/0-2') || first === 'map' && url.endsWith('/fine/0')) return new Response(null, { status: 404 });
    return bytesResponse(new Uint8Array(bytes).fill(42));
  });
  const options = { fetchImpl, coalesceSpans: true, retries: 0 }, signal = new AbortController().signal;
  const leader = new WindTransport(primary, undefined, options), borrower = new WindTransport(peer, undefined, options);
  const wide = leader.fetchChunks(root, expires, [0, 1, 2].map(fine), signal, decode, first === 'map');
  const small = borrower.fetchChunks(root, expires, [fine(1)], signal, decode, first === 'wind');
  await stalled.promise;
  expect((await small).map(item => item.tile)).toEqual([1]);
  expect(peer.peekReady(`${root}/fine/1`, bytes)?.bytes[0]).toBe(42);
  last.resolve(new Response(null, { status: 503 }));
  await expect(wide).rejects.toThrow('Transient numeric response 503');
  expect(primary.allocatedBytes).toBe(0);
  borrower.releaseAll();
});

it.each([false, true])('only retries a split fine span for surviving readers of its cache (local reader %s)', async local => {
  const primary = new WindDataCache(), peer = new WindDataCache(), expires = later();
  primary.shareFineWith(peer);
  const cancel = new AbortController(), signal = new AbortController().signal, span = deferred<Response>();
  const fetchImpl = fakeFetch(url => url.endsWith('/fine/0-1') ? span.promise : bytesResponse(new Uint8Array(bytes)));
  const options = { fetchImpl, coalesceSpans: true };
  const map = new WindTransport(primary, undefined, options), view = new WindTransport(primary, undefined, options);
  const wind = new WindTransport(peer, undefined, options);
  const wide = map.fetchChunks(root, expires, [fine(0), fine(1)], cancel.signal, decode, true);
  const shared = wind.fetchChunks(root, expires, [fine(1)], signal, decode);
  const other = local && view.fetchChunks(root, expires, [fine(0)], signal, decode, true);
  cancel.abort();
  await expect(wide).rejects.toMatchObject({ name: 'AbortError' });
  span.resolve(new Response(null, { status: 404 }));
  expect(await shared).toHaveLength(1);
  if (other) expect(await other).toHaveLength(1);
  expect(fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/fine/0'))).toHaveLength(local ? 1 : 0);
  wind.releaseAll(); view.releaseAll();
});

it('cancels a detached retry without stopping the reader of the original span', async () => {
  const primary = new WindDataCache(), peer = new WindDataCache(), expires = later(), cancel = new AbortController();
  primary.shareFineWith(peer);
  const gate = deferred<Response>(), started = deferred();
  const map = new WindTransport(primary, undefined, { coalesceSpans: true, fetchImpl: fakeFetch(url => {
    if (url.endsWith('/fine/0-1')) return new Response(null, { status: 404 });
    return url.endsWith('/fine/0') ? gate.promise : bytesResponse(new Uint8Array(bytes));
  }) });
  const wind = new WindTransport(peer, undefined, { fetchImpl: fakeFetch((_url, init) => { started.resolve(); return untilAbort(init); }) });
  const wide = map.fetchChunks(root, expires, [fine(0), fine(1)], new AbortController().signal, decode, true);
  const retry = wind.fetchChunks(root, expires, [fine(1)], cancel.signal, decode);
  await started.promise;
  cancel.abort();
  await expect(retry).rejects.toMatchObject({ name: 'AbortError' });
  expect(peer.allocatedBytes).toBe(0);
  gate.resolve(bytesResponse(new Uint8Array(bytes)));
  expect(await wide).toHaveLength(2);
  map.releaseAll();
});

it.each([200, 400, 404])('packs only missing rows in tile order, then reuses individual tiles (%i)', async status => {
  const seen: string[] = [];
  const fetchImpl = fakeFetch(url => {
    seen.push(url.slice(root.length));
    if (url.includes('/pack?')) {
      if (status !== 200) return new Response(null, { status });
      const data = new Uint8Array(bytes * 3);
      [0, 1, 9].forEach((tile, i) => { data[i * bytes] = tile; });
      return bytesResponse(data);
    }
    const [start, end = start] = url.split('/').at(-1)!.split('-').map(Number);
    const data = new Uint8Array(bytes * (end! - start! + 1));
    for (let tile = start!; tile <= end!; tile++) data[(tile - start!) * bytes] = tile;
    return bytesResponse(data);
  });
  const cache = new WindDataCache(), options = { fetchImpl, coalesceSpans: true, packRows: true };
  const load = async (tiles: number[]) => {
    const reader = new WindTransport(cache, undefined, options);
    const answer = await reader.fetchChunks(root, later(), tiles.map(fine), new AbortController().signal, decode, true, 'rows');
    expect(answer.map(item => (item.decoded as DataView).getUint8(0))).toEqual(tiles);
    reader.releaseAll();
  };
  await load([8]);
  await load([9, 8, 1, 0]);
  await load([0, 1, 8, 9]);
  expect(seen).toEqual(['/fine/8', '/pack?spans=fine:0-1,fine:9', ...(status === 200 ? [] : ['/fine/0-1', '/fine/9'])]);
});

it.each([200, 400, 404])('shares one frame across layers, retains per-tile decoding and retries unsupported packs (%i)', async status => {
  const cache = new WindDataCache(), expires = later(), signal = new AbortController().signal;
  const field = { kind: 'field-thermal-velocity', tile: 2, bytes: 2 * bytes };
  const fetchImpl = fakeFetch(url => {
    const packed = url.includes('/pack?');
    if (packed && status !== 200) return new Response(null, { status });
    const data = new Uint8Array(packed ? 3 * bytes : url.includes('/fine/') ? bytes : field.bytes);
    data[0] = url.includes('/fine/') ? 3 : 7;
    if (packed) data[field.bytes] = 3;
    return bytesResponse(data);
  });
  const options = { fetchImpl, coalesceSpans: true, packRows: new FramePacks() };
  const load = async () => {
    const a = new WindTransport(cache, undefined, options), b = new WindTransport(cache, undefined, options);
    const [left, right] = await Promise.all([
      a.fetchChunks(root, expires, [fine(1)], signal, decode, true, 'rows'),
      b.fetchChunks(root, expires, [field], signal, (kind, buf) => {
        expect(kind).toBe(field.kind);
        expect(buf.length).toBe(field.bytes);
        buf[0] = buf[0]! * 2;
        return decode(kind, buf);
      }, true, 'rows')
    ]);
    expect([left, right].map(([tile]) => (tile!.decoded as DataView).getUint8(0))).toEqual([3, 14]);
    a.releaseAll(); b.releaseAll();
  };
  await load();
  await load();
  expect(fetchImpl.mock.calls.map(([url]) => String(url).slice(root.length))).toEqual([
    '/pack?spans=field-thermal-velocity:2,fine:1', ...(status === 200 ? [] : ['/fine/1', '/field-thermal-velocity/2'])
  ]);
  expect(cache.evictUnreferenced()).toBe(3 * bytes);
});

it('uses one URL for the same rows in any layer order and streams each tile to its reader', async () => {
  const cache = new WindDataCache(), signal = new AbortController().signal;
  const field = { kind: 'field-thermal-velocity', tile: 2, bytes: 2 * bytes };
  const lift = { kind: 'lift-2', tile: 2, bytes };
  const fetchImpl = fakeFetch(() => {
    const data = new Uint8Array(6 * bytes);
    [42, 0, 2, 3, 12, 7].forEach((value, i) => { data[i * bytes] = value; });
    return bytesResponse(data);
  });
  const options = { fetchImpl, coalesceSpans: true, packRows: new FramePacks() };
  const load = async (tasks: ReturnType<typeof fine>[], values: number[]) => {
    const reader = new WindTransport(cache, undefined, options);
    const result = await reader.fetchChunks(root, later(), tasks, signal, decode, true, 'rows');
    expect(result.map(item => (item.decoded as DataView).getUint8(0))).toEqual(values);
    reader.releaseAll();
  };
  await Promise.all([load([lift], [7]), load([fine(12)], [12]), load([fine(3), fine(2)], [3, 2]), load([field], [42]), load([lift], [7])]);
  cache.clear();
  await Promise.all([load([field], [42]), load([fine(2), fine(3)], [2, 3]), load([lift], [7]), load([fine(12)], [12])]);
  const pack = root + '/pack?spans=field-thermal-velocity:2,fine:2-3,fine:12,lift-2:2';
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([pack, pack]);
});

it.each(['decode', 'publication-invalid', 'publication-incomplete'])('isolates a corrupt thermal layer from a shared cloud tile (%s)', async fault => {
  const cache = new WindDataCache(), expires = later(), signal = new AbortController().signal;
  const thermal = { kind: 'field-thermal-velocity', tile: 2, bytes }, cloud = { kind: 'field-cloud-cover-total', tile: 7, bytes };
  const fetchImpl = fakeFetch(url => {
    const packed = url.includes('/pack?');
    if (packed && fault !== 'decode') return new Response(JSON.stringify({ title: fault }), {
      status: 503, headers: { 'content-type': 'application/problem+json; charset=utf-8' }
    });
    const data = new Uint8Array(packed ? 2 * bytes : bytes);
    data[0] = packed ? 2 : url.includes(cloud.kind) ? 9 : 0;
    return bytesResponse(data);
  });
  const options = { fetchImpl, coalesceSpans: true, packRows: new FramePacks() };
  const readers = [thermal, cloud, thermal].map(() => new WindTransport(cache, undefined, options));
  const buffers: ArrayBufferLike[] = [];
  const load = async (reader: WindTransport, task: typeof thermal) => {
    const result = await reader.fetchChunks(root, expires, [task], signal, (kind, buf) => {
      if (kind === cloud.kind) buffers.push(buf.buffer);
      if (!buf[0]) throw new Error('Invalid thermal cell');
      buf[0] *= 2;
      return decode(kind, buf);
    }, true, 'rows');
    return (result[0]!.decoded as DataView).getUint8(0);
  };
  expect(await Promise.allSettled([load(readers[0]!, cloud), load(readers[1]!, thermal), load(readers[2]!, cloud)])).toEqual([
    { status: 'fulfilled', value: 18 }, { status: 'rejected', reason: new Error('Invalid thermal cell') }, { status: 'fulfilled', value: 18 }
  ]);
  expect(new Set(buffers).size).toBe(fault === 'decode' ? 2 : 1);
  expect(await load(readers[0]!, cloud)).toBe(18);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  readers.forEach(reader => reader.releaseAll());
  expect(cache.evictUnreferenced()).toBe(bytes);
});

it.each(['publication-unavailable', 'publication-invalid'])('keeps shared backoff on %s with Retry-After', async title => {
  const cache = new WindDataCache(), signal = new AbortController().signal;
  const fetchImpl = fakeFetch(() => new Response(JSON.stringify({ title }), {
    status: 503, headers: { 'content-type': 'application/problem+json', 'retry-after': '1' }
  }));
  const options = { fetchImpl, coalesceSpans: true, packRows: new FramePacks(), retries: 0 };
  const replies = await Promise.allSettled(['fine', 'field-thermal-velocity'].map(kind =>
    new WindTransport(cache, undefined, options).fetchChunks(root, later(), [{ ...fine(0), kind }], signal, decode, true, 'rows')));
  expect(replies.map(reply => reply.status)).toEqual(['rejected', 'rejected']);
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(cache.allocatedBytes).toBe(0);
});

it('keeps an overlapped pack alive and promotable when the caller that started it leaves', async () => {
  const cache = new WindDataCache(), expires = later(), gate = deferred<Response>(), started = deferred();
  const promote = vi.fn(), cancel = vi.fn();
  const request = vi.fn((spec: ForecastRequestSpec) => {
    expect(spec).toMatchObject({ priority: 'background', exactResponseBytes: 3 * bytes });
    started.resolve();
    return { promote, cancel, response: gate.promise, settled: gate.promise.then(() => {}) };
  });
  const options = { request, packRows: new FramePacks() }, left = new AbortController(), right = new AbortController();
  const a = new WindTransport(cache, undefined, options, 'background'), b = new WindTransport(cache, undefined, options, 'background');
  const first = a.fetchChunks(root, expires, [fine(0), fine(1)], left.signal, decode, true, 'rows');
  const second = b.fetchChunks(root, expires, [fine(1), fine(3)], right.signal, decode, true, 'rows');
  await started.promise;
  left.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  b.setPriority('foreground');
  expect(promote).toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
  gate.resolve(bytesResponse(new Uint8Array(3 * bytes)));
  expect((await second).map(t => t.tile)).toEqual([1, 3]);
  expect(request).toHaveBeenCalledOnce();
  b.releaseAll();
  expect(cache.evictUnreferenced()).toBe(3 * bytes);
});

it('sends the winds of many heights apart from the smaller tiles of the first colours', async () => {
  const cache = new WindDataCache(), signal = new AbortController().signal, options = { packRows: new FramePacks(), coalesceSpans: true };
  const fetchImpl = fakeFetch(url => bytesResponse(new Uint8Array(url.includes('/pack?') ? 2 * bytes : bytes)));
  const load = (tasks: ReturnType<typeof fine>[], pack: 'rows' | 'stack') =>
    new WindTransport(cache, undefined, { ...options, fetchImpl }).fetchChunks(root, later(), tasks, signal, decode, true, pack);
  await Promise.all([
    load([fine(0)], 'rows'),
    load([{ ...fine(0), kind: 'wind' }], 'rows'),
    load([{ ...fine(0), kind: 'overview-2' }, { ...fine(9), kind: 'overview-2' }], 'stack'),
    load([{ ...fine(0), kind: 'field-thermal-velocity' }], 'rows')
  ]);
  expect(fetchImpl.mock.calls.map(([url]) => String(url).slice(root.length)).sort()).toEqual([
    '/pack?spans=field-thermal-velocity:0,fine:0', '/pack?spans=overview-2:0,overview-2:9', '/wind/0'
  ]);
});

it('keeps different frames and priorities apart and caps each mixed response', async () => {
  const cache = new WindDataCache(), expires = later(), signal = new AbortController().signal;
  const requests: ForecastRequestSpec[] = [];
  const request = (spec: ForecastRequestSpec) => {
    requests.push(spec);
    return { promote() {}, cancel() {}, response: Promise.resolve(bytesResponse(new Uint8Array(spec.maxResponseBytes))), settled: Promise.resolve() };
  };
  const options = { request, packRows: new FramePacks() };
  const load = async (frame: string, tile: number, size = bytes, priority: 'foreground' | 'background' = 'foreground') => {
    const reader = new WindTransport(cache, undefined, options, priority);
    await reader.fetchChunks(frame, expires, [{ ...fine(tile), bytes: size }], signal, decode, true, 'rows');
    reader.releaseAll();
  };
  const next = root.replace('f001', 'f002');
  await Promise.all([load(root, 0, WIND_PACK_MAX_BYTES - bytes), load(root, 1), load(root, 2), load(root, 3, bytes, 'background'), load(next, 1)]);
  expect(requests.map(s => s.url)).toEqual([root + '/pack?spans=fine:0,fine:1', root + '/fine/2', root + '/fine/3', next + '/fine/1']);
  expect(requests[0]!.exactResponseBytes).toBe(WIND_PACK_MAX_BYTES);
});

it('charges projected lift rows at their verified fine size, with only the wire size reserved', async () => {
  const cache = new WindDataCache(), sizes: number[] = [];
  const request = (spec: ForecastRequestSpec) => {
    sizes.push(spec.maxResponseBytes);
    return { promote() {}, cancel() {}, response: Promise.resolve(bytesResponse(new Uint8Array(spec.maxResponseBytes))), settled: Promise.resolve() };
  };
  const reader = new WindTransport(cache, undefined, { request, packRows: new FramePacks() }, 'foreground');
  const tasks = Array.from({ length: 13 }, (_, i) => ({ kind: FINE_TOP, tile: i * 2, bytes: FINE_TOP_BYTES }));
  await reader.fetchChunks(root, later(), tasks, new AbortController().signal, decode, true, 'rows');
  expect(sizes).toEqual([12 * FINE_TOP_BYTES, FINE_TOP_BYTES]);
  reader.releaseAll();
});

// NZ Alps at zoom 8.14: three four-tile rows on each of ten heights, 600 KiB before compression.
const nzStack = Array.from({ length: 120 }, (_, i) => ({
  kind: 'overview-2', bytes: WIND_OVERVIEW_CHUNK_BYTES,
  tile: 20 * (1 + Math.floor(i / 12)) + 5 * Math.floor(i % 12 / 4) + i % 4
}));

it.each(['cold', 'partial', 'unsupported'])('packs a large height stack without changing a tile (%s)', async state => {
  const served: number[] = [], cache = new WindDataCache(), expires = later();
  let packs = 0;
  const fetchImpl = fakeFetch(url => {
    const spans = new URL(url).searchParams.get('spans')?.split(',');
    if (spans && ++packs === 2 && state === 'unsupported') return new Response(null, { status: 404 });
    const rows = spans ?? [url];
    expect(rows.length).toBeLessThanOrEqual(WIND_PACK_MAX_SPANS);
    const tiles = rows.flatMap(row => {
      const [, first, last = first] = /overview-2[:/](\d+)(?:-(\d+))?$/.exec(row)!;
      return Array.from({ length: Number(last) - Number(first) + 1 }, (_, i) => Number(first) + i);
    });
    const data = new Uint8Array(tiles.length * WIND_OVERVIEW_CHUNK_BYTES);
    expect(data.byteLength).toBeLessThanOrEqual(WIND_PACK_MAX_BYTES);
    tiles.forEach((tile, i) => { data[i * WIND_OVERVIEW_CHUNK_BYTES] = tile; });
    served.push(...tiles);
    return bytesResponse(data);
  });
  const tasks = [...nzStack].reverse();
  if (state === 'partial') for (const { tile, kind, bytes } of tasks.slice(0, 12)) {
    expect(cache.seedReady(`${root}/${kind}/${tile}`, new Uint8Array(bytes).fill(tile), expires)).toBe(true);
  }
  for (const order of [tasks, nzStack]) {
    const reader = new WindTransport(cache, undefined, { fetchImpl, coalesceSpans: true });
    const loaded = await reader.fetchChunks(root, expires, order, new AbortController().signal, decode, true, 'stack');
    expect(loaded.map(item => (item.decoded as DataView).getUint8(0))).toEqual(order.map(item => item.tile));
    reader.releaseAll();
  }
  expect(packs).toBe(2);
  expect(served.sort((a, b) => a - b)).toEqual(nzStack.slice(0, state === 'partial' ? 108 : 120).map(item => item.tile));
  if (state !== 'unsupported') expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(cache.evictUnreferenced()).toBe(120 * WIND_OVERVIEW_CHUNK_BYTES);
});

it('keeps smaller stack reads when only the tiles and three spans fit the budget', async () => {
  const size = WIND_OVERVIEW_CHUNK_BYTES, budget = createPreparationBudget((120 + 12) * size + WIND_FRAME_LIMIT);
  const cache = new WindDataCache(undefined, undefined, budget);
  const fetchImpl = fakeFetch(url => {
    const [, start, end = start] = /overview-2\/(\d+)(?:-(\d+))?$/.exec(url)!;
    return bytesResponse(new Uint8Array((Number(end) - Number(start) + 1) * size));
  });
  const reader = new WindTransport(cache, budget, { fetchImpl, coalesceSpans: true });
  expect(await reader.fetchChunks(root, later(), nzStack, new AbortController().signal, decode, true, 'stack')).toHaveLength(120);
  reader.releaseAll();
  cache.clear();
  expect(budget.used).toBe(0);
});

it.each(['stored', 'default', 'large', 'many'])('keeps independent spans for %s map reads', async kind => {
  const count = kind === 'many' ? 33 : 3, size = kind === 'large' ? 192 * 1024 : bytes;
  const fetchImpl = fakeFetch(() => bytesResponse(new Uint8Array(size)));
  const reader = new WindTransport(new WindDataCache(), undefined, { fetchImpl, coalesceSpans: true, packRows: kind !== 'default' });
  const tiles = Array.from({ length: count }, (_, i) => ({ ...fine(i * 4), bytes: size }));
  await reader.fetchChunks(root, later(), tiles, new AbortController().signal, decode, true, kind !== 'stored' && 'rows');
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(tiles.map(({ tile }) => root + '/fine/' + tile));
  reader.releaseAll();
});

it('lets wind retry with fresh fine tiles while a failed allocation is settling', async () => {
  const budget = createPreparationBudget(1024 * 1024), cache = new WindDataCache(WIND_FRAME_LIMIT + 3 * bytes, undefined, budget);
  const fetchImpl = fakeFetch(() => bytesResponse(new Uint8Array(bytes)));
  const options = { fetchImpl, coalesceSpans: true, packRows: true };
  const map = new WindTransport(cache, budget, options), wind = new WindTransport(cache, budget, options);
  const signal = new AbortController().signal, tiles = [fine(1), fine(9)], expires = later();
  const rolledBack = deferred();
  const stop = budget.onRelease(rolledBack.resolve);
  const first = map.fetchChunks(root, expires, tiles, signal, decode, true, 'rows');
  // A concurrent load leaves room for only the first tile after the pack was admitted.
  const hidden = cache.take('hidden', cache.capacityBytes - bytes, expires);
  await rolledBack.promise;
  stop();
  cache.release(hidden);
  const retry = wind.fetchChunks(root, expires, [...tiles, { kind: 'wind', tile: 7, bytes }], signal, decode);
  await expect(first).rejects.toMatchObject({ code: 'capacity', resource: 'numeric' });
  await expect(retry).resolves.toHaveLength(3);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  wind.releaseAll();
  expect(cache.evictUnreferenced()).toBe(3 * bytes);
  expect(budget.used).toBe(0);
});

it('cancels an abandoned row pack without retaining unfinished tiles', async () => {
  const started = deferred(), cancel = new AbortController(), cache = new WindDataCache();
  const fetchImpl = fakeFetch((_url, init) => { started.resolve(); return untilAbort(init); });
  const reader = new WindTransport(cache, undefined, { fetchImpl, coalesceSpans: true, packRows: true });
  const result = reader.fetchChunks(root, later(), [fine(1), fine(9)], cancel.signal, decode, true, 'rows');
  await started.promise;
  cancel.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(cache.allocatedBytes).toBe(0);
});

it('retries a borrowed tile without replaying the other packed rows', async () => {
  const cache = new WindDataCache(), peer = new WindDataCache(), expires = later();
  cache.shareFineWith(peer);
  const fetchImpl = fakeFetch(url => {
    if (url.endsWith('/fine/0-1')) return new Response(null, { status: 503 });
    return bytesResponse(new Uint8Array(bytes * (url.includes('/pack?') ? 2 : 1)));
  });
  const options = { fetchImpl, coalesceSpans: true, packRows: true, retries: 0 }, signal = new AbortController().signal;
  const map = new WindTransport(cache, undefined, options), wind = new WindTransport(peer, undefined, options);
  const results = await Promise.allSettled([
    wind.fetchChunks(root, expires, [fine(0), fine(1)], signal, decode),
    map.fetchChunks(root, expires, [fine(1), fine(4), fine(9)], signal, decode, true, 'rows')
  ]);
  expect(results.map(item => item.status)).toEqual(['rejected', 'fulfilled']);
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([root + '/fine/0-1', root + '/pack?spans=fine:4,fine:9', root + '/fine/1']);
  wind.releaseAll(); map.releaseAll();
});

it('retries a rejected pack as concurrent rows and splits only the row missing a tile', async () => {
  const release = deferred(), requests: string[] = [];
  const fetchImpl = fakeFetch(async url => {
    const path = url.slice(root.length);
    requests.push(path);
    if (path.startsWith('/pack?')) return new Response(null, { status: 404 });
    if (path.includes('-')) await release.promise;
    if (path === '/fine/8-10' || path === '/fine/9') return new Response(null, { status: 404 });
    return bytesResponse(new Uint8Array(bytes * (path.includes('-') ? 3 : 1)));
  });
  const reader = new WindTransport(new WindDataCache(), undefined, { fetchImpl, coalesceSpans: true, packRows: true });
  const result = reader.fetchChunks(root, later(), [0, 1, 2, 8, 9, 10, 16, 17, 18].map(fine), new AbortController().signal, decode, true, 'rows');
  await waitFor(() => expect(requests).toHaveLength(4));
  expect(requests).toEqual(['/pack?spans=fine:0-2,fine:8-10,fine:16-18', '/fine/0-2', '/fine/8-10', '/fine/16-18']);
  release.resolve();
  expect((await result).map(item => item.tile)).toEqual([0, 1, 2, 8, 10, 16, 17, 18]);
  expect(requests.slice(4)).toEqual(['/fine/8', '/fine/9', '/fine/10']);
  reader.releaseAll();
});
