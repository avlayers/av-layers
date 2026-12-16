import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GeographicBounds } from '@av/contracts/geometry';
import { encodeRoutePack, joinRoutePacks, ROUTE_LAYERS, ROUTE_PACKS_MAX_BYTES, routePackCells, routePackDataBytes, routePackDays, routePackSurface } from '@av/contracts/route-pack';
import { fieldStrides, liftOverviewStrides, overviewStrides, type FrameLayout } from '@av/contracts/wind-data';
import { packTiles } from '@av/client/pack-plan';
import { renderedFrames } from '@av/contracts/publication';
import { fixturePointSample, fixtureProfileResponse } from '../../../../../tests/client-point-fixture';
import { fixtureLatest, fixtureManifestV5 } from '../../../../../tests/forecast-fixture';
import { GLYPHS_URL, SPRITE_URL, VECTOR_TILEJSON_URL } from '../map/basemap';
import { isTerrain } from '../map/dem';
import { tileKey as airspaceTileKey } from '../airspace/airspace-format';
import { SITE_TILES } from '../sites/site-tiles';
import { estimateAssetBytes, packAssetUrls, vectorMaxZoom } from './pack-assets';
import { createPack, deletePack, syncPack, type PackDownloadDeps } from './pack-download';
import { ASSET_CACHE, heldBuilds, openPackStore, packMap, PackQuotaError, packWhole, type PackStore } from './pack-store';

vi.mock('../../app/services', () => ({ get apiBaseUrl() { return API; } }));
const airspaceRelease = vi.hoisted(() => ({ tag: '' }));
const siteRelease = vi.hoisted(() => ({ version: '' }));
vi.mock('../airspace/airspace-release', () => ({ get AIRSPACE_TAG() { return airspaceRelease.tag; }, AIRSPACE_MIN_ZOOM: 7 }));
vi.mock('../sites/site-tiles', async () => {
  const actual = await vi.importActual<{ SITE_TILES: { readonly version: string; readonly keys: readonly number[] } }>('../sites/site-tiles');
  siteRelease.version = actual.SITE_TILES.version;
  return { SITE_TILES: { get version() { return siteRelease.version; }, keys: actual.SITE_TILES.keys } };
});
const INITIAL_SITE_VERSION = SITE_TILES.version;

const API = 'https://api.test', BOUNDS: GeographicBounds = [6, 45, 7, 46];
const A = '20261030T000000Z-00000000-0000-4000-8000-000000000000';
const sha = 'a'.repeat(64), shards = [{ bytes: 1, count: 1 }];
const manifests = new Map<string, ReturnType<typeof fixtureManifestV5>>();
const manifestOf = (buildId: string, cycle = '2026-10-30T00:00:00.000Z') => manifests.get(buildId) ?? manifests.set(buildId, fixtureManifestV5({ buildId, cycle, mapData: { sha256: sha, bytes: 100 } })).get(buildId)!;
const gridsOf = (manifest: ReturnType<typeof manifestOf>) => ({ native: manifest.surfaces.find(surface => surface.kind === 'native')!.grid, fine: manifest.surfaces.find(surface => surface.kind === 'fine')!.grid });
const layoutOf = (manifest: ReturnType<typeof manifestOf>): FrameLayout => {
  const { native, fine } = gridsOf(manifest);
  return { version: 5, levels: 4, tileSize: 16, fineTileSize: 64, wind: shards, fine: shards,
    overview: overviewStrides(native).map(stride => ({ stride, shards })), lift: liftOverviewStrides(fine).map(stride => ({ stride, shards })),
    fields: [{ layer: 'precip-rate', scale: 100, offset: 0, levels: fieldStrides(native).map(stride => ({ stride })), shards }] };
};

/** `caches` held in memory. */
function cacheStorage() {
  const stores = new Map<string, Map<string, Response>>();
  const storage = {
    stores,
    open: async (name: string) => {
      const store = stores.get(name) ?? stores.set(name, new Map()).get(name)!;
      return {
        match: async (url: string) => store.get(url)?.clone(),
        put: async (url: string, response: Response) => { store.set(url, response); },
        keys: async () => [...store.keys()].map(url => ({ url })),
        delete: async (url: string) => store.delete(url)
      } as unknown as Cache;
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name)
  };
  return storage as typeof storage & CacheStorage;
}

/** The byte a chunk of a frame is filled with. */
const chunkFill = (frame: number, tile: number): number => (frame * 37 + tile) % 251;

/** A route pack of no layers that names its run, block and day. */
const routePackBytes = (buildId: string, block: string, day: string): Uint8Array<ArrayBuffer> => encodeRoutePack({ version: 1, buildId, block: block.split(',').map(Number) as [number, number], columns: 1, rows: 1, frames: [`day-${day}`], layers: [], scales: [], values: new Int16Array(0), flags: new Uint8Array(0) }) as Uint8Array<ArrayBuffer>;

/** An API with one model whose latest run is `buildId`, and the basemap hosts. Counts requests by URL. */
function network(state: { buildId: string; packs?: boolean; series?: number; routePacks?: boolean | 'swapped' | 'none'; area?: { bounds: GeographicBounds; detail: GeographicBounds[] }; cycle?: string; catalog?: unknown[]; rolledBackFrom?: string[]; fail?: (url: string) => boolean; status?: (url: string) => number | undefined }) {
  const seen: string[] = [], past: string[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    seen.push(url);
    if (init?.cache === 'no-store') past.push(url);
    if (state.fail?.(url)) throw new TypeError('Failed to fetch');
    const status = state.status?.(url);
    if (status) return new Response(null, { status });
    const manifest = manifestOf(state.buildId, state.cycle), root = `${API}/v1/models/gfs/runs/${state.buildId}`;
    if (url === `${API}/v1/catalog`) return Response.json({ models: state.catalog ?? [{ model: 'gfs', available: true, nominalDxMeters: 27_800, bounds: [-180, -55, 180, 65], latestBuildId: state.buildId }] });
    if (url === `${API}/v1/models/gfs/latest?expand=manifest`) {
      const latest = fixtureLatest(manifest, API);
      return Response.json({ ...latest, pointer: { ...latest.pointer, rolledBackFrom: state.rolledBackFrom } });
    }
    if (url === `${root}/data-layout`) return Response.json(layoutOf(manifest));
    const frames = manifest.frames.map(frame => frame.id);
    let planned: ReturnType<typeof packTiles> | undefined;
    const tiles = () => planned ??= packTiles(layoutOf(manifest), gridsOf(manifest), state.area?.bounds ?? BOUNDS, { detail: state.area?.detail });
    const span = (frame: string, kind: string, first: number, last: number): Uint8Array => {
      const bytes = tiles().find(tile => tile.kind === kind)!.bytes, body = new Uint8Array((last - first + 1) * bytes);
      for (let tile = first; tile <= last; tile++) body.fill(chunkFill(frames.indexOf(frame), tile), (tile - first) * bytes, (tile - first + 1) * bytes);
      return body;
    };
    // A run with a series copy, which never holds native wind: fine in windows of `state.series` frames and the other kinds in twice as many, each chunk as its frames in order.
    const size = (kind: string) => state.series! * (kind === 'fine' ? 1 : 2);
    if (state.series && url === `${root}/series`) return Response.json({ frames, kinds: [...new Set(tiles().map(tile => tile.kind))].filter(kind => kind !== 'wind').map(kind => ({ kind, chunkBytes: tiles().find(tile => tile.kind === kind)!.bytes, window: size(kind) })) });
    const windowed = /\/series\/pack\?runs=(.+)$/.exec(url);
    if (state.series && url.startsWith(root) && windowed) {
      const body = windowed[1]!.split(',').flatMap(run => {
        const [kind, window, chunks] = run.split(':') as [string, string, string], [first, last = first] = chunks.split('-').map(Number) as [number, number?];
        const within = frames.slice(Number(window) * size(kind), (Number(window) + 1) * size(kind));
        return kind === 'wind' || !within.length ? [NaN] : Array.from({ length: last - first + 1 }, (_, i) => within.flatMap(frame => [...span(frame, kind, first + i, first + i)])).flat();
      });
      // The API's limits: 32 runs, a 2,048-character query, 512 KiB; and no native wind or window past the last.
      if (windowed[1]!.length > 2048 || windowed[1]!.split(',').length > 32 || body.length > 512 * 1024) return Response.json({ title: 'invalid-parameter' }, { status: 400 });
      return body.some(Number.isNaN) ? Response.json({ title: 'unknown-resource' }, { status: 404 }) : new Response(Uint8Array.from(body));
    }
    const pack = /\/data\/([^/]+)\/pack\?spans=(.+)$/.exec(url);
    if (url.startsWith(root) && pack) {
      // A frame pack is 404 when the API has no such route, or lacks any span it names.
      const spans = pack[2]!.split(',').map(item => /^([a-z0-9-]+):(\d+)(?:-(\d+))?$/.exec(item)!), urls = spans.map(item => `${root}/data/${pack[1]}/${item[1]}/${item[2]}${item[3] ? `-${item[3]}` : ''}`);
      // What a test says of a span holds for the pack that names it.
      if (urls.some(item => state.fail?.(item))) throw new TypeError('Failed to fetch');
      const refused = urls.map(item => state.status?.(item)).find(Boolean);
      if (state.packs === false) return Response.json({ title: 'not-found' }, { status: 404 });
      if (refused) return Response.json({ title: 'unknown-resource' }, { status: refused });
      return new Response(Uint8Array.from(spans.flatMap(item => [...span(pack[1]!, item[1]!, Number(item[2]), Number(item[3] ?? item[2]))])));
    }
    const chunk = /\/data\/([^/]+)\/([a-z0-9-]+)\/(\d+)(?:-(\d+))?$/.exec(url);
    if (url.startsWith(root) && chunk) return new Response(span(chunk[1]!, chunk[2]!, Number(chunk[3]), Number(chunk[4] ?? chunk[3])) as Uint8Array<ArrayBuffer>);
    if (url.startsWith(`${root}/data/`)) return Response.json({ frame: url });
    // Route packs, alone and (`state.routePacks`) several of a day together, at most 8, each as its length and its bytes.
    const routePack = (block: string, day: string) => routePackBytes(state.buildId, block, day);
    const alone = /\/route-pack\?block=(\d+,\d+)&day=(\d+)(?:&version=2)?$/.exec(url), together = /\/route-packs\?blocks=([\d,;]+)&day=(\d+)(?:&version=2)?$/.exec(url);
    if (state.routePacks !== 'none' && url.startsWith(root) && alone) return new Response(routePack(alone[1]!, alone[2]!));
    if (state.routePacks && state.routePacks !== 'none' && url.startsWith(root) && together) {
      const blocks = together[1]!.split(';');
      // The API's limits: 8 different blocks, of 512 KiB of values together.
      const grid = routePackSurface(manifest.surfaces)!.grid, count = routePackDays(renderedFrames(manifest), grid)[Number(together[2])]![1], layers = ROUTE_LAYERS.filter(layer => manifest.layers.includes(layer)).length;
      const bytes = blocks.reduce((sum, block) => { const [across, down] = routePackCells(grid, block.split(',').map(Number) as [number, number]); return sum + routePackDataBytes(layers, count, across * down); }, 0);
      if (blocks.length > 8 || new Set(blocks).size !== blocks.length || bytes > ROUTE_PACKS_MAX_BYTES) return Response.json({ title: 'invalid-parameter' }, { status: 400 });
      if (state.routePacks === 'swapped') blocks.reverse();
      return new Response(joinRoutePacks(blocks.map(block => routePack(block, together[2]!))));
    }
    if (url.startsWith(`${root}/sample?`)) return Response.json(fixturePointSample({ manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt) }, url));
    if (url.startsWith(`${root}/profile?`)) return Response.json(fixtureProfileResponse({ manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt) }, url));
    if (url === VECTOR_TILEJSON_URL) return Response.json({ tiles: ['https://tiles.test/v1/{z}/{x}/{y}.pbf'], maxzoom: 14 });
    if (url.startsWith(API)) return new Response(null, { status: 404 });
    return new Response('asset');
  });
  return { fetchImpl, seen, past };
}

let db: PackStore;
beforeEach(async () => { db = await openPackStore(); });
afterEach(async () => { airspaceRelease.tag = ''; siteRelease.version = INITIAL_SITE_VERSION; db.close(); await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; }); });

const NOW = Date.parse('2026-10-30T00:30:00.000Z');
const deps = (fetchImpl: typeof fetch, caches = cacheStorage()): PackDownloadDeps & { caches: ReturnType<typeof cacheStorage> } => ({ api: API, origin: 'https://app.test', store: db, caches, fetch: fetchImpl, now: () => NOW });
const live = new AbortController().signal;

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
  expect(tiles(net.seen).sort()).toEqual(tiles(packAssetUrls(BOUNDS, 'https://tiles.test/v1/{z}/{x}/{y}.pbf', 'https://app.test')).sort());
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
  expect(packWhole((await db.get('packs', pack.id))!, NOW)).toBe(false);
  expect(packMap((await db.get('packs', pack.id))!)).toBe(false);
  // The terrain arrives: the map is held.
  const whole = await syncPack(deps(network({ buildId: A }).fetchImpl, env.caches), pack.id, live);
  expect([whole.whole, packMap(whole)]).toEqual([true, true]);
}, 20_000);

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

  // Deleting the wide pack restores z13 maxzoom for the surviving launch pack.
  await deletePack(env, wide.id);
  expect((await tileJson()).maxzoom).toBe(13);
  expect(env.caches.stores.get(ASSET_CACHE)!.get(VECTOR_TILEJSON_URL)!.headers.get('x-av-revalidate')).toBe('1');
});

it('fails pack completion on 404 or 204 for required site and sprite assets and recovers on resync', async () => {
  const siteUrls = packAssetUrls(BOUNDS, 'https://tiles.test/v1/{z}/{x}/{y}.pbf', 'https://app.test')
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
    expect(packWhole(incomplete, NOW)).toBe(false);
    expect(packMap(incomplete)).toBe(false);
    expect(caches.stores.get(ASSET_CACHE)?.has(missingUrl)).toBe(false);

    // Resync once the required asset returns 200 recovers cleanly to whole: true.
    const recovered = network({ buildId: A });
    const done = await syncPack(deps(recovered.fetchImpl, caches), pack.id, live);
    expect(done.whole).toBe(true);
    expect(packWhole(done, NOW)).toBe(true);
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
  expect(packWhole((await db.get('packs', pack.id))!, NOW)).toBe(false);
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
  expect(packWhole(incomplete, NOW)).toBe(false);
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
  expect(packWhole(done, NOW)).toBe(true);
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

it('allows 404 and 204 on open-sea vector, terrain, and glyph assets while skipping unlisted airspace tiles', async () => {
  airspaceRelease.tag = 'airspace-2026-12-14-7';
  const indexUrl = `https://app.test/airspace/${airspaceRelease.tag}/tiles.json`;
  const unlistedUrl = `https://app.test/airspace/${airspaceRelease.tag}/7/66/46.pbf`;
  const listedKeys = [airspaceTileKey(66, 45)];
  const glyphSample = GLYPHS_URL.replace('{fontstack}', encodeURIComponent('Noto Sans Regular')).replace('{range}', '1024-1279');

  const urls = packAssetUrls(BOUNDS, 'https://tiles.test/v1/{z}/{x}/{y}.pbf', 'https://app.test');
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

  // When AIRSPACE_TAG is empty, zero airspace URLs are requested.
  airspaceRelease.tag = '';
  const noAirspaceNet = network({ buildId: A });
  const noAirspacePack = await createPack(db, { id: 'no-airspace', name: 'Alps', bounds: BOUNDS }, NOW);
  const noAirspaceDone = await syncPack(deps(noAirspaceNet.fetchImpl), noAirspacePack.id, live);
  expect(noAirspaceDone.whole).toBe(true);
  expect(noAirspaceNet.seen.some(url => url.includes('/airspace/'))).toBe(false);
});

it('re-fetches airspace assets on AIRSPACE_TAG change, preserves old cache on failed replacement, and prunes old cache after success', async () => {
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
  expect(initial.siteVersion).toBe(INITIAL_SITE_VERSION);
  expect(packWhole(initial, NOW)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Tile)).toBe(true);

  // Shell upgrades to a new AIRSPACE_TAG: stored pack is immediately no longer whole.
  airspaceRelease.tag = tagV2;
  expect(packWhole(initial, NOW)).toBe(false);

  // Failed replacement (new tile 404): rejects, pack stays not whole, and v1 assets remain in ASSET_CACHE.
  const failed = withAirspace(url => url === v2Tile ? 404 : undefined);
  await expect(syncPack(deps(failed.fetchImpl, caches), pack.id, live)).rejects.toThrow('404');
  const afterFail = (await db.get('packs', pack.id))!;
  expect(afterFail.airspaceTag).toBe(tagV1);
  expect(packWhole(afterFail, NOW)).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Tile)).toBe(true);

  // Successful replacement sync fetches v2 tile, updates airspaceTag, restores readiness, and prunes v1 assets.
  const upgradedNet = withAirspace();
  const upgraded = await syncPack(deps(upgradedNet.fetchImpl, caches), pack.id, live);
  expect(upgraded.airspaceTag).toBe(tagV2);
  expect(packWhole(upgraded, NOW)).toBe(true);
  expect(upgradedNet.seen).toContain(v2Tile);
  expect(caches.stores.get(ASSET_CACHE)?.has(v2Index)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v2Tile)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Tile)).toBe(false);

  // Switching to empty AIRSPACE_TAG invalidates readiness, syncs without airspace requests, and prunes v2 assets.
  airspaceRelease.tag = '';
  expect(packWhole(upgraded, NOW)).toBe(false);
  const emptyNet = withAirspace();
  const cleared = await syncPack(deps(emptyNet.fetchImpl, caches), pack.id, live);
  expect(cleared.airspaceTag).toBe('');
  expect(packWhole(cleared, NOW)).toBe(true);
  expect(emptyNet.seen.some(url => url.includes('/airspace/'))).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has(v2Index)).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has(v2Tile)).toBe(false);
});

it('re-fetches site assets on SITE_TILES.version change and preserves old cache on failed replacement', async () => {
  const siteV1Urls = packAssetUrls(BOUNDS, 'https://tiles.test/v1/{z}/{x}/{y}.pbf', 'https://app.test')
    .filter(url => url.startsWith(`https://app.test/sites/${INITIAL_SITE_VERSION}/`));
  const v1Index = `https://app.test/sites/${INITIAL_SITE_VERSION}/index.json`;
  const v1Tile = siteV1Urls.find(url => !url.endsWith('/index.json'))!;

  const caches = cacheStorage();
  const pack = await createPack(db, { id: 'site-upgrade', name: 'Alps', bounds: BOUNDS }, NOW);
  const initial = await syncPack(deps(network({ buildId: A }).fetchImpl, caches), pack.id, live);
  expect(initial.siteVersion).toBe(INITIAL_SITE_VERSION);
  expect(initial.airspaceTag).toBe('');
  expect(packWhole(initial, NOW)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Tile)).toBe(true);

  // Shell upgrades to a new SITE_TILES.version: stored pack is immediately no longer whole.
  siteRelease.version = 'site-v2-next';
  const v2Index = 'https://app.test/sites/site-v2-next/index.json';
  const v2Tile = v1Tile.replace(INITIAL_SITE_VERSION, 'site-v2-next');
  expect(packWhole(initial, NOW)).toBe(false);

  // Failed replacement (new site index 404): rejects, pack stays not whole, and v1 site assets stay cached.
  const failed = network({ buildId: A, status: url => url === v2Index ? 404 : undefined });
  await expect(syncPack(deps(failed.fetchImpl, caches), pack.id, live)).rejects.toThrow('404');
  const afterFail = (await db.get('packs', pack.id))!;
  expect(afterFail.siteVersion).toBe(INITIAL_SITE_VERSION);
  expect(packWhole(afterFail, NOW)).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Tile)).toBe(true);

  // Successful replacement fetches the missing v2 site index, updates siteVersion, restores readiness, and prunes v1 site assets.
  expect(failed.seen).toContain(v2Index);
  expect(failed.seen).toContain(v2Tile);
  const upgradedNet = network({ buildId: A });
  const upgraded = await syncPack(deps(upgradedNet.fetchImpl, caches), pack.id, live);
  expect(upgraded.siteVersion).toBe('site-v2-next');
  expect(packWhole(upgraded, NOW)).toBe(true);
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
  await syncPack(deps(network({ buildId: A }).fetchImpl, caches), alps.id, live);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(true);
  expect(caches.stores.get(ASSET_CACHE)?.has('https://app.test/sites/site-v2-multi/index.json')).toBe(true);

  // Once the second pack upgrades, v1 assets are pruned.
  await syncPack(deps(network({ buildId: A, area: { bounds: farBounds, detail: [] } }).fetchImpl, caches), far.id, live);
  expect(caches.stores.get(ASSET_CACHE)?.has(v1Index)).toBe(false);
  expect(caches.stores.get(ASSET_CACHE)?.has('https://app.test/sites/site-v2-multi/index.json')).toBe(true);
});

it('estimates static assets including airspace, sites, fonts, and sprites, and dedupes cached assets', () => {
  const origin = 'https://app.test', template = 'https://tiles.test/v1/{z}/{x}/{y}.pbf';
  const withoutAirspace = estimateAssetBytes(BOUNDS, { origin, vectorTemplate: template });
  airspaceRelease.tag = 'airspace-v1';
  const withAirspace = estimateAssetBytes(BOUNDS, { origin, vectorTemplate: template });
  expect(withAirspace).toBeGreaterThan(withoutAirspace);

  // Caching all assets for the area reduces the incremental estimate to zero.
  const allUrls = packAssetUrls(BOUNDS, template, origin);
  expect(estimateAssetBytes(BOUNDS, { cached: new Set(allUrls), origin, vectorTemplate: template })).toBe(0);

  // Caching only shared assets (sites index, airspace index, fonts, sprites) still leaves tiles to download.
  const sharedOnly = new Set(allUrls.filter(url => url.includes('/index.json') || url.includes('/tiles.json') || url.includes('/fonts/') || url.includes('/sprites/')));
  const delta = estimateAssetBytes(BOUNDS, { cached: sharedOnly, origin, vectorTemplate: template });
  expect(delta).toBeGreaterThan(0);
  expect(delta).toBeLessThan(withAirspace);
});
