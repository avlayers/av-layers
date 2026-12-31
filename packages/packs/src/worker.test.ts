import { waitFor } from '~tests/wait-for.js';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NO_SETTINGS } from '~tests/pack-download-fixture';
import { ApiClient } from '@av/client';
import { deferred } from '~tests/client-fetch';
import { fixturePointSample, fixtureProfileBuild, fixtureProfileResponse } from '~tests/client-point-fixture';
import { fixtureBuild, fixtureLatest } from '~tests/forecast-fixture';
import { ASSET_CACHE, buildCache, heldBuilds, markPoint, openPackStore, packCoverage, packWhole, readTiles, servedBuilds, storedTiles, sweepPackStore, writePoint, writeTiles, type Pack, type PackBuild, type PackStore } from './store';
import { createPacks } from './session';
import { SITE_TILES } from '@av/client/site-version';
import { TILE_FORMAT } from '@av/contracts/airspace';
import { DEM_TILES } from './sources';
import { createHeldResponder } from './worker';
import { fromPack } from './parent';
import { DEVICE_HEADER, MISS_HEADER, PACK_CHANNEL } from './reply';

const API = 'https://api.test', RUN = `${API}/v1/models/gfs/runs/build-a`;
const EXPIRES = Date.now() + 3_600_000;
const build = (patch: Partial<PackBuild> = {}): PackBuild => ({ model: 'gfs', buildId: 'build-a', cycle: '2026-12-03T12:00:00.000Z', throughMs: EXPIRES, held: true, ...patch });
const pack = (builds: PackBuild[], id = 'pack'): Pack => ({ id, name: id, bounds: [0, 0, 1, 1], detail: [], airspaceTag: '', siteVersion: SITE_TILES.version, createdAt: 0, builds });
/** Chunk `tile` of 64 bytes, each byte the tile number. */
const chunk = (tile: number) => new Uint8Array(64).fill(tile);

/** `caches` over a map of cache name to URL to body. */
function cacheStorage(contents: Record<string, Record<string, string>> = {}, headers: Record<string, string> = {}) {
  return {
    open: async (name: string) => ({ keys: async () => Object.keys(contents[name] ?? {}).map(url => ({ url })), match: async (url: string) => contents[name]?.[url] === undefined ? undefined : new Response(contents[name]![url], { headers: { 'content-type': 'application/json', ...(url === headers.url ? headers : {}) } }) }) as unknown as Cache,
    keys: async () => Object.keys(contents),
    delete: async (name: string) => delete contents[name]
  };
}

let db: PackStore;
beforeEach(async () => {
  db = await openPackStore();
  await db.put('packs', pack([build()]));
  await writeTiles(db, 'build-a', 'f000', 'lift-2', 4, new Uint8Array([...chunk(4), ...chunk(5), ...chunk(6)]), 64);
});
afterEach(async () => { vi.useRealTimers(); db.close(); await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; }); });

const responder = (fetchImpl: typeof fetch, caches = cacheStorage(), now?: () => number) => createHeldResponder({ store: async () => db, caches, fetch: fetchImpl, ...(now ? { now } : {}) });
const get = (held: ReturnType<typeof responder>, url: string) => held.respond(new Request(url), new URL(url));
const offline: typeof fetch = async () => { throw new TypeError('Failed to fetch'); };

it('serves a verified forecast offline while the cold basemap listing is still pending', async () => {
  const map = new Request('https://tiles.test/map'), keys = deferred<Request[]>(), registry = deferred<PackStore>();
  const cache = await cacheStorage({ [ASSET_CACHE]: { [map.url]: 'basemap' } }).open(ASSET_CACHE);
  cache.keys = vi.fn(() => keys.promise);
  const network = vi.fn(offline), store = vi.fn(async () => db).mockReturnValueOnce(registry.promise);
  const worker = createHeldResponder({ store, caches: { open: async () => cache }, fetch: network });
  const tile = get(worker, `${RUN}/data/f000/lift-2/5`), mapped = vi.fn((response: Response) => response.text());
  const asset = worker.asset(map).then(mapped);
  await waitFor(() => expect(cache.keys).toHaveBeenCalledOnce());
  expect(store).toHaveBeenCalledOnce();
  expect(network).not.toHaveBeenCalled();

  registry.resolve(db);
  const response = await tile;
  expect(response.status).toBe(200);
  expect(response.headers.get(DEVICE_HEADER)).toBe('1');
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(chunk(5));
  expect(mapped).not.toHaveBeenCalled();

  keys.resolve([map]);
  expect(await asset).toBe('basemap');
  expect(network).not.toHaveBeenCalled();
});

it('drops an expired tile even when its read started while the run was live', async () => {
  let at = EXPIRES;
  const store = vi.fn(async () => db), read = deferred<PackStore>();
  const worker = createHeldResponder({ store, caches: cacheStorage(), fetch: offline, now: () => at });
  await worker.refresh();
  store.mockReturnValueOnce(read.promise);
  const tile = get(worker, `${RUN}/data/f000/lift-2/5`);
  at += 3_600_000;
  read.resolve(db);
  expect((await tile).status).toBe(404);
});

it('checks a withdrawal that began during a cached layout read before serving it', async () => {
  const cache = await cacheStorage().open(buildCache('build-a')), read = deferred<Response>(), registry = deferred<PackStore>();
  cache.match = vi.fn(() => read.promise);
  const store = vi.fn(async () => db);
  const worker = createHeldResponder({ store, caches: { open: async () => cache }, fetch: async () => new Response('online') });
  await worker.refresh();
  const layout = get(worker, `${RUN}/data-layout`);
  await waitFor(() => expect(cache.match).toHaveBeenCalledOnce());
  await db.put('meta', JSON.stringify([['build-a', EXPIRES]]), 'withdrawn');
  store.mockReturnValueOnce(registry.promise);
  const refresh = worker.refresh();
  read.resolve(new Response('withdrawn'));
  registry.resolve(db);
  expect(await (await layout).text()).toBe('online');
  await refresh;
});

it('checks legacy pack expiry again after the network upgrade fails', async () => {
  const route = `${RUN}/route-pack?block=90,45&day=1`;
  const cache = cacheStorage({ [buildCache('build-a')]: { [route]: 'stored' } });
  let at = EXPIRES;
  const fetch = vi.fn(async () => { at += 3_600_000; return new Response(null, { status: 503 }); });
  const worker = responder(fetch, cache, () => at);
  expect((await get(worker, `${route}&version=2`)).status).toBe(404);
  expect(fetch).toHaveBeenCalledOnce();
});

it('honours cancellation while a legacy route fallback waits for the registry', async () => {
  const route = `${RUN}/route-pack?block=90,45&day=1`, url = `${route}&version=2`;
  const caches = cacheStorage({ [buildCache('build-a')]: { [route]: 'stored' } });
  const registry = deferred<PackStore>(), store = vi.fn(async () => db), abort = new AbortController();
  const fetch = vi.fn(async () => {
    store.mockReturnValueOnce(registry.promise);
    void worker.refresh();
    return new Response(null, { status: 503 });
  });
  const worker = createHeldResponder({ store, caches, fetch });
  const reply = worker.respond(new Request(url, { signal: abort.signal }), new URL(url));
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  abort.abort();
  registry.resolve(db);
  await expect(reply).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).toHaveBeenCalledOnce();
});

it('still waits for committed withdrawals when the basemap listing fails', async () => {
  const registry = deferred<PackStore>(), cache = await cacheStorage().open(ASSET_CACHE);
  const network = vi.fn(async () => new Response('online')), store = vi.fn(async () => db);
  const worker = createHeldResponder({ store, caches: { open: async () => cache }, fetch: network });
  await worker.refresh();
  await db.put('meta', JSON.stringify([['build-a', EXPIRES]]), 'withdrawn');
  store.mockReturnValueOnce(registry.promise);
  cache.keys = vi.fn().mockRejectedValue(new Error('no cache'));
  const finished = vi.fn(), refresh = worker.refresh().then(finished);
  const tile = get(worker, `${RUN}/data/f000/lift-2/5`);
  await waitFor(() => expect(cache.keys).toHaveBeenCalledOnce());
  expect(finished).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();

  registry.resolve(db);
  expect(await (await tile).text()).toBe('online');
  await refresh;
  expect(worker.handles(new URL(RUN))).toBe(false);
});

it.each(['first', 'last'])('honours the newer withdrawal when the first registry opens %s', async order => {
  const old = deferred<PackStore>(), latest = deferred<PackStore>();
  const store = vi.fn(async () => db).mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
  const worker = createHeldResponder({ store, caches: cacheStorage(), fetch: async () => new Response('online') });
  const tile = get(worker, `${RUN}/data/f000/lift-2/5`), refresh = worker.refresh();
  if (order === 'first') old.resolve(db);
  await db.put('meta', JSON.stringify([['build-a', EXPIRES]]), 'withdrawn');
  latest.resolve(db);
  await refresh;
  if (order === 'last') {
    // Let an obsolete read see the original registry, with the run still present.
    await db.delete('meta', 'withdrawn');
    old.resolve(db);
  }
  expect(await (await tile).text()).toBe('online');
  expect(worker.handles(new URL(RUN))).toBe(false);
});

it.each(['first', 'last', 'rejected'])('uses only the latest asset index when the cold listing finishes %s', async order => {
  const old = deferred<Request[]>(), latest = deferred<Request[]>(), map = new Request('https://tiles.test/map');
  const cache = await cacheStorage({ [ASSET_CACHE]: { [map.url]: 'basemap' } }).open(ASSET_CACHE);
  cache.keys = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
  const worker = createHeldResponder({ store: async () => db, caches: { open: async () => cache }, fetch: offline });
  const asset = worker.asset(map), finished = vi.fn(), refresh = worker.refresh().then(finished);
  await waitFor(() => expect(cache.keys).toHaveBeenCalledTimes(2));
  if (order === 'first') old.resolve([]);
  expect((await get(worker, `${RUN}/data/f000/lift-2/5`)).status).toBe(200);
  expect(finished).not.toHaveBeenCalled();
  latest.resolve([map]);
  await refresh;
  if (order === 'rejected') old.reject(new Error('no cache'));
  else if (order === 'last') old.resolve([]);
  expect(await (await asset).text()).toBe('basemap');
  expect(worker.holdsAsset(map.url)).toBe(true);
});

it('answers a held chunk and a held span with the bytes the API sends', async () => {
  const network = vi.fn(offline), held = responder(network);
  const single = await get(held, `${RUN}/data/f000/lift-2/5`), span = await get(held, `${RUN}/data/f000/lift-2/4-6`);
  expect(new Uint8Array(await single.arrayBuffer())).toEqual(chunk(5));
  expect(new Uint8Array(await span.arrayBuffer())).toEqual(new Uint8Array([...chunk(4), ...chunk(5), ...chunk(6)]));
  for (const [response, bytes] of [[single, 64], [span, 192]] as const) {
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/octet-stream');
    expect(response.headers.get('content-length')).toBe(String(bytes));
    expect(response.headers.get('content-encoding')).toBeNull();
    expect(response.headers.get(DEVICE_HEADER)).toBe('1');
  }
  expect(network).not.toHaveBeenCalled();
});

it('sends a partly held span to the network, and answers 404 when the network fails', async () => {
  const online = vi.fn<typeof fetch>(async () => new Response('net'));
  expect(await (await get(responder(online), `${RUN}/data/f000/lift-2/5-7`)).text()).toBe('net');
  const down = vi.fn(offline), held = responder(down);
  const missing = await get(held, `${RUN}/data/f000/lift-2/5-7`);
  expect(missing.status).toBe(404);
  expect(await missing.json()).toMatchObject({ title: 'unknown-resource', status: 404 });
  // Each request for what the device lacks tries the network: one failure does not answer for the next.
  expect((await get(held, `${RUN}/data/f000/lift-2/7`)).status).toBe(404);
  expect(down).toHaveBeenCalledTimes(2);
});

it('leaves builds the device does not hold to the network', async () => {
  await db.put('packs', pack([build({ buildId: 'loading', held: false }), build({ buildId: 'expired', throughMs: Date.now() - 3_600_001 })], 'other'));
  const held = responder(offline);
  await get(held, `${RUN}/data/f000/lift-2/5`);
  for (const id of ['loading', 'expired', 'unknown']) expect(held.handles(new URL(`${API}/v1/models/gfs/runs/${id}/data/f000/lift-2/5`))).toBe(false);
  expect(held.handles(new URL(`${API}/v1/models/icon-eu/latest?expand=manifest`))).toBe(false);
  expect(held.handles(new URL(`${RUN}/sample?lat=1&lon=2`))).toBe(true);
  expect(held.handles(new URL('https://api.test/healthz'))).toBe(false);
});

it('serves a held build\'s cached responses, and 404 for the rest when offline', async () => {
  const caches = cacheStorage({ [buildCache('build-a')]: { [`${RUN}/data-layout`]: '{"layout":1}', [`${RUN}/profile?lat=1&lon=2`]: '{"profile":1}' } });
  const held = responder(offline, caches);
  expect(await (await get(held, `${RUN}/data-layout`)).json()).toEqual({ layout: 1 });
  expect(await (await get(held, `${RUN}/profile?lat=1&lon=2`)).json()).toEqual({ profile: 1 });
  expect((await get(held, `${RUN}/profile?lat=3&lon=4`)).status).toBe(404);
});

const catalogUrl = `${API}/v1/catalog`, latestUrl = `${API}/v1/models/gfs/latest?expand=manifest`;
const rollback = { model: 'gfs', latestBuildId: 'build-b', rolledBackFrom: ['build-a'] };
const replacement = { model: rollback.model, buildId: rollback.latestBuildId, cycle: build().cycle, expiresAt: new Date(EXPIRES).toISOString() };
const pointer = { ...rollback, retained: [{ ...replacement, manifestKey: 'builds/gfs/build-b/manifest.json' }] };
const withdrawals = [
  [catalogUrl, { models: [{ ...rollback, available: true }] }],
  [latestUrl, { pointer, manifest: replacement }]
] as const;

const b2 = { models: [{ ...rollback, available: true, activation: [1, 2] }] };
const active = { model: 'gfs', buildId: 'build-a', cycle: build().cycle, expiresAt: new Date(EXPIRES).toISOString() };
const a3 = {
  pointer: { model: 'gfs', latestBuildId: active.buildId, rolledBackFrom: ['build-b'], activation: [1, 3],
    retained: [{ ...active, manifestKey: 'builds/gfs/build-a/manifest.json' }] },
  manifest: active
};

it('rejects a restoration whose displaced build belongs to another model', async () => {
  await db.put('packs', pack([build(), build({ buildId: 'other', model: 'icon' })]));
  const worker = responder(vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(b2))
    .mockResolvedValueOnce(Response.json({ ...a3, pointer: { ...a3.pointer, rolledBackFrom: ['other'] } })));
  await get(worker, catalogUrl);
  await get(worker, latestUrl);
  expect((await heldBuilds(db)).builds.has('build-a')).toBe(false);
});

it.each([false, true])('keeps stale latest out of another tab during quota failure, fallback: %s', async fallback => {
  const caches = cacheStorage({ [buildCache('build-b')]: { [latestUrl]: JSON.stringify({ pointer, manifest: replacement }) } });
  if (fallback) await db.put('packs', pack([build(), build(replacement)]));
  const network = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ models: [{ ...b2.models[0], activation: [1, 4] }] }))
    .mockResolvedValueOnce(Response.json(a3));
  const worker = responder(network, caches);
  const write = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
  try {
    await get(worker, catalogUrl);
    const result = await get(worker, latestUrl);
    if (fallback) expect(await result.json()).toMatchObject({ manifest: { buildId: 'build-b' } });
    else expect(result.status).toBe(404);
    expect(worker.handles(new URL(RUN))).toBe(false);
  } finally { write.mockRestore(); }
});

it('passes through retries and slow recovery while the last copy is masked', async () => {
  const network = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(b2))
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockImplementationOnce(async (_input, init) => {
      await new Promise(resolve => setTimeout(resolve, 8_000));
      init?.signal?.throwIfAborted();
      return Response.json(a3);
    });
  const worker = responder(network);
  await get(worker, catalogUrl);
  expect((await get(worker, catalogUrl)).status).toBe(429);
  expect((await get(worker, latestUrl)).status).toBe(503);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const pending = get(worker, latestUrl);
  await vi.advanceTimersByTimeAsync(8_000);
  expect(await (await pending).json()).toEqual(a3);
  expect(worker.handles(new URL(RUN))).toBe(true);
});

it('observes the next rollback after the last held run is masked, including after restart', async () => {
  await get(responder(async () => Response.json(b2)), catalogUrl);
  const worker = responder(async () => Response.json(a3));
  await worker.refresh();
  expect(worker.handles(new URL(RUN))).toBe(false);
  expect(worker.handles(new URL(catalogUrl))).toBe(true);
  expect(worker.handles(new URL(latestUrl))).toBe(true);
  expect(worker.handles(new URL(latestUrl.replace('gfs', 'icon')))).toBe(false);
  await get(worker, latestUrl);
  expect(worker.handles(new URL(RUN))).toBe(true);
  await db.clear('packs');
  await worker.refresh();
  expect(worker.handles(new URL(catalogUrl))).toBe(false);
});

it('commits a newer latest while only a failed withdrawal is pending', async () => {
  const network = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(b2)).mockResolvedValueOnce(Response.json(a3));
  const worker = responder(network);
  const write = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => { throw new DOMException('full', 'QuotaExceededError'); });
  try { await get(worker, catalogUrl); }
  finally { write.mockRestore(); }
  expect(worker.handles(new URL(RUN))).toBe(false);
  expect(worker.handles(new URL(latestUrl))).toBe(true);
  expect(await (await get(worker, latestUrl)).json()).toEqual(a3);
  expect(worker.handles(new URL(RUN))).toBe(true);
  const cold = responder(offline);
  await cold.refresh();
  expect(cold.handles(new URL(RUN))).toBe(true);
  expect([...(await heldBuilds(db)).builds.keys()]).toEqual(['build-a']);
});

it('keeps both runs masked on a failed second write and reconciles an older retry with the committed order', async () => {
  await db.put('packs', pack([build(), build(replacement)]));
  const network = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(b2)).mockResolvedValueOnce(Response.json(a3));
  const worker = responder(network);
  await get(worker, catalogUrl);
  const put = IDBObjectStore.prototype.put;
  const write = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
    if (key === 'activated') throw new DOMException('full', 'QuotaExceededError');
    return put.call(this, value, key);
  });
  try {
    await get(worker, latestUrl);
    await worker.refresh();
    expect(worker.handles(new URL(RUN))).toBe(false);
    expect(worker.handles(new URL(RUN.replace('build-a', 'build-b')))).toBe(false);
    expect([...(await heldBuilds(db)).builds.keys()]).toEqual(['build-b']);
  } finally { write.mockRestore(); }
  const newer = responder(async () => Response.json({ models: [{ ...rollback, available: true, activation: [1, 4] }] }));
  await get(newer, catalogUrl);
  await worker.refresh();
  for (const w of [worker, newer]) {
    expect(w.handles(new URL(RUN))).toBe(false);
    expect(w.handles(new URL(RUN.replace('build-a', 'build-b')))).toBe(true);
  }
  expect([...(await heldBuilds(db)).builds.keys()]).toEqual(['build-b']);
});

it('clears downloaded status in open and reopened pack lists without a sync', async () => {
  const channel = new BroadcastChannel(PACK_CHANNEL), caches = cacheStorage() as CacheStorage;
  const estimate = deferred<StorageEstimate>();
  const open = () => createPacks({ api: API, origin: 'https://app.test', airspaceTag: '', settings: NO_SETTINGS, caches, fetch: offline, storage: { estimate: () => estimate.promise } });
  const held = createHeldResponder({ store: async () => db, caches, channel, fetch: async () => Response.json({ pointer, manifest: replacement }) });
  let packs = open();
  const whole = () => {
    const [area] = packs.state().packs;
    return area && packWhole(area, '', Date.now());
  };
  try {
    await waitFor(() => expect(whole()).toBe(true));
    await get(held, latestUrl);
    await waitFor(() => expect(whole()).toBe(false));
    estimate.resolve({ usage: 10 });
    await waitFor(() => expect(packs.state().usage).toBe(10));
    expect(whole()).toBe(false);
    packs.dispose();
    packs = open();
    await waitFor(() => expect(whole()).toBe(false));
    expect(packs.state().packs).toMatchObject([{ id: 'pack', builds: [] }]);
  } finally { channel.close(); packs.dispose(); }
});

it.each(withdrawals)('keeps a run withdrawn by %s out of warm and cold fallback without a pack sync', async (url, body) => {
  const online = responder(async () => Response.json(body));
  expect(await (await get(online, url)).json()).toEqual(body);
  expect(await db.get('meta', 'withdrawn')).toContain('build-a');
  const restarted = responder(offline);
  await restarted.refresh();
  for (const worker of [online, restarted]) {
    for (const endpoint of [catalogUrl, latestUrl, RUN]) expect(worker.handles(new URL(endpoint))).toBe(false);
  }
});

async function delayedLatest() {
  const reading = deferred(), release = deferred();
  const stored = (manifest: PackBuild) => ({ pointer: { latestBuildId: manifest.buildId, retained: [] }, manifest });
  const caches = cacheStorage({ [buildCache(replacement.buildId)]: { [latestUrl]: JSON.stringify(stored(build(replacement))) } });
  const open = caches.open, cache = await open(buildCache('build-a'));
  caches.open = async name => name === buildCache('build-a') ? cache : open(name);
  cache.match = async key => {
    if (key !== latestUrl) return undefined;
    const response = new Response();
    response.json = async () => { reading.resolve(); await release.promise; return stored(build()); };
    return response;
  };
  return { caches, reading, release };
}

it.each([
  [latestUrl, catalogUrl, false],
  [latestUrl, catalogUrl, true],
  [latestUrl, latestUrl, false],
  [RUN, latestUrl, false]
] as const)('rechecks a delayed %s after withdrawal by %s (storage full: %s)', async (url, via, full) => {
  const { caches, reading, release } = await delayedLatest();
  const body = via === catalogUrl ? withdrawals[0][1] : withdrawals[1][1];
  const pinned = Response.json({ buildId: 'build-a' });
  const network = vi.fn<typeof fetch>(async () => pinned);
  if (url === latestUrl) network.mockResolvedValueOnce(new Response(null, { status: 503 }));
  network.mockResolvedValueOnce(Response.json(body));
  const worker = responder(network, caches);
  const late = get(worker, url);
  await reading.promise;
  const write = full ? vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); }) : undefined;
  try {
    expect(await (await get(worker, via)).json()).toEqual(body);
    expect(worker.handles(new URL(RUN))).toBe(false);
  } finally { write?.mockRestore(); release.resolve(); }
  const response = await late;
  expect(response.headers.has(DEVICE_HEADER)).toBe(false);
  if (url === RUN) expect(response).toBe(pinned);
  else expect(response.headers.get(MISS_HEADER)).toBe('1');
  expect(network).toHaveBeenCalledTimes(2);
});

it.each([latestUrl, RUN])('keeps a delayed %s available over a healthy pack refresh', async url => {
  const { caches, reading, release } = await delayedLatest();
  const network = vi.fn(offline), worker = responder(network, caches);
  const late = get(worker, url);
  await reading.promise;
  const newer = build({ ...replacement, cycle: '2026-12-03T18:00:00.000Z' });
  await db.put('packs', pack(url === RUN ? [build(), newer] : [newer]));
  await worker.refresh();
  release.resolve();
  const response = await late;
  expect(response.headers.get(DEVICE_HEADER)).toBe('1');
  expect(await response.json()).toMatchObject(url === RUN ? { buildId: 'build-a' } : { manifest: { buildId: newer.buildId } });
  expect(network).toHaveBeenCalledTimes(url === RUN ? 0 : 1);
});

it.each(withdrawals)('keeps %s online and retries a withdrawal after storage fills', async (url, body) => {
  const older = build({ buildId: 'older', cycle: '2026-12-03T06:00:00.000Z' });
  await db.put('packs', pack([build(), older]));
  const caches = cacheStorage({ [buildCache(older.buildId)]: {
    [latestUrl]: JSON.stringify({ pointer: { latestBuildId: older.buildId, retained: [] }, manifest: older })
  } });
  const network = vi.fn<typeof fetch>(async () => Response.json(body));
  const worker = responder(network, caches);
  const write = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
  try {
    expect(await (await get(worker, url)).json()).toEqual(body);
    await worker.refresh();
    expect(worker.handles(new URL(RUN))).toBe(false);
    expect(await (await get(worker, url)).json()).toEqual(body);
    expect(network).toHaveBeenCalledTimes(2);
    network.mockImplementation(offline);
    expect(await (await get(worker, latestUrl)).json()).toMatchObject({ manifest: { buildId: older.buildId } });
    expect(await db.get('meta', 'withdrawn')).toBeUndefined();
  } finally { write.mockRestore(); }
  await worker.refresh();
  expect(await db.get('meta', 'withdrawn')).toContain('build-a');
  const restarted = responder(offline);
  await restarted.refresh();
  expect(restarted.handles(new URL(RUN))).toBe(false);
});

it.each(withdrawals)('retries on %s after the only held run is withdrawn, without a refresh', async (url, body) => {
  const network = vi.fn<typeof fetch>(async () => Response.json(body));
  const worker = responder(network);
  const put = IDBObjectStore.prototype.put;
  const write = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (this: IDBObjectStore, value, key) {
    const request = put.call(this, value, key);
    this.transaction.abort();
    return request;
  });
  try { expect(await (await get(worker, url)).json()).toEqual(body); }
  finally { write.mockRestore(); }
  expect(worker.handles(new URL(RUN))).toBe(false);
  expect(worker.handles(new URL(url))).toBe(true);
  // The rollback may have left the pointer by the time storage recovers.
  const plain = Response.json({ ok: true });
  network.mockResolvedValueOnce(plain);
  expect(await (await get(worker, url)).json()).toEqual({ ok: true });
  expect(worker.handles(new URL(url))).toBe(false);
  expect((await heldBuilds(db)).latest.size).toBe(0);
});

it('respects an abort during a failed write and drops the retry after its held window', async () => {
  let now = Date.now();
  const abort = new AbortController();
  const worker = responder(async () => Response.json({ pointer, manifest: replacement }), cacheStorage(), () => now);
  const write = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
    abort.abort();
    throw new DOMException('full', 'QuotaExceededError');
  });
  try {
    const request = new Request(latestUrl, { signal: abort.signal });
    await expect(worker.respond(request, new URL(latestUrl))).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.handles(new URL(RUN))).toBe(false);
  } finally { write.mockRestore(); }
  now += 169 * 3_600_000;
  await worker.refresh();
  expect(await db.get('meta', 'withdrawn')).toBeUndefined();
});

it.each([
  [catalogUrl, { models: [{ ...rollback, available: true, rolledBackFrom: undefined }] }],
  [latestUrl, { pointer: { ...pointer, rolledBackFrom: undefined }, manifest: replacement }],
  [catalogUrl, { models: [{ ...rollback, available: true, rolledBackFrom: 'build-a' }] }],
  [catalogUrl, { models: [{ ...rollback, available: true, model: 'icon-eu' }] }],
  [catalogUrl, { models: [{ ...rollback, available: true, model: 'bad_model', rolledBackFrom: ['begun'] }] }],
  [catalogUrl, { models: [{ ...rollback, available: false }] }],
  [catalogUrl, { models: [{ ...rollback, available: true, activation: [2, 0] }] }],
  [catalogUrl, { models: [{ ...rollback, available: true, activation: [2, 1], rolledBackFrom: Array(1024).fill('build-a') }] }],
  [latestUrl, { ...a3, manifest: { ...active, cycle: 'wrong' } }],
  [latestUrl, { ...a3, pointer: { ...a3.pointer, retained: [active] } }],
  [catalogUrl, { models: [{ ...rollback, available: true, latestBuildId: 'bad/id' }] }],
  [catalogUrl, { models: [{ ...rollback, available: true, rolledBackFrom: ['build-a', '..'] }] }],
  [latestUrl, { pointer: { ...pointer, latestBuildId: 'bad/id', retained: [{ buildId: 'bad/id' }] }, manifest: { ...replacement, buildId: 'bad/id' } }],
  [latestUrl, { pointer, manifest: { ...replacement, buildId: 'wrong' } }],
  [latestUrl, { pointer: { ...pointer, rolledBackFrom: ['build-a', 'build-b'] }, manifest: replacement }]
] as const)('leaves the held pack intact without a valid withdrawal in %s', async (url, body) => {
  const held = responder(async () => Response.json(body));
  await get(held, url);
  expect(await db.get('meta', 'withdrawn')).toBeUndefined();
  expect(held.handles(new URL(RUN))).toBe(true);
});

it.each([true, false])('blocks a sync racing a rollback before worker refresh (registered: %s)', async registered => {
  const pending = build({ buildId: 'begun', held: false });
  const worker = responder(async () => Response.json({ models: [{ ...rollback, available: true, rolledBackFrom: ['begun'] }] }));
  await worker.refresh();
  if (registered) await db.put('packs', pack([build(), pending]));
  await get(worker, catalogUrl);
  expect(await db.get('meta', 'withdrawn')).toContain('begun');
  await db.put('packs', pack([{ ...pending, held: true }]));
  await worker.refresh();
  expect(worker.handles(new URL(latestUrl))).toBe(false);
  expect((await heldBuilds(db)).latest.size).toBe(0);
});

it('remembers a catalog withdrawal for a newly registered model before the worker refreshes', async () => {
  const pending = build({ model: 'icon-eu', buildId: 'begun', held: false });
  const worker = responder(async () => Response.json({ models: [
    { ...rollback, model: pending.model, available: true, rolledBackFrom: [pending.buildId] }
  ] }));
  await worker.refresh();
  await db.put('packs', pack([build(), pending]));
  await get(worker, catalogUrl);
  await worker.refresh();
  expect((await heldBuilds(db)).latest.has(pending.model)).toBe(false);
  expect(worker.handles(new URL(RUN))).toBe(true);
});

it('keeps a replacement and its assets when a rollback arrives during refresh', async () => {
  const caches = cacheStorage(), catalog = deferred<Response>(), requested = deferred(), keys = deferred<Request[]>();
  const worker = responder(async () => { requested.resolve(); return catalog.promise; }, caches);
  await worker.refresh();
  const response = get(worker, catalogUrl);
  await requested.promise;
  await db.put('packs', pack([build(), build(replacement)]));
  const cache = await caches.open('assets');
  cache.keys = () => keys.promise;
  caches.open = async () => cache;
  const refresh = worker.refresh();
  catalog.resolve(Response.json({ models: [{ ...rollback, available: true }] }));
  await response;
  const asset = new Request('https://tiles.test/map');
  keys.resolve([asset]);
  await refresh;
  expect(worker.handles(new URL(RUN))).toBe(false);
  expect(worker.handles(new URL(RUN.replace('build-a', 'build-b')))).toBe(true);
  expect(worker.holdsAsset(asset.url)).toBe(true);
});

it('drops a begun run before it can replace the active one, even if the pack is written back', async () => {
  const pending = build({ buildId: 'begun', held: false });
  const snapshot = pack([build(), pending]);
  await db.put('packs', snapshot);
  const held = responder(async () => Response.json({ models: [{ ...rollback, available: true, rolledBackFrom: ['begun'] }] }));
  await get(held, catalogUrl);
  expect(held.handles(new URL(RUN))).toBe(true);
  await db.put('packs', pack([{ ...pending, held: true }]));
  await held.refresh();
  expect(held.handles(new URL(latestUrl))).toBe(false);
});

it('excludes a withdrawn newer build from cached catalog, latest and run reads after reload', async () => {
  const latest = `${API}/v1/models/gfs/latest?expand=manifest`;
  const caches = cacheStorage({ [buildCache('build-a')]: {
    [latest]: JSON.stringify({ pointer: { latestBuildId: 'build-a', retained: [] }, manifest: { buildId: 'build-a' } })
  } });
  await db.put('packs', pack([build(), build({ buildId: 'build-b', cycle: '2026-12-03T18:00:00.000Z' })]));
  await db.put('meta', JSON.stringify({ models: [{ model: 'gfs', available: true, latestBuildId: 'build-b' }] }), 'catalog');
  await db.put('meta', JSON.stringify([['build-b', EXPIRES]]), 'withdrawn');
  const held = responder(offline, caches);
  expect(await (await get(held, `${API}/v1/catalog`)).json()).toMatchObject({ models: [{ latestBuildId: 'build-a' }] });
  expect(await (await get(held, latest)).json()).toMatchObject({ pointer: { latestBuildId: 'build-a' } });
  expect(held.handles(new URL(`${API}/v1/models/gfs/runs/build-b/data-layout`))).toBe(false);
});

it.each([['build-a', 'build-b'], ['build-b', 'build-a']])('rejects a mismatched cached pointer %s and manifest %s', async (latestBuildId, buildId) => {
  const latest = `${API}/v1/models/gfs/latest?expand=manifest`;
  await db.put('meta', JSON.stringify([['build-b', EXPIRES]]), 'withdrawn');
  const held = responder(offline, cacheStorage({ [buildCache('build-a')]: {
    [latest]: JSON.stringify({ pointer: { latestBuildId, retained: [] }, manifest: { buildId } })
  } }));
  expect((await get(held, latest)).status).toBe(404);
  expect((await get(held, RUN)).status).toBe(404);
});

it('answers latest and the catalog from the network, and from the device when it fails, errors or is slow', async () => {
  const latestUrl = `${API}/v1/models/gfs/latest?expand=manifest`, served = new Date(Date.now() - 1).toISOString();
  const stored = (expiresAt: string, rolledBackFrom?: string[]) => ({ pointer: { latestBuildId: 'build-a', retained: [{ buildId: 'other', expiresAt: served }, { buildId: 'build-a', expiresAt }], ...(rolledBackFrom ? { rolledBackFrom, activation: [1, 2] } : {}) }, manifest: { buildId: 'build-a', expiresAt } });
  // The API's copy expired; the device draws the run to its last stored hour and strips rollback provenance.
  const caches = cacheStorage({ [buildCache('build-a')]: { [latestUrl]: JSON.stringify(stored(served, ['displaced'])) } });
  const heldLatest = stored(new Date(EXPIRES + 3_600_000).toISOString());
  await db.put('meta', JSON.stringify({ deploymentId: 'd', models: [{ model: 'gfs', label: 'GFS', available: false, latestBuildId: 'newer', rolledBackFrom: ['displaced'], activation: [1, 2], cycle: 'later' }, { model: 'icon-eu', label: 'ICON-EU' }] }), 'catalog');
  const live = await get(responder(async () => new Response('{"live":true}'), caches), latestUrl);
  expect(await live.json()).toEqual({ live: true });
  expect(live.headers.has(DEVICE_HEADER)).toBe(false);
  for (const failing of [offline, (async () => new Response('down', { status: 503 })) as typeof fetch]) {
    const held = responder(failing, caches);
    // The device's answers say so, for the model chip.
    for (const url of [latestUrl, `${API}/v1/catalog`]) expect((await get(held, url)).headers.get(DEVICE_HEADER)).toBe('1');
    expect(await (await get(held, latestUrl)).json()).toEqual(heldLatest);
    expect(await (await get(held, `${API}/v1/catalog`)).json()).toEqual({ deploymentId: 'd', models: [{ model: 'gfs', label: 'GFS', available: true, latestBuildId: 'build-a', cycle: build().cycle, expiresAt: new Date(build().throughMs + 3_600_000).toISOString() }] });
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const slow = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => { init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); }));
  const held = responder(slow, caches), pending = get(held, latestUrl);
  await waitFor(() => expect(slow).toHaveBeenCalled());
  await vi.advanceTimersByTimeAsync(3_000);
  expect(await (await pending).json()).toEqual(heldLatest);
  slow.mockResolvedValueOnce(Response.json({ live: true }));
  expect(await (await get(held, latestUrl)).json()).toEqual({ live: true });
});

it('serves the run most packs hold, so a refresh that reached one pack leaves the others drawing', async () => {
  const newer = build({ buildId: 'build-b', cycle: '2026-12-03T18:00:00.000Z' });
  await db.put('packs', pack([build(), newer], 'refreshed'));
  await db.put('packs', pack([build()], 'waiting'));
  await db.put('packs', pack([build({ held: false, buildId: 'build-b', cycle: newer.cycle })]));
  expect((await heldBuilds(db)).latest.get('gfs')?.buildId).toBe('build-a');
  await sweepPackStore(db, cacheStorage());
  expect((await db.get('packs', 'refreshed'))?.builds).toHaveLength(2);
  // Once every pack holds the newer run it is served, and the older one goes.
  for (const id of ['pack', 'waiting']) await db.put('packs', pack([build(), newer], id));
  expect((await heldBuilds(db)).latest.get('gfs')?.buildId).toBe('build-b');
  await sweepPackStore(db, cacheStorage());
  expect((await db.getAll('packs')).map(item => item.builds.map(held => held.buildId))).toEqual([['build-b'], ['build-b'], ['build-b']]);
});

it('checks and covers an area only once it holds the run the device serves', () => {
  const now = Date.now(), newer = build({ buildId: 'build-b', cycle: '2026-12-03T18:00:00.000Z' });
  // Two areas hold the older run; a third, framed since, only the newer one: the device serves the older one meanwhile.
  const older = [pack([build()], 'one'), pack([build()], 'two')], framed = { ...pack([newer], 'three'), whole: true };
  const served = servedBuilds([...older, framed], now);
  expect(served.get('gfs')).toBe('build-a');
  expect([packWhole(framed, '', now), packWhole(framed, '', now, served)]).toEqual([true, false]);
  expect(packCoverage(framed, served, now)).toBeNull();
  expect(packCoverage(framed, served, now, 'gfs')).toBeNull();
  expect(older.map(item => packWhole(item, '', now, served))).toEqual([true, true]);
  expect(packCoverage(older[0]!, served, now)).toEqual(older[0]!.bounds);
  expect(packCoverage(older[0]!, served, now, 'gfs')).toEqual(older[0]!.bounds);
  // A move keeps the box the stored run fills, until the new area holds the served run.
  const moved = { ...pack([build()], 'route'), bounds: [2, 2, 3, 3] as Pack['bounds'], moved: true, whole: false, covered: [0, 0, 1, 1] as Pack['bounds'] };
  expect(packCoverage(moved, servedBuilds([moved], now), now)).toEqual([0, 0, 1, 1]);
  // A moved pack that does not hold the served run covers nothing.
  expect(packCoverage({ ...moved, builds: [newer] }, served, now)).toBeNull();
  // Runs held, basemap still short: the current box draws. A move with no remembered box does not claim its new one.
  const short = { ...pack([build()], 'short'), whole: false as const };
  expect(packCoverage(short, servedBuilds([short], now), now)).toEqual(short.bounds);
  expect(packCoverage({ ...moved, covered: undefined }, servedBuilds([moved], now), now)).toBeNull();
  // The new runs are stored, and another pack still holds the older one: the dim stays on the box that older run fills.
  const caughtUp = { ...pack([build(), newer], 'route'), bounds: [2, 2, 3, 3] as Pack['bounds'], covered: [0, 0, 1, 1] as Pack['bounds'], moved: false, whole: false };
  const lagging = pack([build()], 'site');
  expect(packCoverage(caughtUp, servedBuilds([caughtUp, lagging], now), now)).toEqual([0, 0, 1, 1]);
  expect(packCoverage(caughtUp, servedBuilds([caughtUp], now), now)).toEqual(caughtUp.bounds);
  // Same-cycle correction: a pack holding only 12Z-b is excluded while 12Z-a is served; a moved pack holding both keeps covered.
  const runA = build({ buildId: 'build-12z-a', cycle: '2026-12-03T12:00:00.000Z', heldAt: 1 });
  const runB = build({ buildId: 'build-12z-b', cycle: '2026-12-03T12:00:00.000Z', heldAt: 2 });
  const corrServed = servedBuilds([pack([runA], 'c1'), pack([runA], 'c2'), pack([runB], 'c3')], now);
  expect(corrServed.get('gfs')).toBe('build-12z-a');
  expect(packCoverage(pack([runB], 'c3'), corrServed, now)).toBeNull();
  expect(packCoverage(pack([runA], 'c1'), corrServed, now)).toEqual([0, 0, 1, 1]);
  const movedCorr = { ...pack([runA, runB], 'c-moved'), bounds: [2, 2, 3, 3] as Pack['bounds'], covered: [0, 0, 1, 1] as Pack['bounds'], moved: false };
  expect(packCoverage(movedCorr, corrServed, now)).toEqual([0, 0, 1, 1]);
  expect(packCoverage(movedCorr, servedBuilds([movedCorr], now), now)).toEqual([2, 2, 3, 3]);
  // Multi-model pack: active map model holds its served run while another stored model lags.
  const icon00 = build({ model: 'icon-eu', buildId: 'icon-00z', cycle: '2026-12-03T00:00:00.000Z' });
  const multiServed = servedBuilds([pack([build(), icon00], 'm1'), pack([build(), icon00], 'm2'), pack([newer, icon00], 'm3')], now);
  const mixed = { ...pack([newer, icon00], 'm3'), bounds: [4, 4, 5, 5] as Pack['bounds'] };
  expect(packCoverage(mixed, multiServed, now, 'icon-eu')).toEqual(mixed.bounds);
  expect(packCoverage(mixed, multiServed, now, 'gfs')).toBeNull();
  expect(packCoverage(mixed, multiServed, now)).toBeNull();
  // A refresh that reached one area first leaves it checked: it keeps the served run beside the new one.
  const refreshed = pack([build(), newer], 'one');
  expect(packWhole(refreshed, '', now, servedBuilds([refreshed, older[1]!, framed], now))).toBe(true);
  // Once every area holds the newer run, the framed one is checked too.
  const caught = [pack([build(), newer], 'one'), pack([build(), newer], 'two')];
  expect(packWhole(framed, '', now, servedBuilds([...caught, framed], now))).toBe(true);
});

it('replaces a run corrected within its cycle, and keeps one run beside the served one in a pack that ran ahead', async () => {
  const fixed = build({ buildId: 'build-a2' }), later = [build({ buildId: 'build-b', cycle: '2026-12-03T18:00:00.000Z' }), build({ buildId: 'build-c', cycle: '2026-12-04T00:00:00.000Z' })];
  await db.put('packs', pack([build(), fixed]));
  expect((await heldBuilds(db)).latest.get('gfs')?.buildId).toBe('build-a2');
  await db.put('packs', pack([build(), ...later], 'ahead'));
  await db.put('packs', pack([build()]));
  await sweepPackStore(db, cacheStorage());
  expect((await heldBuilds(db)).latest.get('gfs')?.buildId).toBe('build-a');
  expect((await db.get('packs', 'ahead'))?.builds.map(held => held.buildId)).toEqual(['build-a', 'build-c']);
});

it('serves the run most packs hold when they share none, the same one before and after a sweep', async () => {
  const fixed = build({ buildId: 'build-a2' }), stale = build({ buildId: 'build-0', cycle: '2026-12-03T06:00:00.000Z' });
  await db.put('packs', pack([stale, build()], 'second'));
  await db.put('packs', pack([fixed], 'third'));
  // Two packs hold `build-a`, one only its correction.
  expect((await heldBuilds(db)).latest.get('gfs')?.buildId).toBe('build-a');
  await sweepPackStore(db, cacheStorage());
  expect((await heldBuilds(db)).latest.get('gfs')?.buildId).toBe('build-a');
  await db.delete('packs', 'pack');
  const before = (await heldBuilds(db)).latest.get('gfs')?.buildId;
  await sweepPackStore(db, cacheStorage());
  expect((await heldBuilds(db)).latest.get('gfs')?.buildId).toBe(before);
});

it('takes the run held later for the correction when two packs hold different runs of a cycle', async () => {
  await db.put('packs', pack([build({ heldAt: 1 })]));
  await db.put('packs', pack([build({ buildId: 'build-0b', heldAt: 2 })], 'second'));
  expect((await heldBuilds(db)).latest.get('gfs')?.buildId).toBe('build-0b');
  await db.put('packs', pack([build({ buildId: 'build-0b', heldAt: 0 })], 'second'));
  expect((await heldBuilds(db)).latest.get('gfs')?.buildId).toBe('build-a');
});

it('picks each model\'s newest held run and re-reads the registry on refresh', async () => {
  const held = responder(offline);
  await get(held, `${RUN}/data/f000/lift-2/5`);
  await db.put('packs', pack([build({ buildId: 'build-b', cycle: '2026-12-03T18:00:00.000Z' })], 'second'));
  expect(held.handles(new URL(`${API}/v1/models/gfs/runs/build-b/data-layout`))).toBe(false);
  held.refresh();
  await get(held, `${RUN}/data/f000/lift-2/5`);
  expect(held.handles(new URL(`${API}/v1/models/gfs/runs/build-b/data-layout`))).toBe(true);
  expect((await heldBuilds(db)).latest.get('gfs')?.buildId).toBe('build-b');
});

it('sweeps chunks and caches of unlisted builds and drops expired runs', async () => {
  await writeTiles(db, 'orphan', 'f000', 'fine', 0, chunk(1), 64);
  await writeTiles(db, 'build-ab', 'f000', 'fine', 0, chunk(1), 64);
  await db.put('packs', pack([build({ buildId: 'old', throughMs: Date.now() - 3_600_001 })], 'stale'));
  await writeTiles(db, 'old', 'f000', 'fine', 0, chunk(1), 64);
  const contents = { [buildCache('build-a')]: {}, [buildCache('orphan')]: {}, 'av-assets-v1': {} }, caches = cacheStorage(contents);
  await sweepPackStore(db, caches);
  expect(await readTiles(db, 'build-a', 'f000', 'lift-2', 4, 6)).toHaveLength(192);
  for (const id of ['orphan', 'build-ab', 'old']) expect(await storedTiles(db, id)).toEqual(new Set());
  expect(Object.keys(contents).sort()).toEqual(['av-assets-v1', buildCache('build-a')].sort());
  expect((await db.get('packs', 'stale'))?.builds).toEqual([]);
});

it('answers an area\'s map from the device after its forecast runs have all expired, and no map once no area holds one', async () => {
  const tile = 'https://tiles.test/v1/13/1/2.pbf', caches = cacheStorage({ 'av-assets-v1': { [tile]: 'stored tile' } });
  // The map is held apart from the forecasts: with every run expired, in the bush a day later, the area still draws.
  await db.put('packs', { ...pack([build({ throughMs: Date.now() - 3_600_001 })]), whole: true, map: true });
  const held = responder(offline, caches);
  expect(await (await held.asset(new Request(tile))).text()).toBe('stored tile');
  expect(held.holdsAsset(tile)).toBe(true);
  expect((await heldBuilds(db)).builds.size).toBe(0);
  // So does an area stored before the map was recorded apart, and one moved since.
  for (const patch of [{}, { whole: false, map: false, moved: true }]) {
    await db.put('packs', { ...pack([]), ...patch });
    expect(await (await responder(offline, caches).asset(new Request(tile))).text()).toBe('stored tile');
  }
  // With no area left nothing stored answers.
  await db.delete('packs', 'pack');
  const none = responder(offline, caches);
  await none.asset(new Request(tile)).catch(() => {});
  expect(none.holdsAsset(tile)).toBe(false);
});

it('answers basemap files from the device while a pack is held, and revalidates the ones marked for it', async () => {
  const tile = 'https://tiles.test/v1/13/1/2.pbf', document = 'https://tiles.test/planet', other = 'https://tiles.test/v1/14/1/2.pbf';
  const stored: Record<'av-assets-v1', Record<string, string>> = { 'av-assets-v1': { [tile]: 'stored tile', [document]: 'stored document' } };
  const caches = { ...cacheStorage(stored, { url: document, 'x-av-revalidate': '1' }) };
  const open = caches.open;
  caches.open = async (name: string) => ({ ...await open(name), keys: async () => Object.keys(stored[name as 'av-assets-v1'] ?? {}).map(url => ({ url })) }) as unknown as Cache;
  const online = vi.fn<typeof fetch>(async () => new Response('net')), held = responder(online, caches);
  // Until the registry is read every file may be held.
  expect(held.holdsAsset(other)).toBe(true);
  expect(await (await held.asset(new Request(tile))).text()).toBe('stored tile');
  expect(online).not.toHaveBeenCalled();
  expect(held.holdsAsset(tile)).toBe(true);
  expect(held.holdsAsset(other)).toBe(false);
  expect(await (await held.asset(new Request(document))).text()).toBe('net');
  expect(await (await responder(offline, caches).asset(new Request(document))).text()).toBe('stored document');
  // A basemap tile is held whatever version its host dates it: the stored one answers a newer address.
  stored['av-assets-v1']['https://tiles.test/planet/13/1/3.pbf'] = 'kept tile';
  const kept = responder(online, caches), dated = 'https://tiles.test/planet/20261201_001001_pt/13/1/3.pbf';
  expect(await (await kept.asset(new Request(dated))).text()).toBe('kept tile');
  expect(kept.holdsAsset(dated)).toBe(true);
  expect(kept.holdsAsset('https://tiles.test/planet/20261201_001001_pt/13/1/4.pbf')).toBe(false);
  // A tile an earlier build stored under its dated address answers too, before any sync moves it.
  stored['av-assets-v1']['https://tiles.test/planet/20261101_000000_pt/13/1/5.pbf'] = 'old tile';
  expect(await (await responder(offline, caches).asset(new Request('https://tiles.test/planet/20261201_001001_pt/13/1/5.pbf'))).text()).toBe('old tile');
  // Without a held run nothing is intercepted.
  await db.clear('packs');
  const none = responder(online, caches);
  await none.asset(new Request(tile));
  expect(none.holdsAsset(tile)).toBe(false);
});

it('answers terrain finer than a held tile as missing offline, so the map climbs to it', async () => {
  const dem = (z: number, x = 4, y = 8) => DEM_TILES[0]!.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
  const caches = cacheStorage({ 'av-assets-v1': { [dem(10, 1, 2)]: 'stored tile' } }), held = responder(offline, caches);
  expect(await (await held.asset(new Request(dem(10, 1, 2)))).text()).toBe('stored tile');
  for (const url of [dem(11, 2, 4), dem(12)]) {
    expect(held.holdsAsset(url)).toBe(true);
    expect((await held.asset(new Request(url))).status).toBe(404);
  }
  // A tile at a held zoom, or over no held tile, is the network's: a download or the route profile never reads a failure as no ground.
  for (const url of [dem(10, 1, 3), dem(12, 0, 0), `${dem(12)}?v=1`]) expect(held.holdsAsset(url)).toBe(false);
  expect(await (await responder(async () => new Response('net'), caches).asset(new Request(dem(12)))).text()).toBe('net');
  expect((await responder(async () => new Response('', { status: 503 }), caches).asset(new Request(dem(12)))).status).toBe(404);
});

it('answers terrain over a held tile from the device at once after one stall', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const dem = (z: number, x: number, y: number) => DEM_TILES[0]!.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
  const stall = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => { init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); }));
  const held = responder(stall, cacheStorage({ 'av-assets-v1': { [dem(10, 1, 2)]: 'stored tile' } }));
  await held.refresh();
  const first = held.asset(new Request(dem(12, 4, 8)));
  await vi.advanceTimersByTimeAsync(3_000);
  expect((await first).status).toBe(404);
  expect((await held.asset(new Request(dem(11, 2, 4)))).status).toBe(404);
  expect(stall).toHaveBeenCalledTimes(1);
});

it('does not take a slow answer for a dead network', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const latestUrl = `${API}/v1/models/gfs/latest?expand=manifest`;
  const liveLatest = { pointer: { latestBuildId: 'build-a', retained: [] }, manifest: { buildId: 'build-a', expiresAt: new Date(EXPIRES).toISOString() } };
  const caches = cacheStorage({ [buildCache('build-a')]: { [latestUrl]: JSON.stringify(liveLatest) } });
  const signalOf = (input: RequestInfo | URL, init?: RequestInit) => init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const delayed = (ms: number, response: () => Response): typeof fetch => (input, init) => new Promise((resolve, reject) => {
    const signal = signalOf(input, init);
    const timer = setTimeout(() => resolve(response()), ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('aborted', 'AbortError')); }, { once: true });
  });
  // Discovery answered slowly from the network: an unheld tile keeps waiting past the 1.5 s device-discovery patience.
  const slow = vi.fn<typeof fetch>((input, init) =>
    String(input instanceof Request ? input.url : input) === latestUrl
      ? delayed(2_000, () => Response.json(liveLatest))(input, init)
      : delayed(4_000, () => new Response('net'))(input, init));
  const held = responder(slow, caches);
  await held.refresh();
  const discovered = get(held, latestUrl);
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await discovered).headers.has(DEVICE_HEADER)).toBe(false);
  const first = get(held, `${RUN}/data/f000/lift-2/7`);
  await waitFor(() => expect(slow).toHaveBeenCalledTimes(2));
  await vi.advanceTimersByTimeAsync(4_000);
  expect(await (await first).text()).toBe('net');
});

it('answers unheld run data as missing after one wait when discovery came from the device, and lets arriving bodies finish', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const latestUrl = `${API}/v1/models/gfs/latest?expand=manifest`;
  const storedLatest = { pointer: { latestBuildId: 'build-a', retained: [{ buildId: 'build-a', expiresAt: new Date(EXPIRES).toISOString() }] }, manifest: { buildId: 'build-a', expiresAt: new Date(EXPIRES).toISOString() } };
  const caches = cacheStorage({ [buildCache('build-a')]: { [latestUrl]: JSON.stringify(storedLatest) } });
  await db.put('meta', JSON.stringify({ models: [{ model: 'gfs', available: true, latestBuildId: 'build-a' }] }), 'catalog');
  const signalOf = (input: RequestInfo | URL, init?: RequestInit) => init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const stall = vi.fn<typeof fetch>((input, init) => new Promise((_resolve, reject) => {
    signalOf(input, init)?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
  }));
  let clock = Date.now();
  const held = responder(stall, caches, () => clock);
  await held.refresh();
  // Discovery stalls for 3 s and answers from the device.
  const latest = get(held, latestUrl);
  await vi.advanceTimersByTimeAsync(3_000);
  clock += 3_000;
  expect((await latest).headers.get(DEVICE_HEADER)).toBe('1');
  expect(stall).toHaveBeenCalledTimes(1);
  // First unheld span waits 1.5 s, then answers 404 (x-av-miss) and puts the host on cooldown.
  let settled = false;
  const span = get(held, `${RUN}/data/f000/lift-2/5-7`).then(r => { settled = true; return r; });
  await waitFor(() => expect(stall).toHaveBeenCalledTimes(2));
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(500);
  clock += 1_500;
  const spanReply = await span;
  expect(spanReply.status).toBe(404);
  expect(spanReply.headers.get(MISS_HEADER)).toBe('1');
  // Single-tile retries after a 404 span answer at once without waiting again; held tiles still come from the device.
  for (const tile of [7, 8]) {
    const miss = await get(held, `${RUN}/data/f000/lift-2/${tile}`);
    expect(miss.status).toBe(404);
    expect(miss.headers.get(MISS_HEADER)).toBe('1');
  }
  expect(stall).toHaveBeenCalledTimes(2);
  const hit = await get(held, `${RUN}/data/f000/lift-2/5`);
  expect(hit.headers.get(DEVICE_HEADER)).toBe('1');
  expect(new Uint8Array(await hit.arrayBuffer())).toEqual(chunk(5));
  // After cooldown, a response whose headers arrive before 1.5 s keeps streaming its body past 1.5 s.
  clock += 30_001;
  let pushBody!: () => void;
  const streaming = new ReadableStream<Uint8Array>({ start(controller) { pushBody = () => { controller.enqueue(new TextEncoder().encode('streamed')); controller.close(); }; } });
  stall.mockImplementationOnce((input, init) => new Promise((resolve, reject) => {
    const signal = signalOf(input, init);
    const timer = setTimeout(() => resolve(new Response(streaming)), 500);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('aborted', 'AbortError')); }, { once: true });
  }));
  const bodyReq = get(held, `${RUN}/data/f000/lift-2/7`);
  await waitFor(() => expect(stall).toHaveBeenCalledTimes(3));
  await vi.advanceTimersByTimeAsync(500);
  const bodyRes = await bodyReq;
  await vi.advanceTimersByTimeAsync(2_000);
  pushBody();
  expect(await bodyRes.text()).toBe('streamed');
  // Once discovery answers from the network, a slow unheld tile waits past 1.5 s again.
  stall.mockResolvedValueOnce(Response.json(storedLatest));
  expect((await get(held, latestUrl)).headers.has(DEVICE_HEADER)).toBe(false);
  stall.mockImplementationOnce((input, init) => new Promise((resolve, reject) => {
    const signal = signalOf(input, init);
    const timer = setTimeout(() => resolve(new Response('slow-ok')), 4_000);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('aborted', 'AbortError')); }, { once: true });
  }));
  const slowOk = get(held, `${RUN}/data/f000/lift-2/7`);
  await waitFor(() => expect(stall).toHaveBeenCalledTimes(5));
  await vi.advanceTimersByTimeAsync(4_000);
  expect(await (await slowOk).text()).toBe('slow-ok');
  // Catalog answered from the device also enables the patience wait for its held runs.
  const heldCatalog = responder(stall, caches, () => clock);
  await heldCatalog.refresh();
  const cat = get(heldCatalog, `${API}/v1/catalog`);
  await waitFor(() => expect(stall).toHaveBeenCalledTimes(6));
  await vi.advanceTimersByTimeAsync(3_000);
  expect((await cat).headers.get(DEVICE_HEADER)).toBe('1');
  const unheldAfterCatalog = get(heldCatalog, `${RUN}/data/f000/lift-2/7`);
  await waitFor(() => expect(stall).toHaveBeenCalledTimes(7));
  await vi.advanceTimersByTimeAsync(1_500);
  expect((await unheldAfterCatalog).status).toBe(404);
});

it('keeps device-discovery patience across a service worker restart until live discovery answers', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const latestUrl = `${API}/v1/models/gfs/latest?expand=manifest`;
  const storedLatest = { pointer: { latestBuildId: 'build-a', retained: [{ buildId: 'build-a', expiresAt: new Date(EXPIRES).toISOString() }] }, manifest: { buildId: 'build-a', expiresAt: new Date(EXPIRES).toISOString() } };
  const caches = cacheStorage({ [buildCache('build-a')]: { [latestUrl]: JSON.stringify(storedLatest) } });
  const signalOf = (input: RequestInfo | URL, init?: RequestInit) => init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const stall = vi.fn<typeof fetch>((input, init) => new Promise((_resolve, reject) => {
    signalOf(input, init)?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
  }));
  // First worker instance falls back to device discovery.
  const first = responder(stall, caches);
  await first.refresh();
  const latest = get(first, latestUrl);
  await waitFor(() => expect(stall).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(3_000);
  expect((await latest).headers.get(DEVICE_HEADER)).toBe('1');
  // Fresh worker instance (simulating mobile idle termination) still applies 1.5 s patience + 30 s cooldown.
  const restarted = responder(stall, caches);
  const span = get(restarted, `${RUN}/data/f000/lift-2/5-7`);
  await waitFor(() => expect(stall).toHaveBeenCalledTimes(2));
  await vi.advanceTimersByTimeAsync(1_500);
  const reply = await span;
  expect(reply.status).toBe(404);
  expect(reply.headers.get(MISS_HEADER)).toBe('1');
  // Subsequent unheld tile answers immediately on cooldown without another fetch.
  expect((await get(restarted, `${RUN}/data/f000/lift-2/7`)).status).toBe(404);
  expect(stall).toHaveBeenCalledTimes(2);
  // Once live discovery succeeds, a subsequent restart no longer shortens slow unheld requests.
  const live = responder(async () => Response.json(storedLatest), caches);
  await live.refresh();
  expect((await get(live, latestUrl)).headers.has(DEVICE_HEADER)).toBe(false);
  const slowFetch = vi.fn<typeof fetch>((input, init) => new Promise((resolve, reject) => {
    const signal = signalOf(input, init);
    const timer = setTimeout(() => resolve(new Response('slow-live')), 4_000);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('aborted', 'AbortError')); }, { once: true });
  }));
  const afterLive = responder(slowFetch, caches);
  const slowReq = get(afterLive, `${RUN}/data/f000/lift-2/7`);
  await waitFor(() => expect(slowFetch).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(4_000);
  expect(await (await slowReq).text()).toBe('slow-live');
});

it('serves the stored part of a run still downloading to a model with no whole run, and never beside one', async () => {
  await db.put('packs', pack([build({ held: false })]));
  await db.put('meta', JSON.stringify({ models: [{ model: 'gfs' }] }), 'catalog');
  const held = responder(offline);
  expect((await heldBuilds(db)).latest.get('gfs')?.buildId).toBe('build-a');
  expect(new Uint8Array(await (await get(held, `${RUN}/data/f000/lift-2/5`)).arrayBuffer())).toEqual(chunk(5));
  // An hour not yet stored reads as the API's 404, and the catalog names the run.
  expect((await get(held, `${RUN}/data/f001/lift-2/5`)).status).toBe(404);
  expect(((await (await get(held, `${API}/v1/catalog`)).json()) as { models: Array<{ latestBuildId: string }> }).models[0]!.latestBuildId).toBe('build-a');
  // A whole run of the model is served alone: the refresh downloading beside it waits until it is whole.
  await db.put('packs', pack([build(), build({ buildId: 'build-b', cycle: '2026-12-03T18:00:00.000Z', held: false })]));
  const state = await heldBuilds(db);
  expect([...state.builds.keys()]).toEqual(['build-a']);
  expect(state.latest.get('gfs')?.buildId).toBe('build-a');
  // Of two runs begun, the first is served, which has stored more, and both answer for their chunks; an expired one is no run.
  await db.put('packs', pack([build({ buildId: 'build-c', cycle: '2026-12-03T06:00:00.000Z', held: false, throughMs: 1 }), build({ held: false }), build({ buildId: 'build-b', cycle: '2026-12-03T18:00:00.000Z', held: false })]));
  const begun = await heldBuilds(db);
  expect([...begun.builds.keys()]).toEqual(['build-a', 'build-b']);
  expect(begun.latest.get('gfs')?.buildId).toBe('build-a');
  // A slow network is waited for longer while the run served is one still downloading, and the stored catalog answers before the app gives up.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const slow = (ms: number) => responder((async (_input: RequestInfo | URL, init?: RequestInit) => { await new Promise((resolve, reject) => { setTimeout(resolve, ms); init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); }); return Response.json({ models: [] }); }) as typeof fetch);
  const near = slow(8_000), far = slow(60_000);
  // The registry is read before the clock is moved: the requests then start their waits at once.
  await near.refresh(); await far.refresh();
  const waited = get(near, `${API}/v1/catalog`), given = get(far, `${API}/v1/catalog`);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await (await waited).json()).toEqual({ models: [] });
  expect(((await (await given).json()) as { models: Array<{ latestBuildId: string }> }).models[0]!.latestBuildId).toBe('build-a');
  // The long wait is paid once: the next request is answered from the device at once.
  expect(((await (await get(far, `${API}/v1/catalog`)).json()) as { models: Array<{ latestBuildId: string }> }).models[0]!.latestBuildId).toBe('build-a');
});

it('answers a stored launch forecast through the app client offline, under the run expiry the device moved', async () => {
  const published = fixtureBuild({}, API), { manifest } = published, now = Date.parse(manifest.expiresAt) + 3_600_000;
  // The device keeps the run to its last stored hour, which is never the API's expiry and may outlast it.
  const kept = build({ buildId: manifest.buildId, cycle: manifest.cycle, throughMs: Date.parse(manifest.expiresAt) + 86_400_000 });
  await db.put('packs', pack([kept]));
  const latestUrl = `${API}/v1/models/gfs/latest?expand=manifest`, launch = { lat: 45.5, lon: 6.5 };
  const frames = manifest.frames.slice(0, 2).map(frame => frame.id), layers = ['usable-lift-agl', 'precip-rate'] as const;
  const sampleUrl = `${API}/v1/models/gfs/runs/${manifest.buildId}/sample?lat=${launch.lat}&lon=${launch.lon}&frame=${frames.join(',')}&layers=${layers.join(',')}`;
  await writePoint(db, manifest.buildId, 'sample', launch, fixturePointSample(published, sampleUrl));
  const held = responder(offline, cacheStorage({ [buildCache(manifest.buildId)]: { [latestUrl]: JSON.stringify(fixtureLatest(manifest, API)) } }), () => now);
  const client = new ApiClient({ baseUrl: API, now: () => now, fetchImpl: async (input, init) => { const request = new Request(input, init); return held.respond(request, new URL(request.url)); } });
  const pinned = await client.latest('gfs');
  expect(pinned.manifest.expiresAt).not.toBe(manifest.expiresAt);
  expect((await client.sample(pinned, { ...launch, frames, layers })).frames.map(frame => frame.id)).toEqual(frames);
});

it.each(['online', 'offline', 'outside-domain'])('keeps a saved profile missing only visibility (%s)', async mode => {
  const pinned = fixtureProfileBuild({ frameHours: [1, 2] }), { buildId, cycle } = pinned.manifest;
  const now = () => Date.parse(cycle);
  await db.put('packs', pack([build({ buildId, cycle, throughMs: now() + 7_200_000 })]));
  const launch = { lat: 45.5, lon: 6.5 }, frames = ['f001', 'f002'];
  const url = `${API}/v1/models/gfs/runs/${buildId}/profile?lat=${launch.lat}&lon=${launch.lon}&frame=${frames.join(',')}&layers=storm-level`;
  const saved = fixtureProfileResponse(pinned, url);
  const outside = mode === 'outside-domain';
  if (outside) {
    saved.cell = null;
    for (const frame of saved.frames) {
      frame.profile = { status: 'outside-domain', modelTerrainM: null, surfacePressureHpa: null, levels: [] };
      frame.layers['storm-level'] = { ...frame.layers['storm-level'], status: 'outside-domain', value: null };
    }
  } else {
    saved.frames[0]!.layers['storm-level'].value = 2;
    saved.frames[1]!.layers.visibility = { ...saved.frames[1]!.layers['storm-level'], value: 0 };
  }
  await writePoint(db, buildId, 'profile', launch, saved);
  const network = vi.fn<typeof fetch>(mode === 'online' ? async () => Response.json(fixtureProfileResponse(pinned, `${url},visibility`)) : offline);
  const held = responder(network, cacheStorage(), now);
  const client = new ApiClient({ baseUrl: API, now, fetchImpl: async (input, init) => { const request = new Request(input, init); return held.respond(request, new URL(request.url)); } });
  const read = await client.profile(pinned, { ...launch, frames, layers: ['storm-level', 'visibility'] });
  expect(network).not.toHaveBeenCalled();
  const visibility = { status: outside ? 'outside-domain' : 'unavailable', value: null, support: 0, interpolated: false, surfaceId: 'gfs-native' };
  expect(read).toEqual({ ...saved, frames: saved.frames.map(frame => ({ ...frame, layers: { visibility, ...frame.layers } })) });
  if (mode === 'offline') {
    expect((await get(held, `${url},visibility,precip-rate`)).status).toBe(404);
    await writePoint(db, buildId, 'sample', launch, fixturePointSample(pinned, url));
    expect((await get(held, `${url.replace('/profile', '/sample')},visibility`)).status).toBe(404);
  }
});

it('upgrades a legacy held route pack to live version 2 online and falls back to legacy offline or after server eviction', async () => {
  const url = `${RUN}/route-pack?bbox=0%2C0%2C1%2C1`;
  const caches = cacheStorage({ [buildCache('build-a')]: { [url]: 'legacy' } });
  const live = vi.fn<typeof fetch>(async () => new Response('live-v2'));
  expect(await (await get(responder(live, caches), `${url}&version=2`)).text()).toBe('live-v2');
  expect(live).toHaveBeenCalledOnce();
  for (const fallback of [offline, (async () => new Response('gone', { status: 404 })) as typeof fetch, (async () => new Response('down', { status: 503 })) as typeof fetch]) {
    expect(await (await get(responder(fallback, caches), `${url}&version=2`)).text()).toBe('legacy');
  }
  const exact = vi.fn(offline);
  const both = cacheStorage({ [buildCache('build-a')]: { [url]: 'legacy', [`${url}&version=2`]: 'native' } });
  expect(await (await get(responder(exact, both), `${url}&version=2`)).text()).toBe('native');
  expect(exact).not.toHaveBeenCalled();
});

it('opens the exact retained run from an older held latest response and verifies model and expiry', async () => {
  const cached = fixtureLatest(fixtureBuild().manifest), id = cached.manifest!.buildId;
  await db.put('packs', pack([build({ buildId: id })]));
  const url = `${API}/v1/models/gfs/runs/${id}`, wrongModel = `${API}/v1/models/icon-eu/runs/${id}`;
  const stores = cacheStorage({ [buildCache(id)]: { [`${API}/v1/models/gfs/latest?expand=manifest`]: JSON.stringify(cached) } });
  const held = responder(offline, stores);
  expect(held.handles(new URL(url))).toBe(true);
  const res = await get(held, url);
  expect(res.headers.get(DEVICE_HEADER)).toBe('1');
  const manifest = await res.json() as { buildId: string; expiresAt: string };
  expect(manifest.buildId).toBe(id);
  expect(Date.parse(manifest.expiresAt)).toBe(EXPIRES + 3_600_000);
  expect(held.handles(new URL(wrongModel))).toBe(false);
  await expect(get(held, wrongModel)).rejects.toThrow('Failed to fetch');
  const expired = responder(offline, stores, () => EXPIRES + 3_600_001);
  await expect(get(expired, url)).rejects.toThrow('Failed to fetch');
  expect(expired.handles(new URL(url))).toBe(false);
  await expect(get(held, `${API}/v1/models/gfs/runs/missing`)).rejects.toThrow('Failed to fetch');
});

it('never substitutes tiles or route packs across builds on offline, 503, or timeout misses (#542)', async () => {
  const now = Date.now();
  const b00 = build({ buildId: 'build-00z', cycle: '2026-12-03T00:00:00.000Z', throughMs: now + 86_400_000 });
  const b12 = build({ buildId: 'build-12z', cycle: '2026-12-03T12:00:00.000Z', throughMs: now + 86_400_000 });
  const b12b = build({ buildId: 'build-12z-b', cycle: '2026-12-03T12:00:00.000Z', throughMs: now + 86_400_000 });
  const launchA = { ...pack([b00], 'site:a'), bounds: [6, 45, 6.5, 45.5] as Pack['bounds'], whole: true };
  const launchB = { ...pack([b00], 'site:b'), bounds: [7, 45, 7.5, 45.5] as Pack['bounds'], whole: true };
  const route = { ...pack([b12], 'route'), bounds: [8, 46, 9, 47] as Pack['bounds'], whole: true };
  const rerun = { ...pack([b12b], 'rerun'), bounds: [9, 46, 10, 47] as Pack['bounds'], whole: true };
  await db.clear('packs');
  for (const item of [launchA, launchB, route, rerun]) await db.put('packs', item);
  const served = servedBuilds([launchA, launchB, route], now);
  expect(served.get('gfs')).toBe('build-00z');
  expect(packCoverage(launchA, served, now)).toEqual(launchA.bounds);
  expect(packCoverage(route, served, now)).toBeNull();
  expect(packCoverage(route, served, now, 'gfs')).toBeNull();
  expect(packCoverage({ ...route, builds: [] }, served, now)).toBeNull();
  // Store 00Z f015 (15:00Z valid), 12Z f003 (15:00Z valid) on a different tile, and same-cycle 12Z-b f003.
  await writeTiles(db, 'build-00z', 'f015', 'lift-2', 20, new Uint8Array([...chunk(20), ...chunk(21)]), 64);
  await writeTiles(db, 'build-12z', 'f003', 'lift-2', 1, chunk(11), 64);
  await writeTiles(db, 'build-12z-b', 'f003', 'lift-2', 20, new Uint8Array([...chunk(30), ...chunk(31)]), 64);
  const tile12Miss = `${API}/v1/models/gfs/runs/build-12z/data/f003/lift-2/20-21`;
  const tile12Hit = `${API}/v1/models/gfs/runs/build-12z/data/f003/lift-2/1`;
  const tile00Miss = `${API}/v1/models/gfs/runs/build-00z/data/f015/lift-2/1`;
  const rp00Day1 = `${API}/v1/models/gfs/runs/build-00z/route-pack?block=1,2&day=1&version=2`;
  const rp12Day0 = `${API}/v1/models/gfs/runs/build-12z/route-pack?block=1,2&day=0&version=2`;
  const rp12bDay0 = `${API}/v1/models/gfs/runs/build-12z-b/route-pack?block=1,2&day=0&version=2`;
  const rpCaches = cacheStorage({
    [buildCache('build-00z')]: { [rp00Day1]: 'route-pack-00z-day1' },
    [buildCache('build-12z-b')]: { [rp12bDay0]: 'route-pack-12z-b-day0' }
  });
  // Same-build tiles and route-packs continue to serve offline.
  expect(new Uint8Array(await (await get(responder(offline, rpCaches, () => now), tile12Hit)).arrayBuffer())).toEqual(chunk(11));
  expect(await (await get(responder(offline, rpCaches, () => now), rp00Day1)).text()).toBe('route-pack-00z-day1');
  // Offline misses on pinned 12Z (or 00Z) return deviceMiss 404, never another build's or same-cycle rerun's bytes.
  for (const url of [tile12Miss, tile00Miss, rp12Day0]) {
    const res = await get(responder(offline, rpCaches, () => now), url);
    expect(res.status).toBe(404);
    expect(res.headers.get(MISS_HEADER)).toBe('1');
  }
  // 503 responses propagate as 503 rather than substituting 00Z or 12Z-b bytes.
  const down503: typeof fetch = async () => new Response('down', { status: 503 });
  for (const url of [tile12Miss, rp12Day0]) {
    const res = await get(responder(down503, rpCaches, () => now), url);
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('down');
  }
  // Online 200 OK from the API still serves normally.
  const live: typeof fetch = async () => new Response('live-12z');
  expect(await (await get(responder(live, rpCaches, () => now), tile12Miss)).text()).toBe('live-12z');
  expect(await (await get(responder(live, rpCaches, () => now), rp12Day0)).text()).toBe('live-12z');
  // Network timeout/abort never substitutes another build's bytes: fetch rejection yields deviceMiss 404, caller abort rethrows.
  const timedOut: typeof fetch = async () => { throw new DOMException('timeout', 'TimeoutError'); };
  for (const url of [tile12Miss, rp12Day0]) {
    const res = await get(responder(timedOut, rpCaches, () => now), url);
    expect(res.status).toBe(404);
    expect(res.headers.get(MISS_HEADER)).toBe('1');
  }
  const abort = new AbortController();
  const fetchStalled = vi.fn<typeof fetch>(async (input, init) => new Promise((_resolve, reject) => {
    const signal = init?.signal ?? (input as Request).signal;
    if (signal.aborted) { reject(new DOMException('aborted', 'AbortError')); return; }
    signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
  }));
  const stalled = responder(fetchStalled, rpCaches, () => now);
  const pending = stalled.respond(new Request(tile12Miss, { signal: abort.signal }), new URL(tile12Miss));
  await waitFor(() => expect(fetchStalled).toHaveBeenCalled());
  abort.abort();
  await expect(pending).rejects.toThrow('aborted');
});

it('reselects a live held build for catalog and latest when the served majority run expires (#597)', async () => {
  const base = Date.UTC(2026, 11, 3, 12, 0, 0);
  let clock = base;
  const b00 = build({ buildId: 'build-00z', cycle: '2026-12-03T00:00:00.000Z', throughMs: base + 3_600_000 });
  const b12 = build({ buildId: 'build-12z', cycle: '2026-12-03T12:00:00.000Z', throughMs: base + 12 * 3_600_000 });
  const icon = build({ model: 'icon-eu', buildId: 'icon-00z', cycle: '2026-12-03T00:00:00.000Z', throughMs: base + 3_600_000 });
  await db.clear('packs');
  await db.put('packs', pack([b00, icon], 'site-a'));
  await db.put('packs', pack([b00], 'site-b'));
  await db.put('packs', pack([b12], 'site-c'));
  await db.put('meta', JSON.stringify({ deploymentId: 'd', models: [{ model: 'gfs', label: 'GFS' }, { model: 'icon-eu', label: 'ICON-EU' }] }), 'catalog');

  const latestUrl = `${API}/v1/models/gfs/latest?expand=manifest`;
  const catalogUrl = `${API}/v1/catalog`;
  const latestBody = (id: string) => JSON.stringify({
    pointer: { latestBuildId: id, retained: [{ buildId: id, expiresAt: '2026-12-03T12:00:00.000Z' }] },
    manifest: { buildId: id, expiresAt: '2026-12-03T12:00:00.000Z' }
  });
  const caches = cacheStorage({
    [buildCache('build-00z')]: { [latestUrl]: latestBody('build-00z') },
    [buildCache('build-12z')]: { [latestUrl]: latestBody('build-12z') }
  });

  let packReads = 0;
  const getAll = IDBObjectStore.prototype.getAll;
  vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(function (this: IDBObjectStore, ...args) {
    if (this.name === 'packs') packReads++;
    return getAll.apply(this, args);
  });
  const held = createHeldResponder({ store: async () => db, caches, fetch: offline, now: () => clock });

  // Initially 00Z is served because two packs hold it vs one pack holding 12Z.
  const catBefore = await (await get(held, catalogUrl)).json() as { models: Array<{ model: string; latestBuildId: string; cycle: string; expiresAt: string }> };
  expect(catBefore.models.map(m => [m.model, m.latestBuildId])).toEqual([['gfs', 'build-00z'], ['icon-eu', 'icon-00z']]);
  const latestBefore = await (await get(held, latestUrl)).json() as { manifest: { buildId: string; expiresAt: string } };
  expect(latestBefore.manifest.buildId).toBe('build-00z');
  expect(held.handles(new URL(catalogUrl))).toBe(true);
  expect(held.handles(new URL(latestUrl))).toBe(true);
  expect(held.handles(new URL(`${API}/v1/models/icon-eu/latest?expand=manifest`))).toBe(true);
  expect(packReads).toBe(1);

  // Advance clock just before 00Z keptUntil (throughMs + 1 h): still serves 00Z without extra IDB reads.
  clock = b00.throughMs + 3_600_000 - 1;
  expect(held.handles(new URL(latestUrl))).toBe(true);
  expect(packReads).toBe(1);

  // Advance clock past 00Z keptUntil while 12Z remains live (no refresh() call).
  clock = b00.throughMs + 3_600_000;
  expect(held.handles(new URL(catalogUrl))).toBe(true);
  expect(held.handles(new URL(latestUrl))).toBe(true);
  expect(held.handles(new URL(`${API}/v1/models/icon-eu/latest?expand=manifest`))).toBe(false);
  expect(held.handles(new URL(`${API}/v1/models/gfs/runs/build-00z/data-layout`))).toBe(false);
  expect(held.handles(new URL(`${API}/v1/models/gfs/runs/build-12z/data-layout`))).toBe(true);

  const catAfter = await (await get(held, catalogUrl)).json() as { models: Array<{ model: string; latestBuildId: string; cycle: string; expiresAt: string }> };
  expect(catAfter.models).toEqual([
    { model: 'gfs', label: 'GFS', available: true, latestBuildId: 'build-12z', cycle: b12.cycle, expiresAt: new Date(b12.throughMs + 3_600_000).toISOString() }
  ]);
  const latestAfter = await (await get(held, latestUrl)).json() as { pointer: { retained: Array<{ buildId: string; expiresAt: string }> }; manifest: { buildId: string; expiresAt: string } };
  expect(latestAfter.manifest.buildId).toBe('build-12z');
  expect(latestAfter.manifest.expiresAt).toBe(new Date(b12.throughMs + 3_600_000).toISOString());
  expect(latestAfter.pointer.retained[0]?.expiresAt).toBe(new Date(b12.throughMs + 3_600_000).toISOString());
  // Reselection happens in memory with zero extra IDB pack reads.
  expect(packReads).toBe(1);

  // Advance clock past 12Z keptUntil: no live runs remain.
  clock = b12.throughMs + 3_600_000;
  expect(held.handles(new URL(catalogUrl))).toBe(false);
  expect(held.handles(new URL(latestUrl))).toBe(false);
  expect(held.handles(new URL(`${API}/v1/models/gfs/runs/build-12z/data-layout`))).toBe(false);
  await expect(get(held, latestUrl)).rejects.toThrow('Failed to fetch');
});

it('falls back to stored catalog and latest on truncated, invalid, or stalled 200 JSON bodies (#598)', async () => {
  const latestUrl = `${API}/v1/models/gfs/latest?expand=manifest`, catalogUrl = `${API}/v1/catalog`;
  const stored = (expiresAt: string) => ({ pointer: { latestBuildId: 'build-a', retained: [{ buildId: 'build-a', expiresAt }] }, manifest: { buildId: 'build-a', expiresAt } });
  const caches = cacheStorage({ [buildCache('build-a')]: { [latestUrl]: JSON.stringify(stored('2026-12-03T12:00:00.000Z')) } });
  const heldLatest = stored(new Date(EXPIRES + 3_600_000).toISOString());
  await db.put('meta', JSON.stringify({ deploymentId: 'd', models: [{ model: 'gfs', label: 'GFS' }] }), 'catalog');

  const encoder = new TextEncoder();
  const brokenBodies: Array<() => Response> = [
    () => new Response('{"models":[{"model":"gfs"', { status: 200, headers: { 'content-type': 'application/json' } }),
    () => new Response('<html>captive portal</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    () => new Response('null', { status: 200, headers: { 'content-type': 'application/json' } }),
    () => new Response(JSON.stringify({ payload: 'x'.repeat(1024 * 1024) })),
    () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }),
    () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('{"models":'));
        controller.error(new TypeError('connection reset'));
      }
    }), { status: 200 })
  ];
  for (const makeResponse of brokenBodies) {
    for (const url of [catalogUrl, latestUrl]) {
      const res = await get(responder(async () => makeResponse(), caches), url);
      expect(res.headers.get(DEVICE_HEADER)).toBe('1');
      if (url === latestUrl) expect(await res.json()).toEqual(heldLatest);
      else expect(((await res.json()) as { models: Array<{ latestBuildId: string }> }).models[0]!.latestBuildId).toBe('build-a');
    }
  }

  // Headers arrive immediately, then the body stream stalls past DISCOVERY_WAIT_MS: cancels stream and serves stored().
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let cancelled = 0;
  const stalledFetch = vi.fn<typeof fetch>(async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(encoder.encode('{"models":')); },
    cancel() { cancelled++; }
  }), { status: 200, headers: { 'content-type': 'application/json' } }));
  const held = responder(stalledFetch, caches);
  await held.refresh();
  const pendingCatalog = get(held, catalogUrl);
  await waitFor(() => expect(stalledFetch).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(3_000);
  const resCatalog = await pendingCatalog;
  expect(resCatalog.headers.get(DEVICE_HEADER)).toBe('1');
  expect(((await resCatalog.json()) as { models: Array<{ latestBuildId: string }> }).models[0]!.latestBuildId).toBe('build-a');
  expect(cancelled).toBe(1);

  const pendingLatest = get(held, latestUrl);
  await waitFor(() => expect(stalledFetch).toHaveBeenCalledTimes(2));
  await vi.advanceTimersByTimeAsync(3_000);
  const resLatest = await pendingLatest;
  expect(resLatest.headers.get(DEVICE_HEADER)).toBe('1');
  expect(await resLatest.json()).toEqual(heldLatest);
  expect(cancelled).toBe(2);

  // Valid 200 JSON passes through with its headers (stripping content-encoding / content-length after buffering).
  const valid = await get(responder(async () => new Response('{"live":true}', {
    status: 200,
    headers: { 'content-type': 'application/json', 'etag': '"v1"', 'content-encoding': 'gzip', 'content-length': '999' }
  }), caches), latestUrl);
  expect(valid.headers.has(DEVICE_HEADER)).toBe(false);
  expect(valid.headers.get('etag')).toBe('"v1"');
  expect(valid.headers.get('content-encoding')).toBeNull();
  expect(valid.headers.get('content-length')).toBeNull();
  expect(await valid.json()).toEqual({ live: true });
});

it('falls back to stored() on HTTP 429 and honours Retry-After backoff (#598)', async () => {
  const latestUrl = `${API}/v1/models/gfs/latest?expand=manifest`, catalogUrl = `${API}/v1/catalog`;
  const caches = cacheStorage({ [buildCache('build-a')]: { [latestUrl]: JSON.stringify({ pointer: { latestBuildId: 'build-a', retained: [{ buildId: 'build-a', expiresAt: '2026-12-03T12:00:00.000Z' }] }, manifest: { buildId: 'build-a', expiresAt: '2026-12-03T12:00:00.000Z' } }) } });
  await db.put('meta', JSON.stringify({ deploymentId: 'd', models: [{ model: 'gfs', label: 'GFS' }] }), 'catalog');

  // Numeric Retry-After > NETWORK_DOWN_MS (60 s): falls back to stored() and suppresses fetch for the full 60 s.
  let clock = Date.UTC(2026, 11, 3, 12, 0, 0);
  const fetchLong = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('slow down', { status: 429, headers: { 'retry-after': '60' } }))
    .mockResolvedValueOnce(new Response('{"live":true}', { status: 200 }));
  const heldLong = responder(fetchLong, caches, () => clock);
  expect((await get(heldLong, catalogUrl)).headers.get(DEVICE_HEADER)).toBe('1');
  expect(fetchLong).toHaveBeenCalledTimes(1);
  clock += 30_000;
  expect((await get(heldLong, latestUrl)).headers.get(DEVICE_HEADER)).toBe('1');
  expect(fetchLong).toHaveBeenCalledTimes(1);
  clock += 29_999;
  expect((await get(heldLong, latestUrl)).headers.get(DEVICE_HEADER)).toBe('1');
  expect(fetchLong).toHaveBeenCalledTimes(1);
  clock += 1;
  const recovered = await get(heldLong, latestUrl);
  expect(recovered.headers.has(DEVICE_HEADER)).toBe(false);
  expect(await recovered.json()).toEqual({ live: true });
  expect(fetchLong).toHaveBeenCalledTimes(2);

  // Numeric Retry-After < NETWORK_DOWN_MS (5 s) and HTTP-date Retry-After: honours exact advertised delay.
  const fetchShort = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '5' } }))
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': new Date(clock + 12_000).toUTCString() } }))
    .mockResolvedValueOnce(new Response('{"ok":1}', { status: 200 }));
  const heldShort = responder(fetchShort, caches, () => clock);
  expect((await get(heldShort, latestUrl)).headers.get(DEVICE_HEADER)).toBe('1');
  clock += 4_999;
  expect((await get(heldShort, latestUrl)).headers.get(DEVICE_HEADER)).toBe('1');
  expect(fetchShort).toHaveBeenCalledTimes(1);
  clock += 1;
  expect((await get(heldShort, latestUrl)).headers.get(DEVICE_HEADER)).toBe('1');
  expect(fetchShort).toHaveBeenCalledTimes(2);
  clock += 6_999;
  expect((await get(heldShort, latestUrl)).headers.get(DEVICE_HEADER)).toBe('1');
  expect(fetchShort).toHaveBeenCalledTimes(2);
  clock += 1;
  expect(await (await get(heldShort, latestUrl)).json()).toEqual({ ok: 1 });
  expect(fetchShort).toHaveBeenCalledTimes(3);

  // 429 without Retry-After defaults to NETWORK_DOWN_MS (30 s).
  const fetchDefault = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(new Response('{"ok":2}', { status: 200 }));
  const heldDefault = responder(fetchDefault, caches, () => clock);
  expect((await get(heldDefault, catalogUrl)).headers.get(DEVICE_HEADER)).toBe('1');
  clock += 29_999;
  expect((await get(heldDefault, catalogUrl)).headers.get(DEVICE_HEADER)).toBe('1');
  expect(fetchDefault).toHaveBeenCalledTimes(1);
  clock += 1;
  expect(await (await get(heldDefault, catalogUrl)).json()).toEqual({ ok: 2 });
  expect(fetchDefault).toHaveBeenCalledTimes(2);
});

it('preserves caller AbortSignal, 400/404/410 client errors, and unbuffered binary streams (#598)', async () => {
  const latestUrl = `${API}/v1/models/gfs/latest?expand=manifest`, catalogUrl = `${API}/v1/catalog`;
  const caches = cacheStorage({ [buildCache('build-a')]: { [latestUrl]: JSON.stringify({ pointer: { latestBuildId: 'build-a', retained: [{ buildId: 'build-a', expiresAt: '2026-12-03T12:00:00.000Z' }] }, manifest: { buildId: 'build-a', expiresAt: '2026-12-03T12:00:00.000Z' } }) } });
  await db.put('meta', JSON.stringify({ deploymentId: 'd', models: [{ model: 'gfs', label: 'GFS' }] }), 'catalog');

  // Genuine 400, 404, 410 client errors propagate untouched.
  for (const status of [400, 404, 410]) {
    for (const url of [catalogUrl, latestUrl]) {
      const res = await get(responder(async () => new Response(`err-${status}`, { status }), caches), url);
      expect(res.status).toBe(status);
      expect(res.headers.has(DEVICE_HEADER)).toBe(false);
      expect(await res.text()).toBe(`err-${status}`);
    }
  }

  // Caller abort during body read cancels the stream, rethrows, and does not mark the host down.
  const encoder = new TextEncoder();
  let streamCancelled = false;
  const bodyFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) { controller.enqueue(encoder.encode('{"partial":')); },
      cancel() { streamCancelled = true; }
    }), { status: 200 }))
    .mockResolvedValueOnce(new Response('{"live":true}', { status: 200 }));
  const held = responder(bodyFetch, caches);
  await held.refresh();
  const abort = new AbortController();
  const pending = held.respond(new Request(latestUrl, { signal: abort.signal }), new URL(latestUrl));
  await waitFor(() => expect(bodyFetch).toHaveBeenCalledTimes(1));
  abort.abort(new DOMException('caller cancelled', 'AbortError'));
  await expect(pending).rejects.toThrow('caller cancelled');
  expect(streamCancelled).toBe(true);
  // Host was not marked down by caller abort.
  expect(await (await get(held, latestUrl)).json()).toEqual({ live: true });
  expect(bodyFetch).toHaveBeenCalledTimes(2);

  // Pre-aborted caller signal rejects without calling fetch or returning stored().
  const preAbort = new AbortController();
  preAbort.abort(new DOMException('already aborted', 'AbortError'));
  const neverCalled = vi.fn<typeof fetch>();
  await expect(responder(neverCalled, caches).respond(new Request(catalogUrl, { signal: preAbort.signal }), new URL(catalogUrl))).rejects.toThrow('already aborted');
  expect(neverCalled).not.toHaveBeenCalled();

  // Binary terrain tiles over a held tile return their stream unbuffered as soon as headers resolve.
  const dem = (z: number, x: number, y: number) => DEM_TILES[0]!.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
  let releaseChunk!: () => void;
  const demStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
      releaseChunk = () => { controller.enqueue(new Uint8Array([4, 5])); controller.close(); };
    }
  });
  const demHeld = responder(async () => new Response(demStream, { status: 200, headers: { 'content-type': 'image/png' } }), cacheStorage({ 'av-assets-v1': { [dem(10, 1, 2)]: 'stored' } }));
  const demRes = await demHeld.asset(new Request(dem(12, 4, 8)));
  expect(demRes.status).toBe(200);
  // Response resolved before the stream closed; closing it now yields all bytes.
  releaseChunk();
  expect(new Uint8Array(await demRes.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
});

it('keeps an active 429 Retry-After cooldown intact across concurrent 503, network error, or shorter 429', async () => {
  const latestUrl = `${API}/v1/models/gfs/latest?expand=manifest`, catalogUrl = `${API}/v1/catalog`;
  const caches = cacheStorage({ [buildCache('build-a')]: { [latestUrl]: JSON.stringify({ pointer: { latestBuildId: 'build-a', retained: [{ buildId: 'build-a', expiresAt: '2026-12-03T12:00:00.000Z' }] }, manifest: { buildId: 'build-a', expiresAt: '2026-12-03T12:00:00.000Z' } }) } });
  await db.put('meta', JSON.stringify({ deploymentId: 'd', models: [{ model: 'gfs', label: 'GFS' }] }), 'catalog');

  for (const settleInFlight of [
    (resolve: (res: Response) => void) => resolve(new Response('unavailable', { status: 503 })),
    (_resolve: (res: Response) => void, reject: (err: unknown) => void) => reject(new TypeError('Failed to fetch')),
    (resolve: (res: Response) => void) => resolve(new Response('rate limited', { status: 429 }))
  ]) {
    let clock = Date.UTC(2026, 11, 3, 12, 0, 0);
    let resolveFirst!: (res: Response) => void;
    let rejectFirst!: (err: unknown) => void;
    const fetchConcurrent = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => new Promise((resolve, reject) => { resolveFirst = resolve; rejectFirst = reject; }))
      .mockResolvedValueOnce(new Response('rate limited', { status: 429, headers: { 'retry-after': '60' } }))
      .mockResolvedValueOnce(new Response('{"live":true}', { status: 200 }));

    const held = responder(fetchConcurrent, caches, () => clock);
    await held.refresh();
    const inFlight = get(held, catalogUrl);
    await waitFor(() => expect(fetchConcurrent).toHaveBeenCalledTimes(1));

    // Second concurrent request gets 429 Retry-After: 60 before the first settles.
    expect((await get(held, latestUrl)).headers.get(DEVICE_HEADER)).toBe('1');
    expect(fetchConcurrent).toHaveBeenCalledTimes(2);

    settleInFlight(resolveFirst, rejectFirst);
    expect((await inFlight).headers.get(DEVICE_HEADER)).toBe('1');

    // Cooldown must still suppress network calls past NETWORK_DOWN_MS (30 s) up to the full 60 s.
    clock += 45_000;
    expect((await get(held, latestUrl)).headers.get(DEVICE_HEADER)).toBe('1');
    expect(fetchConcurrent).toHaveBeenCalledTimes(2);

    clock += 15_000;
    expect(await (await get(held, latestUrl)).json()).toEqual({ live: true });
    expect(fetchConcurrent).toHaveBeenCalledTimes(3);
  }
});

it('tags all offline-pack responses (tiles, stored points, cached build files, legacy route-pack) with DEVICE_HEADER', async () => {
  const storedSample = { frames: [{ id: 'f000', layers: { 'usable-lift-agl': 1 } }] };
  await writePoint(db, 'build-a', 'sample', { lat: 40, lon: -100 }, storedSample);
  const caches = cacheStorage({
    [buildCache('build-a')]: {
      [`${RUN}/data/f000`]: '{"frame":"f000"}',
      [`${RUN}/route-pack`]: '{"legacy":true}'
    }
  });
  const held = responder(offline, caches);
  const tile = await get(held, `${RUN}/data/f000/lift-2/5`);
  const point = await get(held, `${RUN}/sample?lat=40&lon=-100&frame=f000&layers=usable-lift-agl`);
  const cachedBuild = await get(held, `${RUN}/data/f000`);
  const legacyPack = await get(held, `${RUN}/route-pack?version=2`);
  for (const res of [tile, point, cachedBuild, legacyPack]) {
    expect(res.status).toBe(200);
    expect(res.headers.get(DEVICE_HEADER)).toBe('1');
  }
  // A live network response for a legacy route-pack does not carry DEVICE_HEADER.
  const online = responder(async () => new Response('{"live":true}', { headers: { 'content-type': 'application/json' } }), caches);
  const livePack = await get(online, `${RUN}/route-pack?version=2`);
  expect(livePack.status).toBe(200);
  expect(livePack.headers.has(DEVICE_HEADER)).toBe(false);
});

it('inflates deflate-raw cached route packs (v2 and legacy fallback) and passes uncompressed entries through (#1692)', async () => {
  const raw = new Uint8Array(2048);
  for (let i = 0; i < raw.length; i++) raw[i] = i % 17;
  const deflated = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  expect(deflated.byteLength).toBeLessThan(raw.byteLength);

  const v2Url = `${RUN}/route-pack?block=1%2C2&day=0&version=2`;
  // The client and downloader use literal commas. Older cache keys may have URL-encoded ones.
  const legacyCompressedUrl = `${RUN}/route-pack?block=3,4&day=0`;
  const encoded = `${RUN}/route-pack?block=7%2C8&day=0`;
  const legacyPlainUrl = `${RUN}/route-pack?block=5%2C6&day=0&version=2`;
  const entries = new Map<string, Response>([
    [v2Url, new Response(deflated, { headers: { 'content-type': 'application/octet-stream', 'x-av-enc': 'deflate-raw' } })],
    [legacyCompressedUrl, new Response(deflated, { headers: { 'content-type': 'application/octet-stream', 'x-av-enc': 'deflate-raw' } })],
    [encoded, new Response(raw)],
    [legacyPlainUrl, new Response(raw, { headers: { 'content-type': 'application/octet-stream' } })]
  ]);
  const caches = {
    open: async (name: string) => ({
      keys: async () => name === buildCache('build-a') ? [...entries.keys()].map(url => ({ url })) : [],
      match: async (url: string) => name === buildCache('build-a') ? entries.get(url)?.clone() : undefined
    }) as unknown as Cache,
    keys: async () => [buildCache('build-a')],
    delete: async () => true
  };
  const held = responder(offline, caches);

  // v2 compressed cache hit inflates to exact raw bytes with DEVICE_HEADER and no x-av-enc / content-encoding.
  const v2Res = await get(held, v2Url);
  expect(v2Res.status).toBe(200);
  expect(v2Res.headers.get(DEVICE_HEADER)).toBe('1');
  expect(v2Res.headers.get('content-type')).toBe('application/octet-stream');
  expect(v2Res.headers.get('x-av-enc')).toBeNull();
  expect(v2Res.headers.get('content-encoding')).toBeNull();
  expect(new Uint8Array(await v2Res.arrayBuffer())).toEqual(raw);

  // v2 request falling back to a compressed legacy key also inflates transparently offline.
  const legacyFallbackRes = await get(held, `${legacyCompressedUrl}&version=2`);
  expect(legacyFallbackRes.status).toBe(200);
  expect(legacyFallbackRes.headers.get(DEVICE_HEADER)).toBe('1');
  expect(legacyFallbackRes.headers.get('x-av-enc')).toBeNull();
  expect(new Uint8Array(await legacyFallbackRes.arrayBuffer())).toEqual(raw);
  const encodedFallback = await get(held, `${RUN}/route-pack?block=7,8&day=0&version=2`);
  expect(new Uint8Array(await encodedFallback.arrayBuffer())).toEqual(raw);

  // Legacy uncompressed route-pack entry passes through unchanged.
  const plainRes = await get(held, legacyPlainUrl);
  expect(plainRes.status).toBe(200);
  expect(plainRes.headers.get(DEVICE_HEADER)).toBe('1');
  expect(new Uint8Array(await plainRes.arrayBuffer())).toEqual(raw);
});

it('preserves literal and percent-escaped legacy route-pack keys with exact priority, online upgrade, cancellation, and isolation (#1622)', async () => {
  const literal = `${RUN}/route-pack?block=90,45&day=1`;
  const escaped = `${RUN}/route-pack?block=90%2C45&day=1`;
  const v2 = `${literal}&version=2`;

  // 1. Literal-only, escaped-only, and both literal+escaped legacy fixtures:
  //    offline hit with DEVICE_HEADER, offline restart with a fresh responder, online upgrade without DEVICE_HEADER, and non-2xx fallback.
  for (const [label, entries, expectedOffline] of [
    ['literal-only', { [literal]: 'literal-legacy' }, 'literal-legacy'],
    ['escaped-only', { [escaped]: 'escaped-legacy' }, 'escaped-legacy'],
    ['both', { [literal]: 'literal-legacy', [escaped]: 'escaped-legacy' }, 'literal-legacy']
  ] as const) {
    const caches = cacheStorage({ [buildCache('build-a')]: { ...entries } });

    const offRes = await get(responder(offline, caches), v2);
    expect(offRes.status, label).toBe(200);
    expect(offRes.headers.get(DEVICE_HEADER), label).toBe('1');
    expect(await offRes.text(), label).toBe(expectedOffline);

    // Offline restart (new responder instance reading the same DB and CacheStorage).
    const restarted = responder(offline, caches);
    await restarted.refresh();
    const restartRes = await get(restarted, v2);
    expect(restartRes.status, `${label} restart`).toBe(200);
    expect(restartRes.headers.get(DEVICE_HEADER), `${label} restart`).toBe('1');
    expect(await restartRes.text(), `${label} restart`).toBe(expectedOffline);

    // Online upgrade when only legacy is held: network 200 wins without DEVICE_HEADER.
    const live = vi.fn<typeof fetch>(async () => new Response('live-v2'));
    const liveRes = await get(responder(live, caches), v2);
    expect(liveRes.status, `${label} online`).toBe(200);
    expect(liveRes.headers.has(DEVICE_HEADER), `${label} online`).toBe(false);
    expect(await liveRes.text(), `${label} online`).toBe('live-v2');
    expect(live, `${label} online`).toHaveBeenCalledOnce();

    // Online 400/404/503 falls back to the held legacy answer with DEVICE_HEADER.
    for (const status of [400, 404, 503]) {
      const fbRes = await get(responder(async () => new Response('err', { status }), caches), v2);
      expect(fbRes.status, `${label} ${status}`).toBe(200);
      expect(fbRes.headers.get(DEVICE_HEADER), `${label} ${status}`).toBe('1');
      expect(await fbRes.text(), `${label} ${status}`).toBe(expectedOffline);
    }
  }

  // 2. Exact version=2 key always takes priority over both legacy keys without touching the network.
  const exactNet = vi.fn<typeof fetch>(async () => new Response('live-v2'));
  const exactCaches = cacheStorage({
    [buildCache('build-a')]: { [literal]: 'literal-legacy', [escaped]: 'escaped-legacy', [v2]: 'exact-v2' }
  });
  const exactRes = await get(responder(exactNet, exactCaches), v2);
  expect(exactRes.status).toBe(200);
  expect(exactRes.headers.get(DEVICE_HEADER)).toBe('1');
  expect(await exactRes.text()).toBe('exact-v2');
  expect(exactNet).not.toHaveBeenCalled();

  // 3. Cancellation: pre-aborted and in-flight abort reject without serving stored legacy or re-fetching.
  const literalCaches = cacheStorage({ [buildCache('build-a')]: { [literal]: 'literal-legacy' } });
  const preAbort = new AbortController();
  preAbort.abort(new DOMException('pre-aborted', 'AbortError'));
  const neverFetch = vi.fn<typeof fetch>();
  await expect(responder(neverFetch, literalCaches).respond(new Request(v2, { signal: preAbort.signal }), new URL(v2))).rejects.toThrow('pre-aborted');
  expect(neverFetch).not.toHaveBeenCalled();

  const inflightAbort = new AbortController();
  const stalledFetch = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason ?? new DOMException('aborted', 'AbortError')), { once: true });
  }));
  const heldAbort = responder(stalledFetch, literalCaches);
  await heldAbort.refresh();
  const pending = heldAbort.respond(new Request(v2, { signal: inflightAbort.signal }), new URL(v2));
  await waitFor(() => expect(stalledFetch).toHaveBeenCalledTimes(1));
  inflightAbort.abort(new DOMException('cancelled', 'AbortError'));
  await expect(pending).rejects.toThrow('cancelled');
  expect(stalledFetch).toHaveBeenCalledTimes(1);

  // 4. True absence, non-v2 transitions, no cache-wide scan, and isolation across builds, blocks, days, and origins.
  await db.put('packs', pack([build(), build({ buildId: 'build-b', cycle: '2026-12-03T18:00:00.000Z' })]));
  const keysSpy = vi.fn(async () => []);
  const isolatedContents: Record<string, Record<string, string>> = {
    [buildCache('build-a')]: {
      [literal]: 'literal-legacy',
      [escaped]: 'escaped-legacy',
      [`https://other.test/v1/models/gfs/runs/build-a/route-pack?block=12,34&day=0`]: 'other-origin'
    },
    [buildCache('build-b')]: {}
  };
  const baseIsolated = cacheStorage(isolatedContents);
  const isolatedCaches: typeof baseIsolated = {
    ...baseIsolated,
    open: async (name: string) => {
      const cache = await baseIsolated.open(name);
      return { ...cache, keys: name.startsWith('av-build-') ? keysSpy : cache.keys } as unknown as Cache;
    }
  };
  const isolatedHeld = responder(offline, isolatedCaches);
  for (const missUrl of [
    `${RUN}/route-pack?block=90,46&day=1&version=2`, // other block
    `${RUN}/route-pack?block=45,90&day=1&version=2`, // swapped block
    `${RUN}/route-pack?block=90,45&day=0&version=2`, // other day
    `${RUN}/route-pack?block=90,45&day=2&version=2`, // other day
    `${API}/v1/models/gfs/runs/build-b/route-pack?block=90,45&day=1&version=2`, // other build
    `${literal}&version=1`, // non-v2 transition
    `${literal}&version=3`, // non-v2 transition
    `${literal}&version=2&version=2`, // duplicate version param
    `${API}/v1/models/gfs/runs/build-a/route-pack?block=12,34&day=0&version=2`, // seeded only on other.test
    `https://other.test/v1/models/gfs/runs/build-a/route-pack?block=90,45&day=1&version=2`, // seeded only on api.test
    `${API}/v1/models/gfs/runs/build-a/route-pack?block=99,88&day=0&version=2` // truly absent
  ]) {
    const res = await get(isolatedHeld, missUrl);
    expect(res.status, missUrl).toBe(404);
    expect(res.headers.get(MISS_HEADER), missUrl).toBe('1');
    expect(res.headers.has(DEVICE_HEADER), missUrl).toBe(false);
  }
  // Confirm no cache-wide scan (.keys()) was ever called on build caches.
  expect(keysSpy).not.toHaveBeenCalled();
});

it.each([
  ['invalid JSON', '{not-json'],
  ['null JSON', 'null'],
  ['array JSON', '[]'],
  ['missing models', '{}'],
  ['non-array models', '{"models":{"gfs":{}}}'],
  ['null model entry', '{"models":[null]}']
] as const)('returns deviceMiss instead of throwing when cached meta/catalog is corrupt (%s)', async (_label, corrupt) => {
  await db.put('meta', corrupt, 'catalog');
  const held = responder(offline);
  const res = await get(held, catalogUrl);
  expect(res.status).toBe(404);
  expect(res.headers.get(MISS_HEADER)).toBe('1');
  expect(res.headers.has(DEVICE_HEADER)).toBe(false);
});

it('serves held launches and airspace across a shell update offline, prefers the network online, and rejects a different airspace format (#1932)', async () => {
  const siteA = 'https://app.test/sites/aaaaaaaaaaaa/856.json';
  const siteB = 'https://app.test/sites/bbbbbbbbbbbb/856.json';
  const siteIndexA = 'https://app.test/sites/aaaaaaaaaaaa/index.json';
  const siteIndexB = 'https://app.test/sites/bbbbbbbbbbbb/index.json';
  const airIdxA = 'https://app.test/airspace/airspace-2026-12-01-1/tiles.json';
  const airIdxB = 'https://app.test/airspace/airspace-2026-12-20-1/tiles.json';
  const airTileA = 'https://app.test/airspace/airspace-2026-12-01-1/7/66/45.pbf';
  const airTileB = 'https://app.test/airspace/airspace-2026-12-20-1/7/66/45.pbf';
  const airMissingB = 'https://app.test/airspace/airspace-2026-12-20-1/7/66/99.pbf';

  const caches = cacheStorage({
    [ASSET_CACHE]: {
      [siteA]: 'site-a',
      [siteIndexA]: 'index-a',
      [airIdxA]: '[8493]',
      [airTileA]: 'air-a'
    }
  });
  await db.put('packs', {
    ...pack([build()]),
    whole: true,
    map: true,
    siteVersion: 'aaaaaaaaaaaa',
    airspaceTag: 'airspace-2026-12-01-1',
    airspaceFormat: TILE_FORMAT
  });

  // Exact version is cache-first without hitting the network.
  const exactFetch = vi.fn<typeof fetch>(async () => new Response('net'));
  const exactHeld = responder(exactFetch, caches);
  await exactHeld.refresh();
  expect(exactHeld.holdsAsset(siteA)).toBe(true);
  expect(exactHeld.holdsAsset(airTileA)).toBe(true);
  expect(await (await exactHeld.asset(new Request(siteA))).text()).toBe('site-a');
  expect(await (await exactHeld.asset(new Request(airTileA))).text()).toBe('air-a');
  expect(exactFetch).not.toHaveBeenCalled();

  // Different version offline: falls back to held copies from shell A, marked as from-device.
  const offHeld = responder(offline, caches);
  await offHeld.refresh();
  expect(offHeld.holdsAsset(siteB)).toBe(true);
  expect(offHeld.holdsAsset(siteIndexB)).toBe(true);
  expect(offHeld.holdsAsset(airIdxB)).toBe(true);
  expect(offHeld.holdsAsset(airTileB)).toBe(true);
  expect(offHeld.holdsAsset(airMissingB)).toBe(false);
  for (const [url, expected] of [
    [siteB, 'site-a'],
    [siteIndexB, 'index-a'],
    [airIdxB, '[8493]'],
    [airTileB, 'air-a']
  ] as const) {
    const res = await offHeld.asset(new Request(url));
    expect(res.status, url).toBe(200);
    expect(res.headers.get(DEVICE_HEADER), url).toBe('1');
    expect(await res.text(), url).toBe(expected);
  }

  // Online: B fetches and uses its own files (never prefers older version while network answers).
  const onlineFetch = vi.fn<typeof fetch>(async input => new Response(`net:${typeof input === 'string' ? input : input instanceof URL ? input.href : input.url}`));
  const onHeld = responder(onlineFetch, caches);
  await onHeld.refresh();
  const siteRes = await onHeld.asset(new Request(siteB));
  expect(await siteRes.text()).toBe(`net:${siteB}`);
  expect(siteRes.headers.has(DEVICE_HEADER)).toBe(false);
  const airRes = await onHeld.asset(new Request(airTileB));
  expect(await airRes.text()).toBe(`net:${airTileB}`);
  expect(airRes.headers.has(DEVICE_HEADER)).toBe(false);
  expect(onlineFetch).toHaveBeenCalledTimes(2);

  // Stalled network (> 3 s discovery wait): falls back to held copy, and a later fast response still wins.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    let stall = true;
    const flakyFetch = vi.fn<typeof fetch>((input, init) => {
      if (!stall) return Promise.resolve(new Response('fresh-b'));
      return new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    });
    const flakyHeld = responder(flakyFetch, caches);
    await flakyHeld.refresh();
    const slow = flakyHeld.asset(new Request(airTileB));
    await vi.advanceTimersByTimeAsync(3_000);
    const fallbackRes = await slow;
    expect(await fallbackRes.text()).toBe('air-a');
    expect(fallbackRes.headers.get(DEVICE_HEADER)).toBe('1');
    stall = false;
    expect(await (await flakyHeld.asset(new Request(airTileB))).text()).toBe('fresh-b');
  } finally {
    vi.useRealTimers();
  }

  // A held airspace file of a different TILE_FORMAT (or unrecorded format) is never used.
  for (const wrongFormat of [TILE_FORMAT - 1, TILE_FORMAT + 1, undefined]) {
    await db.put('packs', {
      ...pack([build()]),
      whole: true,
      map: true,
      siteVersion: 'aaaaaaaaaaaa',
      airspaceTag: 'airspace-2026-12-01-1',
      ...(wrongFormat === undefined ? {} : { airspaceFormat: wrongFormat })
    });
    const wrongHeld = responder(offline, caches);
    await wrongHeld.refresh();
    expect(wrongHeld.holdsAsset(airTileB), `format=${String(wrongFormat)}`).toBe(false);
    expect(wrongHeld.holdsAsset(airIdxB), `format=${String(wrongFormat)}`).toBe(false);
    await expect(wrongHeld.asset(new Request(airTileB))).rejects.toThrow();
    // Launches still fall back offline regardless of airspace format.
    expect(wrongHeld.holdsAsset(siteB)).toBe(true);
    expect(await (await wrongHeld.asset(new Request(siteB))).text()).toBe('site-a');
  }

  // With two packs of different formats, only the compatible format's airspace tag is eligible.
  const airTileOldFmt = 'https://app.test/airspace/airspace-2026-11-01-1/7/66/45.pbf';
  const mixedCaches = cacheStorage({
    [ASSET_CACHE]: {
      [airTileA]: 'air-compatible',
      [airTileOldFmt]: 'air-incompatible'
    }
  });
  await db.put('packs', { ...pack([build()], 'p-good'), airspaceTag: 'airspace-2026-12-01-1', airspaceFormat: TILE_FORMAT });
  await db.put('packs', { ...pack([build()], 'p-old'), airspaceTag: 'airspace-2026-11-01-1', airspaceFormat: TILE_FORMAT - 1 });
  const mixedHeld = responder(offline, mixedCaches);
  await mixedHeld.refresh();
  expect(await (await mixedHeld.asset(new Request(airTileB))).text()).toBe('air-compatible');

  // With two compatible packs where the older version is inserted after the newer in ASSET_CACHE, the newer pack's version wins.
  await db.clear('packs');
  const siteOlder = 'https://app.test/sites/111111111111/856.json';
  const siteNewer = 'https://app.test/sites/222222222222/856.json';
  const airOlder = 'https://app.test/airspace/airspace-2026-12-05-1/7/66/45.pbf';
  const airNewer = 'https://app.test/airspace/airspace-2026-12-15-1/7/66/45.pbf';
  const orderedCaches = cacheStorage({
    [ASSET_CACHE]: {
      [siteNewer]: 'site-newer',
      [siteOlder]: 'site-older',
      [airNewer]: 'air-newer',
      [airOlder]: 'air-older'
    }
  });
  await db.put('packs', { ...pack([build()], 'p-newer'), siteVersion: '222222222222', airspaceTag: 'airspace-2026-12-15-1', airspaceFormat: TILE_FORMAT, checkedAt: 2_000 });
  await db.put('packs', { ...pack([build()], 'p-older'), siteVersion: '111111111111', airspaceTag: 'airspace-2026-12-05-1', airspaceFormat: TILE_FORMAT, checkedAt: 1_000 });
  const rankedHeld = responder(offline, orderedCaches);
  await rankedHeld.refresh();
  expect(await (await rankedHeld.asset(new Request(siteB))).text()).toBe('site-newer');
  expect(await (await rankedHeld.asset(new Request(airTileB))).text()).toBe('air-newer');
});

it('serves an area stored under the old production API host offline under api.windmark.app', async () => {
  const oldApi = 'https://windy-av-api-production.jdorrance.workers.dev';
  const newApi = 'https://api.windmark.app';
  const manifest = fixtureBuild().manifest;
  const { model, buildId } = manifest;
  await db.clear('packs');
  await db.put('packs', pack([build({ model, buildId, cycle: manifest.cycle })], 'prod-pack'));
  const oldRun = `${oldApi}/v1/models/${model}/runs/${buildId}`;
  const newRun = `${newApi}/v1/models/${model}/runs/${buildId}`;
  const latestPayload = JSON.stringify(fixtureLatest(manifest, oldApi));
  const caches = cacheStorage({
    [buildCache(buildId)]: {
      [`${oldApi}/v1/models/${model}/latest?expand=manifest`]: latestPayload,
      [`${oldRun}/data-layout`]: '{"layout":1}',
      [`${oldRun}/route-pack?block=90,45&day=1&version=2`]: '{"route":2}',
      [`${oldRun}/route-pack?block=91,45&day=1`]: '{"route":1}',
      [`${oldRun}/xc/0/0/0`]: 'xc-root'
    }
  });
  const held = responder(offline, caches);
  const latest = await get(held, `${newApi}/v1/models/${model}/latest?expand=manifest`);
  expect(latest.status).toBe(200);
  expect(latest.headers.get(DEVICE_HEADER)).toBe('1');
  expect((await latest.json()).manifest.buildId).toBe(buildId);

  const run = await get(held, newRun);
  expect(run.status).toBe(200);
  expect((await run.json()).buildId).toBe(buildId);

  expect(await (await get(held, `${newRun}/data-layout`)).json()).toEqual({ layout: 1 });
  expect(await (await get(held, `${newRun}/route-pack?block=90,45&day=1&version=2`)).json()).toEqual({ route: 2 });
  expect(await (await get(held, `${newRun}/route-pack?block=91,45&day=1&version=2`)).json()).toEqual({ route: 1 });
  expect(await (await get(held, `${newRun}/xc/0/0/0`)).text()).toBe('xc-root');

  // Parent-model offline lookup also resolves a build stored under the old production host.
  const point = { lat: 45, lon: 6 }, frame = manifest.frames[0]!;
  const parentBuild = fixtureBuild();
  const sample = fixturePointSample(parentBuild, `${oldRun}/sample?lat=${point.lat}&lon=${point.lon}&frame=${frame.id}&layers=${manifest.layers.join(',')}`);
  await writePoint(db, buildId, 'sample', point, sample);
  await markPoint(db, buildId, point);
  vi.stubGlobal('caches', caches);
  try {
    const child = fixtureBuild();
    child.manifest.source = { ...child.manifest.source, forcingModel: model };
    const readings = [{ model: 'GFS', child: 'WRF', state: 'unknown' as const, cycle: null, forcing: null, exactForcing: false, gustType: '', assessment: null }];
    const out = await fromPack(newApi)(child, [{ ...point, validMs: Date.parse(frame.validTime) }], readings, new AbortController().signal);
    expect(out[0]?.assessment?.rain.state).toBe('value');
  } finally { vi.unstubAllGlobals(); }
});
