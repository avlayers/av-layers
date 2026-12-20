import { WIND_FRAME_LIMIT } from '@av/contracts/wind-data';
import { expect, it, vi } from 'vitest';
import { bytesResponse, deferred, fakeFetch, fetchInOrder, untilAbort } from '~tests/client-fetch.ts';
import { WindTransport } from './client-wind-transport.ts';
import type { ForecastRequestSpec } from './client-request-scheduler.ts';
import { createPreparationBudget, type PreparationBudget } from './client-preparation-budget.ts';
import { WIND_WINDOW_ENTRIES, WindDataCache, type CachedBytes } from './client-wind-cache.ts';

const url = 'https://api.test/v1/models/m/runs/b/data/f001/field-star-rating/7', bytes = 4096, later = () => Date.now() + 60_000;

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

/** The per-call scan `horizonScan` replaced, kept as the oracle for identical admission. */
function scanPerCall(cache: WindDataCache, root: string, resources: readonly { kind: string; tile: number; bytes: number }[], horizon: number, responseBytes = 0) {
  const { entries, budgetBytes, bytes: allocated, budget } = cache as unknown as { entries: Set<CachedBytes>; budgetBytes: number; bytes: number; budget?: PreparationBudget };
  const split = root.lastIndexOf('/'), prefix = root.slice(0, split + 1), frame = root.slice(split + 1);
  const expected = new Map<string, number>([['', WIND_FRAME_LIMIT]]);
  for (const resource of resources) expected.set(`/${resource.kind}/${resource.tile}`, resource.bytes);
  const frames = new Map<string, Map<string, CachedBytes>>(), now = Date.now();
  let idle = 0;
  for (const entry of entries) {
    if (!entry.references && !entry.pending) idle += entry.bytes.length;
    if (!entry.url.startsWith(prefix) || entry.expiresAt <= now || entry.pending?.controller.signal.aborted) continue;
    const suffix = entry.url.slice(prefix.length), slash = suffix.indexOf('/');
    const id = slash < 0 ? suffix : suffix.slice(0, slash), path = slash < 0 ? '' : suffix.slice(slash);
    if (expected.get(path) !== entry.capacity) continue;
    let group = frames.get(id);
    if (!group) frames.set(id, group = new Map());
    if (!group.has(entry.url)) group.set(entry.url, entry);
  }
  const groups = [...frames.entries()].sort(([a], [b]) => Number(b === frame) - Number(a === frame));
  let backed = 0, reclaimable = idle;
  for (const [, group] of groups.slice(0, horizon)) for (const entry of group.values()) {
    backed += entry.bytes.length;
    if (!entry.references && !entry.pending) reclaimable -= entry.bytes.length;
  }
  const required = horizon * [...expected.values()].reduce((sum, value) => sum + value, 0) - backed;
  const numericAvailable = budgetBytes - allocated + reclaimable;
  const sharedAvailable = budget ? budget.limit - budget.used + reclaimable : Infinity;
  const resource = required > numericAvailable ? 'numeric' : required + responseBytes > sharedAvailable ? 'preparation' : null;
  return { remaining: required, fits: resource === null, resource };
}

it.each([64, 1024, WIND_WINDOW_ENTRIES])('admits exactly as a per-call scan over %i populated entries', size => {
  let seed = size;
  const random = (n: number) => { seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x6d2b79f5 | 0; return (seed >>> 0) % n; };
  const budget = createPreparationBudget(32 * 1024 * 1024);
  const cache = new WindDataCache(16 * 1024 * 1024, WIND_WINDOW_ENTRIES, budget);
  const runs = ['https://api.test/v1/models/m/runs/b/data/', 'https://api.test/v1/models/m/runs/c/data/'];
  // Two live entries for one URL and capacity: the first in cache order backs the plan.
  const twin = `${runs[0]}f007/wind/99`, stale = cache.take(twin, 1024, Date.now() - 1, true, true);
  cache.take(twin, 1024, later()); stale.expiresAt = later();
  for (let i = 0; i < size * 2; i++) {
    const frame = `${runs[random(4) ? 0 : 1]}f${String(random(48)).padStart(3, '0')}`;
    const kind = random(6), url = kind ? `${frame}/${kind % 2 ? 'wind' : 'fine'}/${random(64)}` : frame;
    const capacity = random(8) ? (kind ? (kind % 2 ? 1024 : 2048) : WIND_FRAME_LIMIT) : 512;
    try {
      const state = random(6);
      if (state < 2) cache.seedReady(url, new Uint8Array(capacity), later());
      else if (state === 2) cache.take(url, capacity, later());
      else if (state === 3) cache.take(url, capacity, Date.now() - 1, true, true);
      else {
        const pending = cache.start([cache.take(url, capacity, later(), true, true)], () => new Promise(() => {}));
        if (state === 5) pending.controller.abort();
      }
    } catch { /* A full cache refuses the entry. */ }
  }
  budget.reserve('raster', random(budget.limit - budget.used));
  const roots = [`${runs[0]}f007`, `${runs[0]}f999`, `${runs[1]}f003`];
  const scans = roots.map(root => cache.horizonScan(root));
  for (let plan = 0; plan < 200; plan++) {
    const tiles = Array.from({ length: 1 + random(24) }, () => random(64));
    const resources = [...tiles.map((tile, index) => index % 2 ? { kind: 'wind', tile, bytes: 1024 } : { kind: 'fine', tile, bytes: 2048 }), { kind: 'wind', tile: 99, bytes: 1024 }];
    const horizon = [1, 2, 10, 48, 400][random(5)]!, response = random(3) ? 0 : random(8 * 1024 * 1024), index = random(roots.length);
    expect(scans[index]!(resources, horizon, response)).toEqual(scanPerCall(cache, roots[index]!, resources, horizon, response));
  }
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
  await vi.waitFor(() => expect(parked).toHaveBeenCalled());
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
  await vi.waitFor(() => expect(parked).toHaveBeenCalledTimes(4));
  const native = wind.fetchChunks(root, expires, [fine(180)], signal, decode);
  try {
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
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
