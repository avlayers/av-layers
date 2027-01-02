import 'fake-indexeddb/auto';
import { withProbe } from '~tests/terrain-canvas';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GeographicBounds } from '@av/contracts/geometry';
import { A, API, BOUNDS, cacheStorage, createPackNetwork, live, NOW } from '~tests/pack-download-fixture';
import { GLYPHS_URL, SPRITE_URL, VECTOR_TILEJSON_URL, isTerrain, SEA_HEADER } from './sources';
import { TERRAIN_TILE_SIZE as DEM_TILE_SIZE } from '@av/client/terrain';
import { tileKey as airspaceTileKey, TILE_FORMAT } from '@av/contracts/airspace';
import { SITE_TILES } from '@av/client/site-version';
import { estimateAssetBytes, packAssetUrls, terrainUrls, vectorMaxZoom } from './assets';
import { createPack, deletePack, syncLaunchPack, syncPack, type PackDownloadDeps } from './download';
import { DEVICE_HEADER } from './reply';
import { createHeldResponder } from './worker';
import { ASSET_CACHE, heldBuilds, openPackStore, packMap, PackQuotaError, packWhole, type PackStore } from './store';

const airspaceRelease = { tag: '' };
const site = () => ({ origin: 'https://app.test', airspaceTag: airspaceRelease.tag });
const siteRelease = vi.hoisted(() => ({ version: '' }));
vi.mock('@av/client/site-version', async () => {
  const actual = await vi.importActual<typeof import('@av/client/site-version')>('@av/client/site-version');
  siteRelease.version = actual.SITE_TILES.version;
  return { ...actual, SITE_TILES: { get version() { return siteRelease.version; } } };
});
const INITIAL_SITE_VERSION = SITE_TILES.version;

const network = createPackNetwork(VECTOR_TILEJSON_URL);
const plans = [{ name: 'area', sync: syncPack }, { name: 'launch', sync: syncLaunchPack }];
let db: PackStore;
// Chunks stored raw: deflate belongs to store.test and the resume case in download-forecast.
beforeEach(async () => {
  vi.stubGlobal('CompressionStream', undefined);
  // The fake host sends 'asset' for each valid tile. Exercise the real shape and opacity checks.
  const opaque = new Uint8ClampedArray(4 * DEM_TILE_SIZE ** 2).fill(255);
  // Zero height in the upper-left quarter. The rest of the same parent tile is land.
  const coast = new Uint8ClampedArray(opaque);
  for (let y = 0; y < DEM_TILE_SIZE / 2; y++) for (let x = 0; x < DEM_TILE_SIZE / 2; x++) {
    const i = (y * DEM_TILE_SIZE + x) * 4;
    coast[i] = 128;
    coast[i + 1] = 0;
  }
  const translucent = new Uint8ClampedArray(opaque);
  translucent[translucent.length - 1] = 128;
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    const body = await blob.text();
    if (body === 'device') throw new DOMException('decoder unavailable', 'NotSupportedError');
    if (body === 'broken') throw new DOMException('image', 'InvalidStateError');
    if (body === 'broken-type') throw new TypeError('The image could not be decoded');
    if (body === 'broken-encoding') throw new DOMException('bad image', 'EncodingError');
    if (body === 'broken-data') throw new DOMException('truncated image', 'DataError');
    return { body, width: body === 'asset' || body === 'coast' || body === 'translucent' ? DEM_TILE_SIZE : 1, height: DEM_TILE_SIZE, close() {} };
  });
  vi.stubGlobal('OffscreenCanvas', class {
    private body = 'asset';
    getContext() {
      return withProbe({
        drawImage: (bitmap: { body?: string }) => { this.body = bitmap.body ?? 'asset'; },
        getImageData: () => ({ data: this.body === 'translucent' ? translucent : this.body === 'coast' ? coast : opaque })
      });
    }
  });
  db = await openPackStore();
});
afterEach(async () => { airspaceRelease.tag = ''; siteRelease.version = INITIAL_SITE_VERSION; db.close(); await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; }); });
const deps = (fetchImpl: typeof fetch, caches = cacheStorage()): PackDownloadDeps & { caches: ReturnType<typeof cacheStorage> } => ({ api: API, ...site(), store: db, caches, fetch: fetchImpl, now: () => NOW, busyMs: 0 });

it('deletes a pack with everything it held, and reports a full device', async () => {
  const env = deps(network({ buildId: A }).fetchImpl), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  await syncPack(env, pack.id, live);
  await deletePack(env, pack.id);
  expect(await db.count('tiles')).toBe(0);
  expect([...env.caches.stores.keys()]).toEqual([]);
  const full = cacheStorage();
  full.open = async () => ({ match: async () => undefined, keys: async () => [], put: async () => { throw new DOMException('full', 'QuotaExceededError'); } }) as unknown as Cache;
  const second = await createPack(db, { id: 'full', name: 'Full', bounds: BOUNDS }, NOW);
  await expect(syncPack(deps(network({ buildId: A }).fetchImpl, full), second.id, live)).rejects.toBeInstanceOf(PackQuotaError);
});

it('asks the basemap host for the area it syncs, and leaves another area\'s tiles to that area\'s turn', async () => {
  const net = network({ buildId: A }), env = deps(net.fetchImpl), tiles = (urls: readonly string[]) => urls.filter(url => url.startsWith('https://tiles.test/'));
  await createPack(db, { id: 'far', name: 'Far', bounds: [9, 45, 10, 46] }, NOW);
  const near = await createPack(db, { id: 'near', name: 'Near', bounds: BOUNDS }, NOW);
  await syncPack(env, near.id, live);
  expect(tiles(net.seen).sort()).toEqual(tiles(packAssetUrls(BOUNDS, 'https://tiles.test/v1/{z}/{x}/{y}.pbf', site())).sort());
});

it('frees the map of a deleted area at once, and keeps what the other area shares', async () => {
  const env = deps(network({ buildId: A }).fetchImpl), assets = () => [...env.caches.stores.get(ASSET_CACHE)!.keys()];
  const near = await createPack(db, { id: 'near', name: 'Near', bounds: BOUNDS }, NOW);
  await syncPack(env, near.id, live);
  const alone = assets();
  const far = await createPack(db, { id: 'far', name: 'Far', bounds: [BOUNDS[0] + 3, BOUNDS[1], BOUNDS[2] + 3, BOUNDS[3]] }, NOW);
  await syncPack(env, far.id, live);
  expect(assets().length).toBeGreaterThan(alone.length);
  // A tile an older app stored under a dated address goes with its area too.
  await (await env.caches.open(ASSET_CACHE)).put('https://tiles.test/planet/20261101_000000_pt/13/0/0.pbf', new Response('old'));
  // While an area waits to fill a new place, nothing goes: it still draws from the old one.
  await db.put('packs', { ...(await db.get('packs', near.id))!, moved: true });
  const both = assets().length;
  await deletePack(env, far.id);
  expect(assets().length).toBe(both);
  await db.put('packs', { ...(await db.get('packs', near.id))!, moved: false });
  await deletePack(env, 'gone');
  expect(assets().sort()).toEqual(alone.sort());
  expect(packMap((await db.get('packs', near.id))!)).toBe(true);
});

it('holds the forecasts when the basemap host is down', async () => {
  const net = network({ buildId: A, fail: url => url === VECTOR_TILEJSON_URL });
  const env = deps(net.fetchImpl), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  await expect(syncPack(env, pack.id, live)).rejects.toThrow('Failed to fetch');
  expect([...(await heldBuilds(db, NOW)).builds.keys()]).toEqual([A]);
  // Without its basemap the pack is not whole.
  expect((await db.get('packs', pack.id))?.whole).toBeFalsy();
});

it('downloads the basemap beside the forecasts, and holds both when the terrain host is down', async () => {
  const net = network({ buildId: A, fail: isTerrain });
  const env = deps(net.fetchImpl), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  await expect(syncPack(env, pack.id, live)).rejects.toThrow('Failed to fetch');
  // The first basemap tile was asked before the last forecast chunk.
  const order = (test: (url: string) => boolean) => net.seen.map((url, index) => test(url) ? index : -1).filter(index => index >= 0);
  expect(order(url => url.startsWith('https://tiles.test/'))[0]).toBeLessThan(order(url => url.includes('/data/')).at(-1)!);
  // No terrain was asked for until the forecasts were held.
  expect(order(isTerrain)[0]).toBeGreaterThan(order(url => url.includes('/data/')).at(-1)!);
  // The map without its relief is held and listed; the area is not whole.
  const assets = env.caches.stores.get(ASSET_CACHE)!;
  expect(assets.has(VECTOR_TILEJSON_URL)).toBe(true);
  expect([...assets.keys()].some(url => url.startsWith('https://tiles.test/v1/13/'))).toBe(true);
  expect([...(await heldBuilds(db, NOW)).builds.values()].map(build => build.held)).toEqual([true]);
  expect((await db.get('packs', pack.id))?.whole).toBeFalsy();
  // Nor does it read as whole: the forecasts are held, the area is not done.
  expect(packWhole((await db.get('packs', pack.id))!, airspaceRelease.tag, NOW)).toBe(false);
  expect(packMap((await db.get('packs', pack.id))!)).toBe(false);
  // The terrain arrives: the map is held.
  const whole = await syncPack(deps(network({ buildId: A }).fetchImpl, env.caches), pack.id, live);
  expect([whole.whole, packMap(whole)]).toEqual([true, true]);
}, 20_000);

it.each(plans)('withholds an area when every terrain tile returns 404, then recovers with $name sync', async ({ sync }) => {
  const miss = network({ buildId: A, status: url => isTerrain(url) ? 404 : undefined });
  const env = deps(miss.fetchImpl);
  const pack = await createPack(db, { name: 'Alps', bounds: BOUNDS }, NOW);
  await expect(sync(env, pack.id, live)).rejects.toThrow('Terrain unavailable');
  expect(await db.get('packs', pack.id)).toMatchObject({ whole: false, map: false, builds: [{ held: true }] });
  expect([...env.caches.stores.get(ASSET_CACHE)!.keys()].some(isTerrain)).toBe(false);
  const healthy = network({ buildId: A });
  expect(await sync(deps(healthy.fetchImpl, env.caches), pack.id, live)).toMatchObject({ whole: true, map: true });
  expect(healthy.seen.filter(isTerrain).length).toBe(terrainUrls(BOUNDS).length);
});

it.each(['/9/265/183.webp', '/2/2/1.webp'])('requires inland %s even when all z10 terrain is held', async suffix => {
  const net = network({ buildId: A, status: url => isTerrain(url) && url.endsWith(suffix) ? 204 : undefined });
  const env = deps(net.fetchImpl);
  const pack = await createPack(db, { name: 'Alps', bounds: BOUNDS }, NOW);
  await expect(syncPack(env, pack.id, live)).rejects.toThrow('Terrain unavailable');
  expect(await db.get('packs', pack.id)).toMatchObject({ whole: false, map: false });
  const held = env.caches.stores.get(ASSET_CACHE)!;
  for (const tile of terrainUrls(BOUNDS).filter(url => url.includes('/10/'))) expect(held.has(tile)).toBe(true);
  const healthy = network({ buildId: A });
  expect((await syncPack(deps(healthy.fetchImpl, env.caches), pack.id, live)).whole).toBe(true);
  expect(healthy.seen.filter(isTerrain)).toEqual([expect.stringContaining(suffix)]);
});

it('accepts consecutive absent sea levels when the next held parent confirms open water', async () => {
  const missing = ['/9/264/182.webp', '/10/529/365.webp'];
  const net = network({ buildId: A, status: url => missing.some(suffix => url.endsWith(suffix)) ? 404 : undefined });
  const env = deps((input, init) => String(input).endsWith('/8/132/91.webp') ? Promise.resolve(new Response('coast')) : net.fetchImpl(input, init));
  const pack = await createPack(db, { name: 'Sea', bounds: BOUNDS }, NOW);
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);
  const urls = missing.map(suffix => net.seen.find(url => url.endsWith(suffix))!);
  const offline = vi.fn(async () => { throw new TypeError('offline'); });
  const worker = createHeldResponder({ store: async () => db, caches: env.caches, fetch: offline, now: () => NOW });
  for (const url of urls) {
    const reply = await worker.asset(new Request(url));
    expect(reply.status).toBe(204);
    expect(reply.headers.get(SEA_HEADER)).toBe('1');
  }
  const parent = terrainUrls(BOUNDS).find(key => key.endsWith('/8/132/91.webp'))!;
  expect(await (await worker.asset(new Request(parent))).text()).toBe('coast');
  expect(offline).not.toHaveBeenCalled();
  net.seen.length = 0;
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);
  expect(net.seen.filter(isTerrain)).toEqual([]);

  // An evicted marker still needs room in the cache, even though its body is empty.
  const cache = await env.caches.open(ASSET_CACHE);
  await cache.delete(urls[1]!);
  const put = cache.put;
  cache.put = async (key, reply) => {
    if (reply.status === 204) throw new DOMException('full', 'QuotaExceededError');
    return put(key, reply);
  };
  const full = { ...env, caches: { ...env.caches, open: (name: string) => name === ASSET_CACHE ? Promise.resolve(cache) : env.caches.open(name) } };
  await expect(syncPack(full, pack.id, live)).rejects.toBeInstanceOf(PackQuotaError);
  expect(await db.get('packs', pack.id)).toMatchObject({ whole: false, map: false });
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);

  // Replacing the coarse tile with land invalidates every sparse child. Retry can now supply real tiles.
  await cache.put(parent, new Response('asset'));
  await expect(syncPack(env, pack.id, live)).rejects.toThrow('Terrain unavailable');
  for (const url of urls) expect(await cache.match(url)).toBeUndefined();
  const retry = network({ buildId: A });
  expect((await syncPack(deps(retry.fetchImpl, env.caches), pack.id, live)).whole).toBe(true);
  expect(retry.seen.filter(isTerrain).sort()).toEqual(urls.sort());
});

it('uses only the missing child’s part of a parent to identify open sea, and detects a land gap after eviction', async () => {
  const tile = (suffix: string) => terrainUrls(BOUNDS).find(key => key.endsWith(suffix))!;
  const sea = tile('/10/530/366.webp'), land = tile('/10/531/366.webp'), parent = tile('/9/265/183.webp');
  const net = network({ buildId: A, status: url => url === sea ? 204 : undefined });
  const env = deps(async (input, init) => String(input) === parent ? new Response('coast') : net.fetchImpl(input, init));
  const pack = await createPack(db, { name: 'Coast', bounds: BOUNDS }, NOW);
  expect(await syncPack(env, pack.id, live)).toMatchObject({ whole: true, map: true });
  const cache = await env.caches.open(ASSET_CACHE);
  expect((await cache.match(sea))?.headers.get(SEA_HEADER)).toBe('1');
  expect(await cache.delete(land)).toBe(true);
  const missing = network({ buildId: A, status: url => url === sea || url === land ? 404 : undefined });
  await expect(syncPack(deps(missing.fetchImpl, env.caches), pack.id, live)).rejects.toThrow('Terrain unavailable');
  expect(await db.get('packs', pack.id)).toMatchObject({ whole: false, map: false });
  expect(await syncPack(env, pack.id, live)).toMatchObject({ whole: true, map: true });
});

it.each(['terrain', 'airspace'])('invalidates overlapping areas when cancelled during a missing %s repair', async kind => {
  airspaceRelease.tag = 'current';
  const net = network({ buildId: A });
  const tile = kind === 'terrain' ? 'https://tiles.mapterhorn.com/10/531/366.webp' : 'https://app.test/airspace/current/7/66/45.pbf';
  const stop = new AbortController();
  let repairing = false, missing = false;
  const env = deps(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/tiles.json')) return Response.json([airspaceTileKey(66, 45)]);
    if (repairing && url === tile) {
      missing = true;
      if (kind === 'terrain') return new Response(null, { status: 404 });
      setTimeout(() => stop.abort(), 0); // During the retry delay.
      return new Response(null, { status: 503 });
    }
    return net.fetchImpl(input, init);
  });
  const pack = await createPack(db, { name: 'Alps', bounds: BOUNDS }, NOW);
  const peer = await createPack(db, { name: 'Peer', bounds: BOUNDS }, NOW);
  for (const { id } of [pack, peer]) expect((await syncPack(env, id, live)).whole).toBe(true);
  expect(await (await env.caches.open(ASSET_CACHE)).delete(tile)).toBe(true);
  repairing = true;
  await expect(syncPack({ ...env, busyMs: 1_000 }, pack.id, stop.signal, () => {
    if (kind === 'terrain' && missing) stop.abort(); // Before sparse replies are verified.
  })).rejects.toMatchObject({ name: 'AbortError' });
  for (const { id } of [pack, peer]) expect(await db.get('packs', id)).toMatchObject({ whole: false, map: false });
  repairing = false;
  for (const { id } of [pack, peer]) expect((await syncPack(env, id, live)).whole).toBe(true);
});

it('repairs only damaged terrain, including a changed body behind valid headers', async () => {
  const net = network({ buildId: A }), env = deps(net.fetchImpl);
  const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  const cache = await env.caches.open(ASSET_CACHE);
  const [good, small, translucentTile, broken, brokenType, brokenEncoding, brokenData] = packAssetUrls(BOUNDS, '', env).filter(isTerrain);
  await cache.put(good!, new Response('asset'));
  await cache.put(small!, new Response('small'));
  await cache.put(translucentTile!, new Response('translucent'));
  await cache.put(broken!, new Response('broken'));
  await cache.put(brokenType!, new Response('broken-type'));
  await cache.put(brokenEncoding!, new Response('broken-encoding'));
  await cache.put(brokenData!, new Response('broken-data'));
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);
  expect(net.seen).not.toContain(good);
  for (const tile of [small!, translucentTile!, broken!, brokenType!, brokenEncoding!, brokenData!]) {
    expect(net.past.filter(url => url === `${tile}?repair`)).toHaveLength(1);
    expect(await (await cache.match(tile))!.text()).toBe('asset');
  }
  expect([...(await heldBuilds(db, NOW)).builds.values()].map(build => build.held)).toEqual([true]);

  const idle = network({ buildId: A });
  await syncPack(deps(idle.fetchImpl, env.caches), pack.id, live);
  expect(idle.seen.filter(isTerrain)).toEqual([]);

  await cache.put(good!, new Response('wrong', await cache.match(good!)));
  const retry = network({ buildId: A });
  expect((await syncPack(deps(retry.fetchImpl, env.caches), pack.id, live)).whole).toBe(true);
  expect(retry.seen.filter(isTerrain)).toEqual([`${good}?repair`]);
  expect(await (await cache.match(good!))!.text()).toBe('asset');
});

it('rejects corrupt new terrain, keeps damaged entries retryable across a sparse answer and restores the pack', async () => {
  const net = network({ buildId: A }), tile = packAssetUrls(BOUNDS, '', site()).find(isTerrain)!;
  let invalid = true, reads = 0;
  const env = deps(async (input, init) => {
    if (invalid && String(input).startsWith(tile)) { reads++; return new Response('wrong'); }
    return net.fetchImpl(input, init);
  });
  const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  const cache = await env.caches.open(ASSET_CACHE);
  await expect(syncPack(env, pack.id, live)).rejects.toThrow();
  expect(reads).toBe(3);
  expect(await cache.match(tile)).toBeUndefined();
  expect((await db.get('packs', pack.id))?.whole).toBe(false);

  invalid = false;
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);
  await cache.put(tile, new Response('broken'));
  for (const status of [404, 204]) {
    const absent = network({ buildId: A, status: url => url === `${tile}?repair` ? status : undefined });
    await expect(syncPack(deps(absent.fetchImpl, env.caches), pack.id, live)).rejects.toThrow(String(status));
    expect(absent.past.filter(isTerrain)).toEqual([`${tile}?repair`]);
    expect(await db.get('packs', pack.id)).toMatchObject({ map: false, whole: false, builds: [{ held: true }] });
  }
  invalid = true;
  await expect(syncPack(env, pack.id, live)).rejects.toThrow();
  expect(reads).toBe(6);
  expect(await (await cache.match(tile))!.text()).toBe('broken');
  invalid = false;
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);
  expect(await (await cache.match(tile))!.text()).toBe('asset');
});

it('withholds a previously whole pack if a newly needed tile is corrupt, even when the next answer is sparse', async () => {
  const net = network({ buildId: A }), env = deps(net.fetchImpl);
  const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  await syncPack(env, pack.id, live);
  const tile = net.seen.find(isTerrain)!, cache = await env.caches.open(ASSET_CACHE);
  await cache.delete(tile);
  const broken = deps(async (input, init) => {
    if (String(input) === tile) return new Response('small');
    if (String(input) === `${tile}?repair`) return new Response(null, { status: 404 });
    return net.fetchImpl(input, init);
  }, env.caches);
  await expect(syncPack(broken, pack.id, live)).rejects.toThrow('404');
  expect(await db.get('packs', pack.id)).toMatchObject({ map: false, whole: false, builds: [{ held: true }] });
  expect(await cache.match(tile)).toBeUndefined();
});

it('keeps the old bytes on quota failure and lets a shared pack recover the same key', async () => {
  const net = network({ buildId: A }), env = deps(net.fetchImpl);
  const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  await syncPack(env, pack.id, live);
  const peer = await createPack(db, { id: 'launch', name: 'Launch', bounds: BOUNDS }, NOW);
  const far = await createPack(db, { id: 'far', name: 'Far', bounds: [9, 45, 10, 46] }, NOW);
  expect((await syncPack(env, peer.id, live)).whole).toBe(true);
  expect((await syncPack(env, far.id, live)).whole).toBe(true);
  const tile = net.seen.find(url => isTerrain(url) && url.includes('/10/'))!, cache = await env.caches.open(ASSET_CACHE);
  await cache.put(tile, new Response('broken'));
  const put = cache.put;
  cache.put = async (key, response) => {
    if (String(key) === tile) throw new DOMException('full', 'QuotaExceededError');
    return put(key, response);
  };
  const full = { ...env, caches: { ...env.caches, open: (name: string) => name === ASSET_CACHE ? Promise.resolve(cache) : env.caches.open(name) } };
  await expect(syncPack(full, pack.id, live)).rejects.toBeInstanceOf(PackQuotaError);
  expect(await (await cache.match(tile))!.text()).toBe('broken');
  for (const id of [pack.id, peer.id]) expect(await db.get('packs', id)).toMatchObject({ map: false, whole: false, builds: [{ held: true }] });
  expect(await db.get('packs', far.id)).toMatchObject({ map: true, whole: true });

  net.seen.length = 0;
  expect((await syncPack(env, peer.id, live)).whole).toBe(true);
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);
  expect(net.seen.filter(isTerrain)).toEqual([`${tile}?repair`]);
  expect(await (await cache.match(tile))!.text()).toBe('asset');
  expect(await cache.match(`${tile}?repair`)).toBeUndefined();
});

it.each([false, true])('stops after one successful response if the device cannot decode it (repair %s)', async repair => {
  const net = network({ buildId: A }), tile = packAssetUrls(BOUNDS, '', site()).find(isTerrain)!;
  const reads: string[] = [];
  const env = deps(async (input, init) => {
    if (String(input).startsWith(tile)) { reads.push(String(input)); return new Response('device'); }
    return net.fetchImpl(input, init);
  });
  const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  const cache = await env.caches.open(ASSET_CACHE);
  if (repair) await cache.put(tile, new Response('broken'));
  await expect(syncPack(env, pack.id, live)).rejects.toThrow();
  expect(reads).toEqual([repair ? `${tile}?repair` : tile]);
  expect(await (await cache.match(tile))?.text()).toBe(repair ? 'broken' : undefined);
  expect((await db.get('packs', pack.id))?.whole).toBe(false);
});

it('does not refetch held terrain on a device error or write a repair after cancellation', async () => {
  const net = network({ buildId: A }), env = deps(net.fetchImpl);
  const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  await syncPack(env, pack.id, live);
  const cache = await env.caches.open(ASSET_CACHE), tile = net.seen.find(isTerrain)!;
  await cache.put(tile, new Response('asset'));
  net.seen.length = 0;
  const canvas = OffscreenCanvas;
  vi.stubGlobal('OffscreenCanvas', class { getContext() { return null; } });
  await expect(syncPack(env, pack.id, live)).rejects.toThrow();
  vi.stubGlobal('OffscreenCanvas', canvas);
  expect(net.seen.filter(isTerrain)).toEqual([]);
  expect((await db.get('packs', pack.id))?.whole).toBe(true);

  const decoder = createImageBitmap;
  vi.stubGlobal('createImageBitmap', undefined);
  await expect(syncPack(env, pack.id, live)).rejects.toThrow('Terrain unavailable');
  vi.stubGlobal('createImageBitmap', decoder);
  expect(net.seen.filter(isTerrain)).toEqual([]);
  expect((await db.get('packs', pack.id))?.whole).toBe(true);

  const controller = new AbortController();
  await cache.put(tile, new Response('broken'));
  const stop = deps(async (input, init) => {
    if (String(input) === `${tile}?repair`) controller.abort();
    return net.fetchImpl(input, init);
  }, env.caches);
  await expect(syncPack(stop, pack.id, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(await (await cache.match(tile))!.text()).toBe('broken');
  expect((await db.get('packs', pack.id))?.whole).toBe(false);
});

it('keeps the map when its host dates a new version, counts tiles stored under a dated address, and asks a failed tile again', async () => {
  const net = network({ buildId: A }), dated = (version: string) => `https://tiles.test/planet/${version}/{z}/{x}/{y}.pbf`;
  let version = '20261122_124456_pt', failures = 3, down = false;
  const tiles: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === VECTOR_TILEJSON_URL) return Response.json({ tiles: [dated(version)], maxzoom: 14 });
    if (url.startsWith('https://tiles.test/planet/')) {
      tiles.push(url);
      // A busy host, a refused one and a dropped connection are each asked again.
      if (down || failures-- > 0) { if (failures === 1) throw new TypeError('Failed to fetch'); return new Response(null, { status: failures ? 503 : 429 }); }
    }
    return net.fetchImpl(input, init);
  }) as typeof fetch;
  const env = deps(fetchImpl), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);
  // The three failures were asked again, and every tile is stored without the date.
  const assets = await env.caches.open(ASSET_CACHE), first = tiles.length, keys = async () => (await assets.keys()).map(request => request.url).filter(url => url.includes('/planet/'));
  expect(new Set(tiles).size).toBe(first - 3);
  expect((await keys()).every(url => /\/planet\/\d+\/\d+\/\d+\.pbf$/.test(url))).toBe(true);
  // A tile stored under its dated address by an older app stays there and counts as held.
  const [moved] = await keys(), old = moved!.replace('/planet/', '/planet/20261101_000000_pt/');
  await assets.put(old, (await assets.match(moved!))!); await assets.delete(moved!);
  // A new version of the map: nothing is fetched again.
  version = '20261201_001001_pt';
  await syncPack(env, pack.id, live);
  expect(tiles.length).toBe(first);
  expect(await assets.match(old)).toBeDefined();
  // A host that stays down fails the map after three tries a tile, and the weather stays held.
  await assets.delete(old); down = true;
  await expect(syncPack(env, pack.id, live)).rejects.toThrow('503');
  expect(tiles.length).toBe(first + 3);
  expect([...(await heldBuilds(db, NOW)).builds.values()].map(build => build.held)).toEqual([true]);
}, 20_000);

it('includes both edges of each complete basemap level at the antimeridian', () => {
  const seam = [179.99, 0, -179.99, 0.001] as const;
  const tiles = packAssetUrls(seam, 'https://tiles.test/{z}/{x}/{y}', site())
    .filter(url => url.startsWith('https://tiles.test/'));
  expect(tiles[0]).toBe('https://tiles.test/0/0/0');
  expect(tiles.slice(-4)).toEqual([
    'https://tiles.test/13/8191/4095', 'https://tiles.test/13/0/4095',
    'https://tiles.test/13/8191/4096', 'https://tiles.test/13/0/4096'
  ]);
  expect(new Set(tiles).size).toBe(tiles.length);
});

it('restores stored basemap maxzoom in ASSET_CACHE when a wide pack is deleted', async () => {
  const env = deps(network({ buildId: A }).fetchImpl);
  const tileJson = async () => env.caches.stores.get(ASSET_CACHE)!.get(VECTOR_TILEJSON_URL)!.clone().json() as Promise<{ maxzoom: number }>;
  const launch = await createPack(db, { id: 'site:launch', name: 'Launch', bounds: BOUNDS }, NOW);
  await syncPack(env, launch.id, live);
  expect(vectorMaxZoom(BOUNDS)).toBe(13);
  expect((await tileJson()).maxzoom).toBe(13);

  // A wide area caps basemap tiles at z10 and lowers the stored TileJSON maxzoom globally.
  const wideBounds = [2, 42, 12, 50] as const;
  expect(vectorMaxZoom(wideBounds)).toBe(10);
  const wide = await createPack(db, { id: 'wide', name: 'Wide', bounds: wideBounds }, NOW);
  await syncPack(env, wide.id, live);
  expect((await tileJson()).maxzoom).toBe(10);

  // A damaged DEM outside the launch leaves the wide pack's vector coverage intact.
  const tile = terrainUrls(wideBounds).find(url => url.includes('/10/') && !terrainUrls(BOUNDS).includes(url))!;
  await (await env.caches.open(ASSET_CACHE)).put(tile, new Response('broken'));
  const miss = network({ buildId: A, status: url => url === `${tile}?repair` ? 404 : undefined });
  await expect(syncPack(deps(miss.fetchImpl, env.caches), wide.id, live)).rejects.toThrow('404');
  expect(await db.get('packs', wide.id)).toMatchObject({ map: false, whole: false });
  await syncPack(env, launch.id, live);
  expect((await tileJson()).maxzoom).toBe(10);

  // Deleting the wide pack restores z13 maxzoom for the surviving launch pack.
  await deletePack(env, wide.id);
  expect((await tileJson()).maxzoom).toBe(13);
  expect(env.caches.stores.get(ASSET_CACHE)!.get(VECTOR_TILEJSON_URL)!.headers.get('x-av-revalidate')).toBe('1');
});

it('fails pack completion on 404 or 204 for required site and sprite assets and recovers on resync', async () => {
  const siteUrls = packAssetUrls(BOUNDS, 'https://tiles.test/v1/{z}/{x}/{y}.pbf', site())
    .filter(url => url.startsWith(`https://app.test/sites/${SITE_TILES.version}/`));
  const siteTile = siteUrls.find(url => !url.endsWith('/index.json'))!;
  const siteIndex = `https://app.test/sites/${SITE_TILES.version}/index.json`;
  const spritePng = `${SPRITE_URL}.png`;

  for (const [id, missingUrl, status] of [
    ['site-tile-404', siteTile, 404],
    ['site-index-404', siteIndex, 404],
    ['sprite-204', spritePng, 204]
  ] as const) {
    const caches = cacheStorage();
    const failing = network({ buildId: A, status: url => url === missingUrl ? status : undefined });
    const pack = await createPack(db, { id, name: 'Alps', bounds: BOUNDS }, NOW);
    await expect(syncPack(deps(failing.fetchImpl, caches), pack.id, live)).rejects.toThrow(`${status}`);
    const incomplete = (await db.get('packs', pack.id))!;
    expect(incomplete.whole).toBe(false);
    expect(packWhole(incomplete, airspaceRelease.tag, NOW)).toBe(false);
    expect(packMap(incomplete)).toBe(false);
    expect(caches.stores.get(ASSET_CACHE)?.has(missingUrl)).toBe(false);

    // Resync once the required asset returns 200 recovers cleanly to whole: true.
    const recovered = network({ buildId: A });
    const done = await syncPack(deps(recovered.fetchImpl, caches), pack.id, live);
    expect(done.whole).toBe(true);
    expect(packWhole(done, airspaceRelease.tag, NOW)).toBe(true);
    expect(packMap(done)).toBe(true);
    expect(recovered.seen).toContain(missingUrl);
    expect(caches.stores.get(ASSET_CACHE)?.has(missingUrl)).toBe(true);
    await deletePack(deps(recovered.fetchImpl, caches), pack.id);
  }
});

it('filters airspace tiles by tiles.json, fails on 404 for listed airspace assets, and recovers on resync', async () => {
  airspaceRelease.tag = 'airspace-2026-12-14-7';
  const indexUrl = `https://app.test/airspace/${airspaceRelease.tag}/tiles.json`;
  // BOUNDS [6, 45, 7, 46] touches z7 tiles (66, 45) and (66, 46): only (66, 45) is listed in tiles.json.
  const listedUrl = `https://app.test/airspace/${airspaceRelease.tag}/7/66/45.pbf`;
  const unlistedUrl = `https://app.test/airspace/${airspaceRelease.tag}/7/66/46.pbf`;
  const listedKeys = [airspaceTileKey(66, 45)];

  // 1. 404 on tiles.json itself withholds whole: true and recovers once tiles.json returns 200.
  const caches = cacheStorage();
  const pack = await createPack(db, { id: 'airspace', name: 'Alps', bounds: BOUNDS }, NOW);
  const missingIndex = network({ buildId: A, status: url => url === indexUrl ? 404 : undefined });
  await expect(syncPack(deps(missingIndex.fetchImpl, caches), pack.id, live)).rejects.toThrow('404');
  expect(packWhole((await db.get('packs', pack.id))!, airspaceRelease.tag, NOW)).toBe(false);
  expect(packMap((await db.get('packs', pack.id))!)).toBe(false);
  expect(missingIndex.seen).not.toContain(listedUrl);
  expect(missingIndex.seen).not.toContain(unlistedUrl);

  // 2. tiles.json returns 200 with [key(66, 45)], while listed 7/66/45.pbf returns 404:
  //    withholds whole: true and never requests unlisted 7/66/46.pbf.
  const withIndex = (status?: (url: string) => number | undefined) => {
    const net = network({ buildId: A, status });
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === indexUrl && !status?.(indexUrl)) {
        net.seen.push(indexUrl);
        return Response.json(listedKeys);
      }
      return net.fetchImpl(input, init);
    }) as unknown as typeof fetch;
    return { fetchImpl, seen: net.seen };
  };

  const missingTile = withIndex(url => url === listedUrl ? 404 : undefined);
  await expect(syncPack(deps(missingTile.fetchImpl, caches), pack.id, live)).rejects.toThrow('404');
  const incomplete = (await db.get('packs', pack.id))!;
  expect(incomplete.whole).toBe(false);
  expect(packWhole(incomplete, airspaceRelease.tag, NOW)).toBe(false);
  expect(packMap(incomplete)).toBe(false);
  expect(missingTile.seen).toContain(indexUrl);
  expect(missingTile.seen).toContain(listedUrl);
  expect(missingTile.seen).not.toContain(unlistedUrl);
  expect(caches.stores.get(ASSET_CACHE)?.has(indexUrl)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(listedUrl)).toBe(false);

  // 3. Resync once listed tile returns 200 recovers to whole: true without re-fetching cached tiles.json or unlisted tiles.
  const recovered = withIndex();
  const done = await syncPack(deps(recovered.fetchImpl, caches), pack.id, live);
  expect(done.whole).toBe(true);
  expect(packWhole(done, airspaceRelease.tag, NOW)).toBe(true);
  expect(packMap(done)).toBe(true);
  expect(recovered.seen).toContain(listedUrl);
  expect(recovered.seen).not.toContain(indexUrl);
  expect(recovered.seen).not.toContain(unlistedUrl);
  expect(caches.stores.get(ASSET_CACHE)?.has(listedUrl)).toBe(true);

  // 4. Subsequent idle sync costs only catalog and basemap TileJSON.
  const idle = withIndex();
  await syncPack(deps(idle.fetchImpl, caches), pack.id, live);
  expect(idle.seen).toEqual([`${API}/v1/catalog`, VECTOR_TILEJSON_URL]);
});

it('repairs an invalid cached airspace index before calculating what is needed', async () => {
  airspaceRelease.tag = 'current';
  const index = 'https://app.test/airspace/current/tiles.json';
  const net = network({ buildId: A });
  let keys: number[] = [-1];
  const env = deps(async (input, init) => String(input).startsWith(index) ? Response.json(keys) : net.fetchImpl(input, init));
  const cache = await env.caches.open(ASSET_CACHE);
  await cache.put(index, Response.json([]));
  const pack = await createPack(db, { name: 'Alps', bounds: BOUNDS }, NOW);
  await expect(syncPack(env, pack.id, live)).rejects.toThrow('invalid');
  expect((await db.get('packs', pack.id))?.whole).toBe(false);
  keys = [airspaceTileKey(66, 45)];
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);
  expect(net.seen).toContain('https://app.test/airspace/current/7/66/45.pbf');
});

it.each(plans)('rejects a listed airspace tile containing HTML and repairs damaged shared bytes with $name sync', async ({ sync }) => {
  airspaceRelease.tag = 'current';
  const tile = 'https://app.test/airspace/current/7/66/45.pbf';
  const net = network({ buildId: A });
  let invalid = true;
  const env = deps(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/tiles.json')) return Response.json([airspaceTileKey(66, 45)]);
    if (invalid && url.startsWith(tile)) return new Response('<html/>', { headers: { 'content-type': 'text/html' } });
    return net.fetchImpl(input, init);
  });
  const cache = await env.caches.open(ASSET_CACHE);
  const pack = await createPack(db, { name: 'Alps', bounds: BOUNDS }, NOW);
  await expect(sync(env, pack.id, live)).rejects.toThrow('invalid');
  expect(await cache.match(tile)).toBeUndefined();
  expect(await db.get('packs', pack.id)).toMatchObject({ whole: false, map: false });
  invalid = false;
  const peer = await createPack(db, { name: 'Peer', bounds: BOUNDS }, NOW);
  for (const { id } of [pack, peer]) expect((await sync(env, id, live)).whole).toBe(true);
  const bytes = await (await cache.match(tile))!.arrayBuffer();
  await cache.put(tile, new Response(bytes.slice(0, 5)));
  invalid = true;
  await expect(sync(env, pack.id, live)).rejects.toThrow('invalid');
  for (const { id } of [pack, peer]) expect(await db.get('packs', id)).toMatchObject({ whole: false, map: false });
  invalid = false;
  expect((await sync(env, pack.id, live)).whole).toBe(true);
  expect(net.seen).toContain(`${tile}?repair`);
  expect(await (await cache.match(tile))!.arrayBuffer()).toEqual(bytes);
});

it('allows 404 and 204 on open-sea vector, terrain, and glyph assets while skipping unlisted airspace tiles', async () => {
  airspaceRelease.tag = 'airspace-2026-12-14-7';
  const indexUrl = `https://app.test/airspace/${airspaceRelease.tag}/tiles.json`;
  const unlistedUrl = `https://app.test/airspace/${airspaceRelease.tag}/7/66/46.pbf`;
  const listedKeys = [airspaceTileKey(66, 45)];
  const glyphSample = GLYPHS_URL.replace('{fontstack}', encodeURIComponent('Noto Sans Regular')).replace('{range}', '1024-1279');

  const urls = packAssetUrls(BOUNDS, 'https://tiles.test/v1/{z}/{x}/{y}.pbf', site());
  const vector404 = urls.find(url => url.startsWith('https://tiles.test/v1/13/'))!;
  const vector204 = urls.find(url => url.startsWith('https://tiles.test/v1/13/') && url !== vector404)!;
  const terrain404 = urls.find(isTerrain)!;

  const net = network({
    buildId: A,
    status: url => url === vector404 || url === terrain404 ? 404 : url === vector204 || url === glyphSample ? 204 : undefined
  });
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === indexUrl) {
      net.seen.push(indexUrl);
      return Response.json(listedKeys);
    }
    return net.fetchImpl(input, init);
  }) as unknown as typeof fetch;

  const caches = cacheStorage();
  const pack = await createPack(db, { id: 'coastal', name: 'Coast', bounds: BOUNDS }, NOW);
  const done = await syncPack(deps(fetchImpl, caches), pack.id, live);
  expect(done.whole).toBe(true);
  expect(packMap(done)).toBe(true);
  expect(net.seen).not.toContain(unlistedUrl);
  // Sparse 404/204 assets are not cached as empty responses.
  expect(caches.stores.get(ASSET_CACHE)?.has(vector404)).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has(vector204)).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has(terrain404)).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has(glyphSample)).toBe(false);

  // Without an airspace release, zero airspace URLs are requested.
  airspaceRelease.tag = '';
  const noAirspaceNet = network({ buildId: A });
  const noAirspacePack = await createPack(db, { id: 'no-airspace', name: 'Alps', bounds: BOUNDS }, NOW);
  const noAirspaceDone = await syncPack(deps(noAirspaceNet.fetchImpl), noAirspacePack.id, live);
  expect(noAirspaceDone.whole).toBe(true);
  expect(noAirspaceNet.seen.some(url => url.includes('/airspace/'))).toBe(false);
});

it('re-fetches airspace assets when the airspace release changes, preserves old cache on failed replacement, and prunes old cache after success', async () => {
  const tagV1 = 'airspace-2026-12-14-7';
  const tagV2 = 'airspace-2026-12-20-1';
  const listedKeys = [airspaceTileKey(66, 45)];
  const v1Index = `https://app.test/airspace/${tagV1}/tiles.json`;
  const v1Tile = `https://app.test/airspace/${tagV1}/7/66/45.pbf`;
  const v2Index = `https://app.test/airspace/${tagV2}/tiles.json`;
  const v2Tile = `https://app.test/airspace/${tagV2}/7/66/45.pbf`;

  const withAirspace = (status?: (url: string) => number | undefined) => {
    const net = network({ buildId: A, status });
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if ((url === v1Index || url === v2Index) && !status?.(url)) {
        net.seen.push(url);
        return Response.json(listedKeys);
      }
      return net.fetchImpl(input, init);
    }) as unknown as typeof fetch;
    return { fetchImpl, seen: net.seen };
  };

  airspaceRelease.tag = tagV1;
  const caches = cacheStorage();
  const pack = await createPack(db, { id: 'airspace-upgrade', name: 'Alps', bounds: BOUNDS }, NOW);
  const initial = await syncPack(deps(withAirspace().fetchImpl, caches), pack.id, live);
  expect(initial.airspaceTag).toBe(tagV1);
  expect(initial.airspaceFormat).toBe(TILE_FORMAT);
  expect(initial.siteVersion).toBe(INITIAL_SITE_VERSION);
  expect(packWhole(initial, airspaceRelease.tag, NOW)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Tile)).toBe(true);

  // Shell upgrades to a new airspace release: stored pack is immediately no longer whole.
  airspaceRelease.tag = tagV2;
  expect(packWhole(initial, airspaceRelease.tag, NOW)).toBe(false);

  // Failed replacement (new tile 404): rejects, pack stays not whole, and v1 assets remain in ASSET_CACHE.
  const failed = withAirspace(url => url === v2Tile ? 404 : undefined);
  await expect(syncPack(deps(failed.fetchImpl, caches), pack.id, live)).rejects.toThrow('404');
  const afterFail = (await db.get('packs', pack.id))!;
  expect(afterFail.airspaceTag).toBe(tagV1);
  expect(packWhole(afterFail, airspaceRelease.tag, NOW)).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Tile)).toBe(true);

  // Device-served fallback (DEVICE_HEADER) for a new version is rejected and never cached under the new URL.
  const deviceFallback = withAirspace();
  const deviceFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === v2Tile) return new Response('old-air-bytes', { status: 200, headers: { [DEVICE_HEADER]: '1' } });
    return deviceFallback.fetchImpl(input, init);
  }) as unknown as typeof fetch;
  await expect(syncPack(deps(deviceFetch, caches), pack.id, live)).rejects.toThrow('Failed to fetch');
  expect(caches.stores.get(ASSET_CACHE)?.has(v2Tile)).toBe(false);
  expect(packWhole((await db.get('packs', pack.id))!, airspaceRelease.tag, NOW)).toBe(false);

  // Successful replacement sync fetches v2 tile, updates airspaceTag, restores readiness, and prunes v1 assets.
  const upgradedNet = withAirspace();
  const upgraded = await syncPack(deps(upgradedNet.fetchImpl, caches), pack.id, live);
  expect(upgraded.airspaceTag).toBe(tagV2);
  expect(upgraded.airspaceFormat).toBe(TILE_FORMAT);
  expect(packWhole(upgraded, airspaceRelease.tag, NOW)).toBe(true);
  expect(upgradedNet.seen).toContain(v2Tile);
  expect(caches.stores.get(ASSET_CACHE)?.has(v2Index)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v2Tile)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Tile)).toBe(false);

  // Switching to no airspace release invalidates readiness, syncs without airspace requests, and prunes v2 assets.
  airspaceRelease.tag = '';
  expect(packWhole(upgraded, airspaceRelease.tag, NOW)).toBe(false);
  const emptyNet = withAirspace();
  const cleared = await syncPack(deps(emptyNet.fetchImpl, caches), pack.id, live);
  expect(cleared.airspaceTag).toBe('');
  expect(cleared.airspaceFormat).toBeUndefined();
  expect(packWhole(cleared, airspaceRelease.tag, NOW)).toBe(true);
  expect(emptyNet.seen.some(url => url.includes('/airspace/'))).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has(v2Index)).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has(v2Tile)).toBe(false);
});

it('re-fetches site assets on SITE_TILES.version change and preserves old cache on failed replacement', async () => {
  const siteV1Urls = packAssetUrls(BOUNDS, 'https://tiles.test/v1/{z}/{x}/{y}.pbf', site())
    .filter(url => url.startsWith(`https://app.test/sites/${INITIAL_SITE_VERSION}/`));
  const v1Index = `https://app.test/sites/${INITIAL_SITE_VERSION}/index.json`;
  const v1Tile = siteV1Urls.find(url => !url.endsWith('/index.json'))!;

  const caches = cacheStorage();
  const pack = await createPack(db, { id: 'site-upgrade', name: 'Alps', bounds: BOUNDS }, NOW);
  const initial = await syncPack(deps(network({ buildId: A }).fetchImpl, caches), pack.id, live);
  expect(initial.siteVersion).toBe(INITIAL_SITE_VERSION);
  expect(initial.airspaceTag).toBe('');
  expect(packWhole(initial, airspaceRelease.tag, NOW)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Tile)).toBe(true);

  // Shell upgrades to a new SITE_TILES.version: stored pack is immediately no longer whole.
  siteRelease.version = 'site-v2-next';
  const v2Index = 'https://app.test/sites/site-v2-next/index.json';
  const v2Tile = v1Tile.replace(INITIAL_SITE_VERSION, 'site-v2-next');
  expect(packWhole(initial, airspaceRelease.tag, NOW)).toBe(false);

  // Failed replacement (new site index 404): rejects, pack stays not whole, and v1 site assets stay cached.
  const failed = network({ buildId: A, status: url => url === v2Index ? 404 : undefined });
  await expect(syncPack(deps(failed.fetchImpl, caches), pack.id, live)).rejects.toThrow('404');
  const afterFail = (await db.get('packs', pack.id))!;
  expect(afterFail.siteVersion).toBe(INITIAL_SITE_VERSION);
  expect(packWhole(afterFail, airspaceRelease.tag, NOW)).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Tile)).toBe(true);

  // Successful replacement fetches the missing v2 site index, updates siteVersion, restores readiness, and prunes v1 site assets.
  expect(failed.seen).toContain(v2Index);
  expect(failed.seen).toContain(v2Tile);
  const upgradedNet = network({ buildId: A });
  const upgraded = await syncPack(deps(upgradedNet.fetchImpl, caches), pack.id, live);
  expect(upgraded.siteVersion).toBe('site-v2-next');
  expect(packWhole(upgraded, airspaceRelease.tag, NOW)).toBe(true);
  expect(upgradedNet.seen).toContain(v2Index);
  expect(caches.stores.get(ASSET_CACHE)?.has(v2Index)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v2Tile)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Tile)).toBe(false);
});

it('keeps old generation assets in ASSET_CACHE while another pack has not yet upgraded', async () => {
  const farBounds: GeographicBounds = [100, 10, 101, 11];
  const caches = cacheStorage();
  const alps = await createPack(db, { id: 'gen-alps', name: 'Alps', bounds: BOUNDS }, NOW);
  const far = await createPack(db, { id: 'gen-far', name: 'Far', bounds: farBounds }, NOW);

  await syncPack(deps(network({ buildId: A }).fetchImpl, caches), alps.id, live);
  await syncPack(deps(network({ buildId: A, area: { bounds: farBounds, detail: [] } }).fetchImpl, caches), far.id, live);
  const v1Index = `https://app.test/sites/${INITIAL_SITE_VERSION}/index.json`;
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(true);

  // Upgrade SITE_TILES.version and sync only the first pack: v1 assets stay cached while the second pack lags.
  siteRelease.version = 'site-v2-multi';
  const tile = terrainUrls(farBounds).find(url => url.includes('/10/'))!;
  await (await caches.open(ASSET_CACHE)).put(tile, new Response('broken'));
  const miss = network({ buildId: A, area: { bounds: farBounds, detail: [] }, status: url => url === `${tile}?repair` ? 404 : undefined });
  await expect(syncPack(deps(miss.fetchImpl, caches), far.id, live)).rejects.toThrow('404');
  expect(await db.get('packs', far.id)).toMatchObject({ siteVersion: INITIAL_SITE_VERSION, map: false, whole: false });
  await syncPack(deps(network({ buildId: A }).fetchImpl, caches), alps.id, live);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has('https://app.test/sites/site-v2-multi/index.json')).toBe(true);

  // Once the second pack upgrades, v1 assets are pruned.
  await syncPack(deps(network({ buildId: A, area: { bounds: farBounds, detail: [] } }).fetchImpl, caches), far.id, live);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has('https://app.test/sites/site-v2-multi/index.json')).toBe(true);
});

it('estimates static assets including airspace, sites, fonts, and sprites, and dedupes cached assets', () => {
  const template = 'https://tiles.test/v1/{z}/{x}/{y}.pbf';
  const withoutAirspace = estimateAssetBytes(BOUNDS, site(), { vectorTemplate: template });
  airspaceRelease.tag = 'airspace-v1';
  const withAirspace = estimateAssetBytes(BOUNDS, site(), { vectorTemplate: template });
  expect(withAirspace).toBeGreaterThan(withoutAirspace);

  // Caching all assets for the area reduces the incremental estimate to zero.
  const allUrls = packAssetUrls(BOUNDS, template, site());
  expect(estimateAssetBytes(BOUNDS, site(), { cached: new Set(allUrls), vectorTemplate: template })).toBe(0);

  // Caching only shared assets (sites index, airspace index, fonts, sprites) still leaves tiles to download.
  const sharedOnly = new Set(allUrls.filter(url => url.includes('/index.json') || url.includes('/tiles.json') || url.includes('/fonts/') || url.includes('/sprites/')));
  const delta = estimateAssetBytes(BOUNDS, site(), { cached: sharedOnly, vectorTemplate: template });
  expect(delta).toBeGreaterThan(0);
  expect(delta).toBeLessThan(withAirspace);
});
