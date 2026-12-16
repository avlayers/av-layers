import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GeographicBounds } from '@av/contracts/geometry';
import { encodeRoutePack, joinRoutePacks, ROUTE_LAYERS, ROUTE_PACK_SIDE, ROUTE_PACKS_MAX_BYTES, routePackCells, routePackDataBytes, routePackDays, routePackSurface } from '@av/contracts/route-pack';
import { fieldStrides, liftOverviewStrides, overviewStrides, type FrameLayout } from '@av/contracts/wind-data';
import { selectHostFrame } from '@av/client';
import { packSpans, packTiles } from '@av/client/pack-plan';
import { frameIndexFor } from '../timeline/timeline-model';
import { routePackReads } from '../../../../../packages/client/src/client-route';
import { renderedFrames } from '@av/contracts/publication';
import { fixturePointSample, fixtureProfileBuild, fixtureProfileResponse, outlookPointBuild } from '../../../../../tests/client-point-fixture';
import { fixtureBuild, fixtureLatest, fixtureManifestV5 } from '../../../../../tests/forecast-fixture';
import { fromPack } from './held-parent';
import { createHeldResponder } from '../../sw/held';
import { GLYPHS_URL, SPRITE_URL, VECTOR_TILEJSON_URL } from '../map/basemap';
import { isTerrain } from '../map/dem';
import { tileKey as airspaceTileKey } from '../airspace/airspace-format';
import { SITE_TILES } from '../sites/site-tiles';
import { estimateAssetBytes, packAssetUrls, vectorMaxZoom } from './pack-assets';
import { createEstimator, createPack, deletePack, syncPack, type PackDownloadDeps } from './pack-download';
import { routePackBounds } from './pack-ids';
import { createPacks } from './packs';
import { ASSET_CACHE, buildCache, buildMissing, hasPoint, heldBuilds, openPackStore, packAge, packMap, PackQuotaError, packRetained, packWhole, readPoint, readTiles, servedBuilds, storedTiles, trimPacks, type PackBuildMissing, type PackStore } from './pack-store';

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
const A = '20261030T000000Z-00000000-0000-4000-8000-000000000000', B = '20261030T060000Z-11111111-1111-4111-8111-111111111111';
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

it('saving a launch during a rollback preserves the replacement and drops the displaced run', async () => {
  const area = { id: 'site', name: 'Site', bounds: BOUNDS };
  const launch = { slug: 'site', version: '1', site: { name: 'Site', lat: 45, lon: 7 } };
  const restored = { buildId: A, model: 'gfs', cycle: '2026-10-30T00:00:00.000Z', held: true, throughMs: NOW + 86_400_000 };
  const pack = await createPack(db, area, NOW);
  await db.put('packs', { ...pack, builds: [restored, { ...restored, buildId: B, cycle: '2026-10-30T06:00:00.000Z' }] });
  await Promise.all([createPack(db, { ...area, launch }, NOW), trimPacks(db, NOW, [B])]);
  expect(await db.get('packs', pack.id)).toMatchObject({ launch, builds: [restored] });
});

it.each(['catalog', 'latest'])('persists rollback from %s before a replacement read fails', async source => {
  const pack = await createPack(db, { name: 'Area', bounds: BOUNDS }, NOW);
  const old = { buildId: B, model: 'gfs', cycle: '2026-10-30T06:00:00.000Z', held: true, throughMs: NOW + 86_400_000 };
  await db.put('packs', { ...pack, builds: [old] });
  const catalog = [{ model: 'gfs', available: true, latestBuildId: A, rolledBackFrom: [B] }];
  const net = network({ buildId: A, ...(source === 'catalog' ? { catalog } : { rolledBackFrom: [B] }),
    status: url => url.includes(source === 'catalog' ? '/latest' : '/data-layout') ? 400 : undefined });
  await expect(syncPack(deps(net.fetchImpl), pack.id, live)).rejects.toThrow('400');
  db.close();
  db = await openPackStore();
  expect(await db.get('meta', 'withdrawn')).toContain(B);
  expect((await heldBuilds(db, NOW)).latest.size).toBe(0);
  expect((await db.get('packs', pack.id))!.builds).toEqual([]);
});

it('takes the finest models that reach the area and a global one behind them', async () => {
  const model = (name: string, dx: number, bounds: GeographicBounds, available = true) => ({ model: name, available, nominalDxMeters: dx, bounds, latestBuildId: 'b' });
  const catalog = [model('global-fine', 13_000, [-180, -90, 180, 90]), model('global', 27_800, [-180, -55, 180, 65]), model('alps-1', 1_000, [5, 44, 8, 47]), model('alps-2', 2_000, [0, 40, 10, 50]),
    model('alps-3', 3_000, [0, 40, 10, 50]), model('alps-4', 4_000, [0, 40, 10, 50]), model('down', 500, [0, 40, 10, 50], false), model('elsewhere', 500, [100, 0, 110, 10])];
  const asked = async (bounds: GeographicBounds) => {
    const net = network({ buildId: A, catalog }), pack = await createPack(db, { name: 'Area', bounds }, NOW);
    await expect(syncPack(deps(net.fetchImpl), pack.id, live)).rejects.toThrow('latest 404');
    return net.seen.flatMap(url => /models\/([^/]+)\/latest/.exec(url)?.[1] ?? []).sort();
  };
  expect(await asked(BOUNDS)).toEqual(['alps-1', 'alps-2', 'alps-3', 'global-fine']);
  expect(await asked([150, -40, 151, -39])).toEqual(['global', 'global-fine']);
});

it('stores a run so the worker can serve it, and resumes without fetching what is stored', async () => {
  const { fetchImpl, seen } = network({ buildId: A, fail: url => url.includes('/lift-') && seen.filter(item => item.includes('/pack?')).length > 3 });
  const env = deps(fetchImpl), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  await expect(syncPack(env, pack.id, live)).rejects.toThrow('Failed to fetch');
  // The stored part is served, as a run not yet whole, and the catalog is stored for it.
  expect([...(await heldBuilds(db, NOW)).builds.values()].map(build => build.held)).toEqual([false]);
  expect(await db.get('meta', 'catalog')).toBeDefined();
  expect(await (await env.caches.open(buildCache(A))).match(`${API}/v1/models/gfs/latest?expand=manifest`)).toBeDefined();
  // A newer run published before the download resumes: the part stored of the first stays served until the new run is whole.
  const newer = network({ buildId: B, fail: url => url.includes('/pack?') });
  await expect(syncPack({ ...env, fetch: newer.fetchImpl }, pack.id, live)).rejects.toThrow('Failed to fetch');
  expect((await db.get('packs', pack.id))!.builds.map(build => [build.buildId, build.held])).toEqual([[A, false], [B, false]]);
  expect((await heldBuilds(db, NOW)).latest.get('gfs')?.buildId).toBe(A);
  // Only a sync that finishes says when the pack was last brought up to date.
  expect((await db.get('packs', pack.id))!.syncedAt).toBeUndefined();
  const before = seen.length, first = new Set(seen);
  const resumed = network({ buildId: A }), progress: number[] = [];
  const done = await syncPack({ ...env, fetch: resumed.fetchImpl }, pack.id, live, ({ done: count, total }) => progress.push(count / total));
  expect(done.builds).toEqual([expect.objectContaining({ model: 'gfs', buildId: A, held: true })]);
  expect(done.whole).toBe(true);
  expect(done.syncedAt).toBe(NOW);
  expect(progress.at(-1)).toBe(1);
  // The resumed call fetched no chunk the first one stored.
  const chunks = resumed.seen.filter(url => url.includes('/pack?'));
  // What the first call stored is not asked for again: its first three frame packs arrived before the failure.
  const stored = [...first].filter(url => url.includes('/pack?')).slice(0, 3);
  expect(stored).toHaveLength(3);
  expect(chunks.filter(url => stored.includes(url))).toEqual([]);
  expect(chunks.length).toBeGreaterThan(0);
  expect(before).toBeGreaterThan(8);
  // Every API read goes past the worker, so a failed chunk is never the worker's 404 for a chunk the device lacks.
  expect(resumed.seen.filter(url => url.startsWith(API) && !resumed.past.includes(url))).toEqual([]);
  const manifest = manifestOf(A), tiles = packTiles(layoutOf(manifest), gridsOf(manifest), BOUNDS), frame = manifest.frames[0]!.id;
  for (const tile of tiles) expect((await readTiles(db, A, frame, tile.kind, tile.tile, tile.tile))?.length).toBe(tile.bytes);
  const cache = env.caches.stores.get(buildCache(A))!;
  expect([...cache.keys()]).toEqual(expect.arrayContaining([`${API}/v1/models/gfs/latest?expand=manifest`, `${API}/v1/models/gfs/runs/${A}/data-layout`, `${API}/v1/models/gfs/runs/${A}/data/${frame}`]));
  expect(await db.get('meta', 'catalog')).toContain(A);
  const assets = env.caches.stores.get(ASSET_CACHE)!;
  expect(await (await assets.get(VECTOR_TILEJSON_URL)!.clone().json() as { maxzoom: number }).maxzoom).toBe(13);
  expect([...assets.keys()].some(url => url.startsWith('https://tiles.test/v1/13/'))).toBe(true);
  expect([...assets.keys()].some(url => url.startsWith('https://app.test/sites/'))).toBe(true);
});

it('repairs a stored latest whose pointer and manifest disagree', async () => {
  const net = network({ buildId: A }), env = deps(net.fetchImpl);
  const pack = await createPack(db, { name: 'Area', bounds: BOUNDS }, NOW);
  await syncPack(env, pack.id, live);
  const cache = await env.caches.open(buildCache(A)), latest = fixtureLatest(manifestOf(A), API);
  const url = `${API}/v1/models/gfs/latest?expand=manifest`;
  await cache.put(url, Response.json({ ...latest, pointer: { ...latest.pointer, latestBuildId: B } }));
  net.seen.length = 0;
  await syncPack(env, pack.id, live);
  expect(net.seen).toContain(url);
  expect(await (await cache.match(url))!.json()).toMatchObject({ pointer: { latestBuildId: A } });
});

it('holds the old run until the new one is whole, then drops it', async () => {
  const env = deps(network({ buildId: A }).fetchImpl), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  await syncPack(env, pack.id, live);
  const next = network({ buildId: B, cycle: '2026-10-30T06:00:00.000Z', fail: url => url.includes(`${B}/data/`) && url.includes('/fine/') });
  await expect(syncPack({ ...env, fetch: next.fetchImpl }, pack.id, live)).rejects.toThrow();
  expect([...(await heldBuilds(db, NOW)).builds.keys()]).toEqual([A]);
  const again = network({ buildId: B, cycle: '2026-10-30T06:00:00.000Z' });
  await syncPack({ ...env, fetch: again.fetchImpl }, pack.id, live);
  expect([...(await heldBuilds(db, NOW)).builds.keys()]).toEqual([B]);
  expect(env.caches.stores.has(buildCache(A))).toBe(false);
  expect(await readTiles(db, A, manifestOf(A).frames[0]!.id, 'fine', 0, 0)).toBeNull();
  // An up-to-date pack costs the catalog and the basemap document.
  const idle = network({ buildId: B });
  await syncPack({ ...env, fetch: idle.fetchImpl }, pack.id, live);
  expect(idle.seen).toEqual([`${API}/v1/catalog`, VECTOR_TILEJSON_URL]);
  expect((await db.get('packs', pack.id))?.builds[0]?.throughMs).toBe(Date.parse(manifestOf(B).frames.at(-1)!.validTime));
});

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

it('drops a refresh that stopped when a newer run begins beside the whole one', async () => {
  const env = deps(network({ buildId: A }).fetchImpl), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  await syncPack(env, pack.id, live);
  const C = '20261030T120000Z-22222222-2222-4222-8222-222222222222', builds = async () => (await db.get('packs', pack.id))!.builds.map(build => [build.buildId, build.held]);
  for (const [buildId, cycle] of [[B, '2026-10-30T06:00:00.000Z'], [C, '2026-10-30T12:00:00.000Z']] as const) {
    await expect(syncPack({ ...env, fetch: network({ buildId, cycle, fail: url => url.includes('/pack?') }).fetchImpl }, pack.id, live)).rejects.toThrow('Failed to fetch');
    // The whole run is what is served: one begun run beside it, never two.
    expect(await builds()).toEqual([[A, true], [buildId, false]]);
  }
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

it('throws the failure that stopped a run, whichever part met it, and stops the other part', async () => {
  // The planner's data fails while the forecast hours are in flight, and the reverse.
  for (const [failing, other] of [['/route-pack?', '/pack?'], ['/pack?', '/route-pack?']] as const) {
    const net = network({ buildId: A });
    let release = () => {}, asked = 0;
    const held = new Promise<void>(resolve => { release = resolve; });
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes(failing)) { await held; throw new PackQuotaError('full'); }
      // The other part is in flight when the failure comes, and asks for nothing after it.
      if (url.includes(other) && ++asked === 1) release();
      return net.fetchImpl(input, init);
    }) as typeof fetch;
    const pack = await createPack(db, { id: `alps${failing.length}`, name: 'Alps', bounds: BOUNDS }, NOW);
    await expect(syncPack(deps(fetchImpl), pack.id, live)).rejects.toBeInstanceOf(PackQuotaError);
    const total = net.seen.filter(url => url.includes(other)).length;
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(net.seen.filter(url => url.includes(other)).length).toBe(total);
    await deletePack(deps(net.fetchImpl), pack.id);
  }
  // A cancel is thrown as the cancel.
  const cancel = new AbortController(), net = network({ buildId: A }), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => { if (String(input).includes('/pack?')) cancel.abort(new DOMException('stopped', 'AbortError')); return net.fetchImpl(input, init); }) as typeof fetch;
  await expect(syncPack(deps(fetchImpl), pack.id, cancel.signal)).rejects.toThrow('stopped');
}, 20_000);

it('stops every lane on the first failure', async () => {
  const net = network({ buildId: A, status: url => url.includes('/lift-') ? 500 : undefined });
  const env = deps(net.fetchImpl), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  await expect(syncPack(env, pack.id, live)).rejects.toThrow('500');
  const after = net.seen.length;
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(net.seen.length).toBe(after);
});

it('fetches a span the API lacks chunk by chunk, and holds the run without the absent ones', async () => {
  const manifest = manifestOf(A), frame = manifest.frames[0]!.id, tiles = packTiles(layoutOf(manifest), gridsOf(manifest), BOUNDS);
  const absent = tiles.find(tile => tile.kind.startsWith('overview-'))!;
  // The absent chunk answers 404, and so does any span that covers it.
  const net = network({ buildId: A, status: url => {
    const chunk = /\/([a-z0-9-]+)\/(\d+)(?:-(\d+))?$/.exec(url);
    return chunk && chunk[1] === absent.kind && Number(chunk[2]) <= absent.tile && absent.tile <= Number(chunk[3] ?? chunk[2]) ? 404 : undefined;
  } });
  const env = deps(net.fetchImpl), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  expect((await syncPack(env, pack.id, live)).builds[0]).toMatchObject({ held: true });
  expect(await readTiles(db, A, frame, absent.kind, absent.tile, absent.tile)).toBeNull();
  for (const tile of tiles) if (tile !== absent) expect((await readTiles(db, A, frame, tile.kind, tile.tile, tile.tile))?.length).toBe(tile.bytes);
});

it('never holds a run the API answers wholly absent, and asks for it again next time', async () => {
  const gone = network({ buildId: A, status: url => /\/data\/[^/]+\/(?:[a-z0-9-]+\/\d|pack\?)/.test(url) || url.includes('/series') ? 404 : undefined });
  const env = deps(gone.fetchImpl), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  await expect(syncPack(env, pack.id, live)).rejects.toThrow('No chunk');
  expect((await db.get('packs', pack.id))!.builds).toMatchObject([{ buildId: A, held: false }]);
  expect(await db.count('tiles')).toBe(0);
  expect(await syncPack({ ...env, fetch: network({ buildId: A }).fetchImpl }, pack.id, live)).toMatchObject({ whole: true, builds: [{ buildId: A, held: true }] });
});

it('leaves a pack deleted mid-download deleted', async () => {
  let deleted = false;
  const net = network({ buildId: A });
  const env = deps(vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!deleted && /[/=,]fine[/:]/.test(String(input))) { deleted = true; await deletePack(env, 'alps'); }
    return net.fetchImpl(input, init);
  }) as typeof fetch);
  await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  await expect(syncPack(env, 'alps', live)).rejects.toThrow('changed');
  expect(await db.count('packs')).toBe(0);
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

it('takes the worker\'s own 404 for a failure, never for a chunk the API lacks', async () => {
  const net = network({ buildId: A });
  const answered = (async (input: RequestInfo | URL, init?: RequestInit) => /[/=,]fine[/:]/.test(String(input)) ? new Response(null, { status: 404, headers: { 'x-av-miss': '1' } }) : net.fetchImpl(input, init)) as typeof fetch;
  const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  await expect(syncPack(deps(answered), pack.id, live)).rejects.toThrow('Failed to fetch');
  expect([...(await heldBuilds(db, NOW)).builds.values()].some(build => build.held)).toBe(false);
});

async function expectColdRead(caches: CacheStorage, manifest: ReturnType<typeof manifestOf>, at: { lat: number; lon: number }) {
  vi.stubGlobal('caches', caches);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW);
  try {
    const child = { ...fixtureBuild(), manifest: { ...manifest, source: { ...manifest.source, forcingModel: 'gfs' } } };
    const unknown = { model: 'GFS', child: 'WRF', state: 'unknown' as const, cycle: null, forcing: null, gustType: '', assessment: null };
    const point = { ...at, validMs: Date.parse(manifest.frames[0]!.validTime) };
    const read = await fromPack(child, [point, { ...point, lat: 46 }, { ...point, validMs: point.validMs + 1 }], [unknown, unknown, unknown], live);
    expect(read[0]?.assessment?.rain.state).toBe('value');
    expect(read.slice(1)).toEqual([unknown, unknown]);
  } finally { clock.mockRestore(); vi.unstubAllGlobals(); }
}

it('stores the forecast of a launch inside the pack, and the worker answers any page of it', async () => {
  const net = network({ buildId: A }), env = deps(net.fetchImpl), launch = { lat: 45.5, lon: 6.5 };
  const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS, points: [launch] }, NOW);
  await syncPack(env, pack.id, live);
  await expectColdRead(env.caches, manifestOf(A), launch);
  const asked = net.seen.filter(url => url.includes('/sample?'));
  expect(asked.length).toBeGreaterThan(0);
  const held = createHeldResponder({ store: async () => db, caches: env.caches, fetch: async () => { throw new TypeError('Failed to fetch'); }, now: () => NOW });
  // A page the download never asked for: two frames, two of the layers.
  const layers = new URL(asked[0]!).searchParams.get('layers')!.split(',').slice(0, 2), frames = manifestOf(A).frames.slice(1, 3).map(frame => frame.id);
  const url = `${API}/v1/models/gfs/runs/${A}/sample?lat=${launch.lat}&lon=${launch.lon}&frame=${frames.join('%2C')}&layers=${layers.join('%2C')}`;
  const answer = await held.respond(new Request(url), new URL(url));
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual(fixturePointSample(fixtureBuild({ buildId: A, mapData: { sha256: sha, bytes: 100 } }, API), url));
  // Another place is not held.
  const elsewhere = url.replace('lat=45.5', 'lat=45.6');
  expect((await held.respond(new Request(elsewhere), new URL(elsewhere))).status).toBe(404);
  // A second sync asks for nothing more.
  const again = network({ buildId: A });
  await syncPack({ ...env, fetch: again.fetchImpl }, pack.id, live);
  expect(again.seen.filter(item => item.includes('/sample?'))).toEqual([]);
});

it('stores a launch forecast whose request the client ends once it has read its copy', async () => {
  // As a browser does: a copy of a body still being read when the request's signal aborts fails with it.
  const net = network({ buildId: A }), cut: typeof fetch = async (input, init) => {
    const response = await net.fetchImpl(input, init), signal = init?.signal;
    if (!/\/(sample|profile)\?/.test(String(input))) return response;
    return Object.assign(response, { clone: () => {
      const copy = Response.prototype.clone.call(response), read = (body: () => Promise<unknown>) => async () => { await new Promise(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); return body(); };
      return Object.assign(copy, { json: read(() => copy.text().then(JSON.parse)), arrayBuffer: read(() => Response.prototype.arrayBuffer.call(copy)) });
    } });
  };
  const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS, points: [{ lat: 45.5, lon: 6.5 }] }, NOW);
  expect((await syncPack(deps(cut), pack.id, live)).whole).toBe(true);
  expect(await hasPoint(db, A, { lat: 45.5, lon: 6.5 })).toBe(true);
});

it('leaves a pack whose launch forecast failed short of whole, and fetches only that forecast next', async () => {
  const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS, points: [{ lat: 45.5, lon: 6.5 }] }, NOW), caches = cacheStorage();
  await syncPack(deps(network({ buildId: A, status: url => url.includes('/sample?') ? 503 : undefined }).fetchImpl, caches), pack.id, live);
  expect((await db.get('packs', pack.id))).toMatchObject({ whole: false, builds: [{ held: true }] });
  const again = network({ buildId: A });
  expect((await syncPack(deps(again.fetchImpl, caches), pack.id, live)).whole).toBe(true);
  expect(again.seen.some(url => url.includes('/sample?'))).toBe(true);
  expect(again.seen.some(url => /\/data\/[^/]+\/[a-z0-9-]+\/\d/.test(url))).toBe(false);
});

it('reads a frame in one request, and span by span from an API without frame packs', async () => {
  const net = network({ buildId: A }), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW), spans = (seen: string[]) => seen.filter(url => /\/data\/[^/]+\/[a-z0-9-]+\/\d/.test(url));
  const progress: number[] = [];
  await syncPack(deps(net.fetchImpl), pack.id, live, value => progress.push(value.done / value.total));
  const packs = net.seen.filter(url => url.includes('/pack?')).length;
  expect(spans(net.seen)).toEqual([]);
  expect(progress.at(-1)).toBe(1);
  // A run without a series copy is asked about it once, and for nothing of it.
  expect(net.seen.filter(url => url.includes('/series'))).toEqual([`${API}/v1/models/gfs/runs/${A}/series`]);
  await deletePack(deps(net.fetchImpl), pack.id);
  // The old API: the first pack is refused, its spans arrive one by one, and no later frame asks for a pack.
  const old = network({ buildId: A, packs: false }), again = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW), tiles = packTiles(layoutOf(manifestOf(A)), gridsOf(manifestOf(A)), BOUNDS);
  expect((await syncPack(deps(old.fetchImpl), again.id, live)).whole).toBe(true);
  // Only the lanes already asking when the first refusal lands ask for a pack.
  expect(old.seen.filter(url => url.includes('/pack?')).length).toBeLessThanOrEqual(12);
  // A pack carries many spans.
  expect(spans(old.seen).length).toBeGreaterThan(packs * 4);
  for (const frame of manifestOf(A).frames) for (const tile of tiles) expect((await readTiles(db, A, frame.id, tile.kind, tile.tile, tile.tile))?.length).toBe(tile.bytes);
});

it('reads a run with a series copy window by window, each chunk stored under its own frame', async () => {
  const manifest = manifestOf(A), tiles = packTiles(layoutOf(manifest), gridsOf(manifest), BOUNDS), frames = manifest.frames.map(frame => frame.id);
  const stored = async (from = 0) => { for (const [index, frame] of frames.entries()) for (const tile of index < from ? [] : tiles) expect([...new Set(await readTiles(db, A, frame, tile.kind, tile.tile, tile.tile))], `${frame} ${tile.kind} ${tile.tile}`).toEqual([chunkFill(index, tile.tile)]); };
  /** The series requests among `seen`, each as the first frame its runs hold. */
  const windows = (seen: string[]) => seen.filter(url => url.includes('/series/pack')).map(url => { const runs = url.split('runs=')[1]!.split(',').map(run => run.split(':')); return { url, runs, at: Math.min(...runs.map(run => Number(run[1]) * (run[0] === 'fine' ? 3 : 6))) }; });
  const net = network({ buildId: A, series: 3 }), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW), progress: number[] = [];
  expect((await syncPack(deps(net.fetchImpl), pack.id, live, value => progress.push(value.done / value.total))).whole).toBe(true);
  // Eight frames: fine in windows of three, three and two, the rest in six and two.
  expect(frames).toHaveLength(8);
  const asked = windows(net.seen);
  expect(net.seen.some(url => /\/data\/[^/]+\/(pack\?|[a-z0-9-]+\/\d)/.test(url))).toBe(false);
  expect(progress.at(-1)).toBe(1);
  expect(progress).toEqual([...progress].sort((a, b) => a - b));
  await stored();
  // A request holds runs of several kinds, all of windows that begin at one frame, and forecast hours are asked for in order.
  expect(asked.some(({ runs }) => new Set(runs.map(run => run[0])).size > 1)).toBe(true);
  for (const { runs, at } of asked) expect(runs.map(run => Number(run[1]) * (run[0] === 'fine' ? 3 : 6))).toEqual(runs.map(() => at));
  expect(asked.map(request => request.at)).toEqual(asked.map(request => request.at).sort((a, b) => a - b));
  expect(new Set(asked.map(request => request.at))).toEqual(new Set([0, 3, 6]));
  // Every chunk of every kind is asked for once a window.
  const cells = asked.flatMap(({ runs }) => runs.flatMap(([kind, window, chunks]) => { const [first, last = first] = chunks!.split('-').map(Number) as [number, number?]; return Array.from({ length: last - first + 1 }, (_, i) => `${kind}:${window}:${first + i}`); }));
  expect(cells.sort()).toEqual(tiles.flatMap(tile => Array.from({ length: tile.kind === 'fine' ? 3 : 2 }, (_, window) => `${tile.kind}:${window}:${tile.tile}`)).sort());
  await deletePack(deps(net.fetchImpl), pack.id);

  // A download that stops keeps what it stored: the next asks only for the windows it lacks.
  const cut = network({ buildId: A, series: 3, fail: url => windows([url]).some(request => request.at === 6) });
  const again = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW), cache = cacheStorage();
  await expect(syncPack(deps(cut.fetchImpl, cache), again.id, live)).rejects.toThrow('Failed to fetch');
  const rest = network({ buildId: A, series: 3 });
  expect((await syncPack(deps(rest.fetchImpl, cache), again.id, live)).whole).toBe(true);
  expect(new Set(windows(rest.seen).map(request => request.url))).toEqual(new Set(asked.filter(request => request.at === 6).map(request => request.url)));
  await stored();
  await deletePack(deps(rest.fetchImpl), again.id);

  // A copy that went between the question and the read: one request learns it, and every chunk arrives frame by frame.
  const went = network({ buildId: A, series: 3, status: url => url.includes('/series/pack') ? 404 : undefined }), third = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW), steps: number[] = [];
  expect((await syncPack(deps(went.fetchImpl), third.id, live, value => steps.push(value.done / value.total))).whole).toBe(true);
  expect(windows(went.seen).length).toBeLessThanOrEqual(12);
  expect(went.seen.some(url => url.includes('/pack?spans='))).toBe(true);
  expect(Math.max(...steps)).toBe(1);
  expect(steps.at(-1)).toBe(1);
  await stored();
  await deletePack(deps(went.fetchImpl), third.id);

  // Hours already past are not stored, though the window that holds them is read; windows wholly past are not asked for.
  const later = Date.parse(manifest.frames[7]!.validTime) + 1_800_000, fourth = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW), late = network({ buildId: A, series: 3 });
  await syncPack({ ...deps(late.fetchImpl), now: () => later }, fourth.id, live);
  expect(new Set(windows(late.seen).map(request => request.at))).toEqual(new Set([6]));
  for (const tile of tiles) expect(await readTiles(db, A, frames[6]!, tile.kind, tile.tile, tile.tile)).toBeNull();
  await stored(7);
});

it('reads neighbouring chunks as one run, and native wind for a detail area frame by frame beside the copy', async () => {
  const area = { bounds: [2, 41, 11, 50] as GeographicBounds, detail: [BOUNDS] }, manifest = manifestOf(A), tiles = packTiles(layoutOf(manifest), gridsOf(manifest), area.bounds, { detail: area.detail });
  const net = network({ buildId: A, series: 3, area }), pack = await createPack(db, { id: 'wide', name: 'Wide', ...area }, NOW), progress: number[] = [];
  expect((await syncPack(deps(net.fetchImpl), pack.id, live, value => progress.push(value.done / value.total))).whole).toBe(true);
  expect(packSpans(tiles).some(span => span.last > span.first && span.kind !== 'wind')).toBe(true);
  const series = net.seen.filter(url => url.includes('/series/pack')), framed = net.seen.filter(url => /\/data\/[^/]+\/(pack\?|[a-z0-9-]+\/\d)/.test(url));
  // Runs of several chunks, within what the API takes: none was refused, so only native wind came by frame.
  expect(series.some(url => /:\d+-\d+/.test(url))).toBe(true);
  expect(framed.length).toBeGreaterThan(0);
  for (const url of framed) expect(url).toMatch(/wind[:/]/);
  expect(framed.join()).not.toMatch(/fine|lift|overview|field/);
  // A request asks for no more than the API allows, some for more than a frame pack's half of it, and a run never crosses a page of chunks.
  let largest = 0;
  for (const url of series) {
    const runs = url.split('runs=')[1]!.split(',').map(run => run.split(':') as [string, string, string]);
    const bytes = runs.reduce((sum, [kind, window, chunks]) => { const [first, last = first] = chunks.split('-').map(Number) as [number, number?]; expect(Math.floor(first / 512)).toBe(Math.floor(last / 512));
      return sum + (last - first + 1) * tiles.find(tile => tile.kind === kind)!.bytes * Math.min(kind === 'fine' ? 3 : 6, 8 - Number(window) * (kind === 'fine' ? 3 : 6)); }, 0);
    expect(bytes).toBeLessThanOrEqual(512 * 1024);
    largest = Math.max(largest, bytes);
  }
  expect(largest).toBeGreaterThan(256 * 1024);
  expect(Math.max(...progress)).toBe(1);
  expect(progress.at(-1)).toBe(1);
  for (const [index, frame] of manifest.frames.entries()) for (const tile of tiles) expect([...new Set(await readTiles(db, A, frame.id, tile.kind, tile.tile, tile.tile))], `${frame.id} ${tile.kind} ${tile.tile}`).toEqual([chunkFill(index, tile.tile)]);
}, 30_000);

it('reads frame by frame the kinds a copy lacks, and all of a run whose copy is not of its frames', async () => {
  const manifest = manifestOf(A), tiles = packTiles(layoutOf(manifest), gridsOf(manifest), BOUNDS), frames = manifest.frames.map(frame => frame.id);
  const stored = async () => { for (const [index, frame] of frames.entries()) for (const tile of tiles) expect([...new Set(await readTiles(db, A, frame, tile.kind, tile.tile, tile.tile))], `${frame} ${tile.kind} ${tile.tile}`).toEqual([chunkFill(index, tile.tile)]); };
  /** `net` whose `/series` answer passes through `change`. */
  const answering = (change: (layout: { frames: string[]; kinds: Array<{ kind: string; chunkBytes: number; window: number }> }) => unknown) => {
    const net = network({ buildId: A, series: 3 });
    return { ...net, fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await net.fetchImpl(input, init);
      return String(input).endsWith('/series') ? Response.json(change(await response.json() as Parameters<typeof change>[0])) : response;
    }) as typeof fetch };
  };
  // A copy without fine, and with lift chunks of another size: those two kinds come by frame pack, the rest from the copy.
  const part = answering(layout => ({ ...layout, kinds: layout.kinds.filter(kind => kind.kind !== 'fine').map(kind => kind.kind.startsWith('lift') ? { ...kind, chunkBytes: kind.chunkBytes + 1 } : kind) }));
  const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW), progress: number[] = [];
  expect((await syncPack(deps(part.fetchImpl), pack.id, live, value => progress.push(value.done / value.total))).whole).toBe(true);
  const series = part.seen.filter(url => url.includes('/series/pack')).join(), framed = part.seen.filter(url => url.includes('/pack?spans=')).join();
  expect(series).toMatch(/overview-\d+:/);
  expect(series).not.toMatch(/fine:|lift-/);
  expect(framed).toMatch(/fine:/);
  expect(framed).toMatch(/lift-\d+:/);
  expect(framed).not.toMatch(/overview-/);
  expect(Math.max(...progress)).toBe(1);
  expect(progress.at(-1)).toBe(1);
  await stored();
  await deletePack(deps(part.fetchImpl), pack.id);
  for (const change of [
    (layout: { frames: string[] }) => ({ ...layout, frames: layout.frames.slice(1) }),
    (layout: { kinds: Array<{ window: number }> }) => ({ ...layout, kinds: layout.kinds.map(kind => ({ ...kind, window: 0 })) }),
    () => ({ frames: 'none' }), () => 'copy', () => null
  ]) {
    const odd = answering(change as never), next = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
    expect((await syncPack(deps(odd.fetchImpl), next.id, live)).whole).toBe(true);
    expect(odd.seen.some(url => url.includes('/series/pack'))).toBe(false);
    await stored();
    await deletePack(deps(odd.fetchImpl), next.id);
  }
}, 20_000);

it('asks a busy API again, and gives up on one that stays busy', async () => {
  let busy = 2;
  const net = network({ buildId: A, status: url => url.includes('/fine/') && busy-- > 0 ? 503 : undefined }), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  expect((await syncPack(deps(net.fetchImpl), pack.id, live)).whole).toBe(true);
  await deletePack(deps(net.fetchImpl), pack.id);
  const down = network({ buildId: A, status: url => url.includes('/fine/') ? 429 : undefined }), again = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const result = syncPack(deps(down.fetchImpl), again.id, live).then(() => 'stored', (error: Error) => error.message);
    for (let turn = 0; turn < 200; turn++) await vi.advanceTimersByTimeAsync(1_000);
    expect(await result).toContain('429');
  } finally { vi.useRealTimers(); }
}, 20_000);

it('reads the requests a busy series copy refused frame by frame, and keeps the copy for the rest', async () => {
  // Every series request is refused until the first has used all its tries; the copy answers from then on.
  let first = '', tries = 0;
  const area = { bounds: [2, 41, 11, 50] as GeographicBounds, detail: [BOUNDS] };
  const net = network({ buildId: A, series: 1, area, status: url => {
    if (!url.includes('/series/pack') || tries >= 4) return undefined;
    if ((first ||= url) === url) tries++;
    return 503;
  } }), pack = await createPack(db, { id: 'wide', name: 'Wide', ...area }, NOW);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const result = syncPack(deps(net.fetchImpl), pack.id, live);
    for (let turn = 0; turn < 60; turn++) await vi.advanceTimersByTimeAsync(1_000);
    expect((await result).whole).toBe(true);
  } finally { vi.useRealTimers(); }
  const gaveUp = net.seen.map((url, index) => url === first ? index : -1).filter(index => index >= 0)[3]!;
  // The refused request's chunks came by frame pack, and requests first made after it gave up still read the copy.
  expect(net.seen.some(url => /\/data\/[^/]+\/pack\?spans=[^w]/.test(url))).toBe(true);
  expect(net.seen.filter((url, index) => index > gaveUp && url.includes('/series/pack') && net.seen.indexOf(url) === index).length).toBeGreaterThan(0);
}, 20_000);

it('fails a download whose request stalls, and never cuts an answer that keeps arriving', async () => {
  // One span's request never answers: without a limit the download would hang for good.
  const never = network({ buildId: A }), stuck = (async (input: RequestInfo | URL, init?: RequestInit) => String(input).includes('/pack?')
    ? new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error))) : never.fetchImpl(input, init)) as typeof fetch;
  const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const result = syncPack(deps(stuck), pack.id, live).then(() => 'stored', (error: Error) => error.name);
    for (let turn = 0; turn < 40; turn++) await vi.advanceTimersByTimeAsync(1_000);
    expect(await result).toBe('TimeoutError');
    // A body that trickles, a byte-run every twenty seconds for two minutes, is read to its end.
    const slow = network({ buildId: A }), trickle = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await slow.fetchImpl(input, init);
      if (!String(input).includes('/pack?')) return response;
      const bytes = new Uint8Array(await response.arrayBuffer());
      let sent = 0;
      return new Response(new ReadableStream<Uint8Array>({ async pull(controller) {
        if (sent) await new Promise(resolve => setTimeout(resolve, 20_000));
        const size = Math.ceil(bytes.length / 6);
        controller.enqueue(bytes.subarray(sent, sent += size));
        if (sent >= bytes.length) controller.close();
      } }));
    }) as typeof fetch;
    const again = syncPack(deps(trickle), pack.id, live).then(done => done.whole, (error: Error) => error.name);
    for (let turn = 0; turn < 4_000 && !(await Promise.race([again, Promise.resolve('pending')]).then(value => value !== 'pending')); turn++) await vi.advanceTimersByTimeAsync(5_000);
    expect(await again).toBe(true);
  } finally { vi.useRealTimers(); }
}, 60_000);

it('asks for the planner\'s data several packs at a time, stores each under its own URL, and one at a time from an API that cannot', async () => {
  const stored = async (caches: ReturnType<typeof cacheStorage>, urls: string[]) => { const cache = await caches.open(buildCache(A)); return Promise.all(urls.map(async url => { const hit = await cache.match(url); return hit ? [...new Uint8Array(await hit.arrayBuffer())] : null; })); };
  const area = { bounds: [2, 41, 11, 50] as GeographicBounds, detail: [] as GeographicBounds[] }, wide = { id: 'wide', name: 'Wide', bounds: area.bounds };
  const net = network({ buildId: A, routePacks: true, area }), env = deps(net.fetchImpl), pack = await createPack(db, wide, NOW);
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);
  const together = net.seen.filter(url => url.includes('/route-packs?')), blocks = together.flatMap(url => { const [, list, day] = /blocks=([\d,;]+)&day=(\d+)(?:&version=2)?$/.exec(url)!; return list!.split(';').map(block => `${API}/v1/models/gfs/runs/${A}/route-pack?block=${block}&day=${day}&version=2`); });
  // Every request for several names at least two, and only the one left over of the run's day is asked for alone.
  expect(together.length).toBeGreaterThan(0);
  expect(blocks.length).toBeGreaterThanOrEqual(together.length * 2);
  const left = net.seen.filter(url => url.includes('/route-pack?'));
  expect(left.length).toBeLessThanOrEqual(1);
  blocks.push(...left);
  expect(new Set(blocks).size).toBe(blocks.length);
  // What the planner asks for by one block and day is what the API answers for it alone.
  const bodies = blocks.map(url => { const [, block, day] = /block=(\d+,\d+)&day=(\d+)(?:&version=2)?$/.exec(url)!; return [...routePackBytes(A, block!, day!)]; });
  expect(await stored(env.caches, blocks)).toEqual(bodies);
  // A second download asks for none of it.
  const again = network({ buildId: A, routePacks: true, area });
  await syncPack({ ...env, fetch: again.fetchImpl }, pack.id, live);
  expect(again.seen.filter(url => url.includes('route-pack'))).toEqual([]);
  await deletePack(env, pack.id);
  // An API without the route is asked once, then for each pack alone: the same packs are stored.
  const old = network({ buildId: A, routePacks: false, area }), older = deps(old.fetchImpl), second = await createPack(db, wide, NOW);
  expect((await syncPack(older, second.id, live)).whole).toBe(true);
  expect(old.seen.filter(url => url.includes('/route-packs?')).length).toBeLessThanOrEqual(16);
  expect(new Set(old.seen.filter(url => url.includes('/route-pack?')))).toEqual(new Set(blocks));
  expect(await stored(older.caches, blocks)).toEqual(bodies);
  // A busy API is not read as one without the route: each request it refused is asked for pack by pack, the next together again.
  await deletePack(older, second.id);
  let refused = 0;
  const busy = network({ buildId: A, routePacks: true, area, status: url => url.includes('/route-packs?') && refused < 4 && ++refused ? 503 : undefined }), busied = deps(busy.fetchImpl), third = await createPack(db, wide, NOW);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const result = syncPack(busied, third.id, live);
    for (let turn = 0; turn < 60; turn++) await vi.advanceTimersByTimeAsync(1_000);
    expect((await result).whole).toBe(true);
  } finally { vi.useRealTimers(); }
  expect(await stored(busied.caches, blocks)).toEqual(bodies);
  expect(busy.seen.filter(url => url.includes('/route-packs?')).length).toBeGreaterThan(4);
  // An answer whose packs are not the blocks asked for, in their order, is not stored.
  await deletePack(busied, third.id);
  const wrong = network({ buildId: A, routePacks: 'swapped', area }), fourth = await createPack(db, wide, NOW);
  await expect(syncPack(deps(wrong.fetchImpl), fourth.id, live)).rejects.toThrow('Wrong route pack');
}, 30_000);

it('holds the planner\'s data for the map days and a saved place\'s forecast to the last outlook frame', async () => {
  const C = '20261030T000000Z-22222222-2222-4222-8222-222222222222', { frames, mapFrameCount } = outlookPointBuild().manifest;
  const manifest = manifests.set(C, fixtureManifestV5({ buildId: C, mapData: { sha256: sha, bytes: 100 }, frames, mapFrameCount })).get(C)!;
  const net = network({ buildId: C, routePacks: false }), env = deps(net.fetchImpl), launch = { lat: 45.5, lon: 6.5 };
  const pack = await createPack(db, { id: 'outlook', name: 'Outlook', bounds: BOUNDS, points: [launch] }, NOW);
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);
  const grid = routePackSurface(manifest.surfaces)!.grid, days = routePackDays(renderedFrames(manifest), grid);
  expect(days.length).toBeLessThan(routePackDays(manifest.frames, grid).length);
  const asked = new Set(net.seen.filter(url => url.includes('/route-pack?')).map(url => Number(/&day=(\d+)/.exec(url)![1])));
  expect(asked).toEqual(new Set(days.keys()));
  const sampled = new Set(net.seen.filter(url => url.includes('/sample?')).flatMap(url => new URL(url).searchParams.get('frame')!.split(',')));
  expect(sampled).toEqual(new Set(frames.map(frame => frame.id)));
});

it('holds the planner\'s data under a route, and keeps serving a moved pack while its new area downloads', async () => {
  const net = network({ buildId: A }), env = deps(net.fetchImpl), line = [{ lat: 45.2, lon: 6.2 }, { lat: 45.8, lon: 6.8 }];
  const pack = await createPack(db, { id: 'route', name: 'Route', bounds: BOUNDS, line }, NOW);
  await syncPack(env, pack.id, live);
  const build = fixtureBuild({ buildId: A, mapData: { sha256: sha, bytes: 100 } }, API), frame = build.manifest.frames.at(-1)!.id;
  const along = Array.from({ length: 401 }, (_, step) => ({ lat: 45.2 + 0.6 * step / 400, lon: 6.2 + 0.6 * step / 400 }));
  const wanted = routePackReads(build, along.map(point => ({ ...point, frame }))).packs;
  expect(wanted.length).toBeGreaterThan(0);
  for (const { block, day } of wanted) expect(net.seen).toContain(`${API}/v1/models/gfs/runs/${A}/route-pack?block=${block[0]},${block[1]}&day=${day}&version=2`);

  // A route across 180° goes the short way: its blocks are held, not a band around the globe.
  const far = network({ buildId: A }), seam = [{ lat: 10, lon: 179.6 }, { lat: 10.4, lon: -179.6 }];
  const across = await createPack(db, { id: 'seam', name: 'Seam', bounds: [179, 9, -179, 11], line: seam }, NOW);
  await syncPack(deps(far.fetchImpl), across.id, live);
  const crossing = routePackReads(build, Array.from({ length: 401 }, (_, step) => ({ lat: 10 + 0.4 * step / 400, lon: ((179.6 + 0.8 * step / 400 + 180) % 360) - 180, frame }))).packs;
  expect(far.seen.filter(url => url.includes('route-pack')).length).toBeLessThan(20);
  expect(crossing.length).toBeGreaterThan(0);
  for (const { block, day } of crossing) expect(far.seen).toContain(`${API}/v1/models/gfs/runs/${A}/route-pack?block=${block[0]},${block[1]}&day=${day}&version=2`);
  await deletePack(deps(far.fetchImpl), across.id);

  await db.put('packs', { ...(await db.get('packs', pack.id))!, bounds: [6, 45, 8, 46], moved: true, covered: BOUNDS });
  expect([...(await heldBuilds(db, NOW)).builds.keys()]).toEqual([A]);
  const wider = network({ buildId: A }), during: string[][] = [];
  let seen = false;
  const watched = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (/\/data\/[^/]+\/[a-z0-9-]+\/\d/.test(String(input)) && !seen) { seen = true; during.push([...(await heldBuilds(db, NOW)).builds.keys()]); }
    return wider.fetchImpl(input, init);
  }) as typeof fetch;
  const moved = await syncPack({ ...env, fetch: watched }, pack.id, live);
  expect(during).toEqual([[A]]);
  expect(moved).toMatchObject({ moved: false, builds: [{ buildId: A, held: true }] });
  expect(moved.covered).toBeUndefined();
  expect(wider.seen.some(url => /\/data\/[^/]+\/[a-z0-9-]+\/\d/.test(url))).toBe(true);
});

it('keeps the held run of a model the catalog lists as unavailable', async () => {
  const env = deps(network({ buildId: A }).fetchImpl), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  const initial = await syncPack(env, pack.id, live);
  expect(initial.syncedAt).toBe(NOW);
  expect(initial.checkedAt).toBe(NOW);
  expect(packRetained(initial)).toBe(false);

  // 6 h later the model drops out of the catalog: keep the last good run usable, record checkedAt, and preserve run age.
  const later = NOW + 6 * 3_600_000;
  const down = network({ buildId: A, catalog: [{ model: 'gfs', available: false, bounds: [-180, -55, 180, 65] }] });
  const retained = await syncPack({ ...env, fetch: down.fetchImpl, now: () => later }, pack.id, live);
  expect([...(await heldBuilds(db, later)).builds.keys()]).toEqual([A]);
  expect(await db.count('tiles')).toBeGreaterThan(0);
  expect(retained.whole).toBe(true);
  expect(retained.checkedAt).toBe(later);
  expect(retained.syncedAt).toBe(NOW);
  expect(retained.builds).toEqual([expect.objectContaining({ model: 'gfs', buildId: A, held: true, heldAt: NOW, retained: true })]);
  expect(packRetained(retained)).toBe(true);
  expect(packAge(retained, later)).toBe('6 h ago');

  // Once the model returns to the catalog (even with the same build), retained clears and syncedAt advances.
  const backAt = later + 3_600_000;
  const recovered = await syncPack({ ...env, fetch: network({ buildId: A }).fetchImpl, now: () => backAt }, pack.id, live);
  expect(recovered.checkedAt).toBe(backAt);
  expect(recovered.syncedAt).toBe(backAt);
  expect(recovered.builds[0]!.retained).toBeUndefined();
  expect(packRetained(recovered)).toBe(false);
});

it('keeps a moved pack moved, on its old box, while the run it holds is of a model the catalog lists as unavailable', async () => {
  const env = deps(network({ buildId: A }).fetchImpl), pack = await createPack(db, { id: 'route', name: 'Route', bounds: BOUNDS }, NOW);
  await syncPack(env, pack.id, live);
  await db.put('packs', { ...(await db.get('packs', pack.id))!, bounds: [12, 45, 13, 46], moved: true, whole: false, covered: BOUNDS });
  const down = network({ buildId: A, catalog: [{ model: 'gfs', available: false, bounds: [-180, -55, 180, 65] }] });
  const after = await syncPack({ ...env, fetch: down.fetchImpl }, pack.id, live);
  expect(after).toMatchObject({ moved: true, whole: false, covered: BOUNDS, builds: [{ buildId: A, held: true }] });
  expect(packWhole(after, NOW)).toBe(false);
  // Back in the catalog: the run is planned for the new area and the move completes.
  const back = await syncPack({ ...env, fetch: network({ buildId: A }).fetchImpl }, pack.id, live);
  expect(back).toMatchObject({ moved: false, whole: true });
  expect(back.covered).toBeUndefined();
});

it('keeps a pack retry behind Retry-After and cancels its wait', async () => {
  const net = network({ buildId: A }), controller = new AbortController();
  let tries = 0;
  const wrapped: typeof fetch = async (input, init) => {
    if (String(input).endsWith('/data-layout')) { tries++; return new Response(null, { status: 429, headers: { 'retry-after': '30' } }); }
    return net.fetchImpl(input, init);
  };
  const pack = await createPack(db, { id: 'wait', name: 'Wait', bounds: BOUNDS }, NOW);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const result = syncPack(deps(wrapped), pack.id, controller.signal).then(() => '', (error: Error) => error.message);
    for (let turn = 0; turn < 10; turn++) await vi.advanceTimersByTimeAsync(1000);
    expect(tries).toBe(1);
    controller.abort(new Error('stop download'));
    expect(await result).toBe('stop download');
    expect(tries).toBe(1);
  } finally { vi.useRealTimers(); }
});

it('falls back to legacy route-pack URLs when an older API rejects version=2 and stores them under legacy keys', async () => {
  const net = network({ buildId: A, routePacks: true });
  const legacyApi: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('version=2')) return Response.json({ title: 'invalid-query', detail: 'Unknown query parameter: version' }, { status: 400 });
    return net.fetchImpl(input, init);
  };
  const env = deps(legacyApi), pack = await createPack(db, { id: 'legacy', name: 'Legacy', bounds: BOUNDS }, NOW);
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);
  const keys = [...(env.caches.stores.get(buildCache(A))?.keys() ?? [])].filter(key => key.includes('/route-pack'));
  expect(keys.length).toBeGreaterThan(0);
  expect(keys.every(key => !key.includes('version=2'))).toBe(true);
});

it('oversized v2 batch 400 falls back to single v2 packs without v1 downgrade', async () => {
  // Wide bounds span multiple route-pack blocks per day so downloadBuild attempts /route-packs batching.
  const wideBounds: GeographicBounds = [2, 41, 11, 50];
  const net = network({ buildId: A, routePacks: true, area: { bounds: wideBounds, detail: [] } });
  const batch400: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/route-packs?')) {
      net.seen.push(url);
      return Response.json({ title: 'invalid-parameter', detail: 'Route pack batch 552960 exceeds 524288 bytes' }, { status: 400 });
    }
    return net.fetchImpl(input, init);
  };
  const env = deps(batch400), pack = await createPack(db, { id: 'oversized-v2', name: 'Wide', bounds: wideBounds }, NOW);
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);

  const batchRequests = net.seen.filter(url => url.includes('/route-packs?'));
  const singleRequests = net.seen.filter(url => url.includes('/route-pack?'));
  expect(batchRequests.length).toBeGreaterThan(0);
  // Once 400 invalid-parameter sets together = false, subsequent groups stop attempting /route-packs (at most EXTRA_LANES in flight).
  expect(batchRequests.length).toBeLessThanOrEqual(3);
  expect(singleRequests.length).toBeGreaterThan(1);
  // Neither batch nor fallback single requests downgrade version=2 to legacy v1.
  expect(batchRequests.every(url => url.includes('version=2'))).toBe(true);
  expect(singleRequests.every(url => url.includes('version=2'))).toBe(true);
  const keys = [...(env.caches.stores.get(buildCache(A))?.keys() ?? [])].filter(key => key.includes('/route-pack'));
  expect(keys.length).toBe(singleRequests.length);
  expect(keys.every(key => key.includes('version=2'))).toBe(true);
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

  // Deleting the wide pack restores z13 maxzoom for the surviving launch pack.
  await deletePack(env, wide.id);
  expect((await tileJson()).maxzoom).toBe(13);
  expect(env.caches.stores.get(ASSET_CACHE)!.get(VECTOR_TILEJSON_URL)!.headers.get('x-av-revalidate')).toBe('1');
});

it('downloads route turnpoint forecasts so /sample and /profile resolve offline without 404', async () => {
  const pinned = fixtureProfileBuild({ frameHours: [3, 6, 9], layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate'] });
  const buildId = pinned.manifest.buildId, prev = manifests.get(buildId);
  const manifest = manifests.set(buildId, { ...pinned.manifest, mapData: { sha256: sha, bytes: 100 } }).get(buildId)!;
  const root = `${API}/v1/models/gfs/runs/${buildId}`;
  const rawRoute = [{ lat: 45.23456789123, lon: 6.23456789123 }, { lat: 45.51234567891, lon: 6.51234567891 }, { lat: 45.84321098765, lon: 6.84321098765 }];
  const route = rawRoute.map(({ lat, lon }) => ({ lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5 }));
  const caches = cacheStorage();
  const net = network({ buildId, area: { bounds: [5.5, 44.5, 7.5, 46.5], detail: route.map(({ lat, lon }) => [lon - 0.1, lat - 0.1, lon + 0.1, lat + 0.1]) } });

  const packs = createPacks({ api: API, origin: 'https://app.test', store: async () => db, caches, fetch: net.fetchImpl, now: () => NOW });
  try {
    await packs.sync({ launches: [], recent: [], route });
    const routePack = packs.state.value.packs.find(pack => pack.id === 'route')!;
    expect(routePack.whole).toBe(true);
    expect(routePack.points).toEqual(route);
    await expectColdRead(caches, manifest, route[0]!);

    const sampleAsked = net.seen.find(url => url.includes('/sample?'))!;
    const profileAsked = net.seen.find(url => url.includes('/profile?'))!;
    expect(sampleAsked).toBeDefined();
    expect(profileAsked).toBeDefined();

    const sampleLayers = new URL(sampleAsked).searchParams.get('layers')!.split(',').slice(0, 2);
    const profileLayers = new URL(profileAsked).searchParams.get('layers')!.split(',').slice(0, 2);
    const frames = manifest.frames.slice(0, 2).map(frame => frame.id);

    // Offline: querying at the original unrounded RouteEditor floats resolves both /sample and /profile with 200 (not 404).
    const held = createHeldResponder({ store: async () => db, caches, fetch: async () => { throw new TypeError('Failed to fetch'); }, now: () => NOW });
    for (const [index, tp] of rawRoute.entries()) {
      const storedTp = route[index]!;
      const sampleUrl = `${root}/sample?lat=${tp.lat}&lon=${tp.lon}&frame=${frames.join('%2C')}&layers=${sampleLayers.join('%2C')}`;
      const sampleRes = await held.respond(new Request(sampleUrl), new URL(sampleUrl));
      expect(sampleRes.status).toBe(200);
      const expectedSampleUrl = `${root}/sample?lat=${storedTp.lat}&lon=${storedTp.lon}&frame=${frames.join('%2C')}&layers=${sampleLayers.join('%2C')}`;
      expect(await sampleRes.json()).toEqual(fixturePointSample({ manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt) }, expectedSampleUrl));

      const profileUrl = `${root}/profile?lat=${tp.lat}&lon=${tp.lon}&frame=${frames.join('%2C')}&layers=${profileLayers.join('%2C')}`;
      const profileRes = await held.respond(new Request(profileUrl), new URL(profileUrl));
      expect(profileRes.status).toBe(200);
      const expectedProfileUrl = `${root}/profile?lat=${storedTp.lat}&lon=${storedTp.lon}&frame=${frames.join('%2C')}&layers=${profileLayers.join('%2C')}`;
      expect(await profileRes.json()).toEqual(fixtureProfileResponse({ manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt) }, expectedProfileUrl));
    }
    // An unstored point off the route still returns 404 offline.
    const offRoute = `${root}/sample?lat=45.9&lon=6.9&frame=${frames.join('%2C')}&layers=${sampleLayers.join('%2C')}`;
    expect((await held.respond(new Request(offRoute), new URL(offRoute))).status).toBe(404);
  } finally {
    packs.dispose();
    if (prev) manifests.set(buildId, prev);
    else manifests.delete(buildId);
  }
});

it('late 3-hourly run includes selected cold host frame', async () => {
  const LATE = '20261030T000000Z-33333333-3333-4333-8333-333333333333';
  const cycle = '2026-10-30T00:00:00.000Z', cycleMs = Date.parse(cycle);
  const frameAt = (hour: number, stepHours: number) => ({
    id: `f${String(hour).padStart(3, '0')}`,
    validTime: new Date(cycleMs + hour * 3_600_000).toISOString(),
    intervalStart: new Date(cycleMs + Math.max(0, hour - stepHours) * 3_600_000).toISOString(),
    intervalEnd: new Date(cycleMs + hour * 3_600_000).toISOString()
  });
  const hourly = Array.from({ length: 25 }, (_, hour) => frameAt(hour, 1));
  const threeHourly = [27, 30, 33, 36].map(hour => frameAt(hour, 3));
  const outlookTail = [75, 78].map(hour => frameAt(hour, 3));
  const manifest = manifests.set(LATE, fixtureManifestV5({
    buildId: LATE,
    cycle,
    expiresAt: '2026-11-02T00:00:00.000Z',
    mapData: { sha256: sha, bytes: 100 },
    frames: [...hourly, ...threeHourly, ...outlookTail],
    mapFrameCount: hourly.length + threeHourly.length
  })).get(LATE)!;
  const rendered = renderedFrames(manifest);
  const root = `${API}/v1/models/gfs/runs/${LATE}`;
  const tiles = packTiles(layoutOf(manifest), gridsOf(manifest), BOUNDS);
  const routeGrid = routePackSurface(manifest.surfaces)!.grid;
  const dayRanges = routePackDays(rendered, routeGrid);
  const dayOf = (frameId: string) => {
    const index = rendered.findIndex(frame => frame.id === frameId);
    return dayRanges.findIndex(([first, count]) => index >= first && index < first + count);
  };
  const routeBlock = routePackReads({ manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt) }, [{ lat: 45.5, lon: 6.5, frame: 'f024' }]).packs[0]!.block.join(',');

  try {
    const t2430 = cycleMs + 24.5 * 3_600_000;
    const t2530 = cycleMs + 25.5 * 3_600_000;
    const t2700 = cycleMs + 27 * 3_600_000;

    // Fresh sync at +24:30, +25:30, and +27:00 stores and serves the cold host frame (Auto and explicit GFS)
    // without downloading historical frames prior to host or star-only outlook tail frames.
    for (const [at, expectedHostId] of [[t2430, 'f024'], [t2530, 'f024'], [t2700, 'f027']] as const) {
      const autoHost = selectHostFrame(rendered, at);
      const explicitHost = rendered[frameIndexFor(rendered, null, at)];
      expect(autoHost?.id).toBe(expectedHostId);
      expect(explicitHost?.id).toBe(expectedHostId);

      const net = network({ buildId: LATE, cycle, routePacks: true });
      const env = { ...deps(net.fetchImpl), now: () => at };
      const pack = await createPack(db, { id: `late-${expectedHostId}-${at}`, name: 'Alps', bounds: BOUNDS }, at);
      expect((await syncPack(env, pack.id, live)).whole).toBe(true);

      // Historical frames prior to host and outlook tail frames are never downloaded.
      const hostIdx = rendered.findIndex(frame => frame.id === expectedHostId);
      for (const prior of rendered.slice(0, hostIdx)) {
        expect(net.seen.some(url => url.includes(`/data/${prior.id}`))).toBe(false);
      }
      for (const tail of outlookTail) {
        expect(net.seen.some(url => url.includes(`/data/${tail.id}`))).toBe(false);
      }

      // Cold offline open via sw/held.ts serves manifest, host frame descriptor, map tiles, and route-pack day.
      const held = createHeldResponder({ store: async () => db, caches: env.caches, fetch: async () => { throw new TypeError('Failed to fetch'); }, now: () => at });
      const latestRes = await held.respond(new Request(`${API}/v1/models/gfs/latest?expand=manifest`), new URL(`${API}/v1/models/gfs/latest?expand=manifest`));
      expect(latestRes.status).toBe(200);
      expect(((await latestRes.json()) as { manifest: { buildId: string } }).manifest.buildId).toBe(LATE);

      const descUrl = `${root}/data/${expectedHostId}`;
      expect((await held.respond(new Request(descUrl), new URL(descUrl))).status).toBe(200);

      for (const tile of tiles) {
        const tileUrl = `${root}/data/${expectedHostId}/${tile.kind}/${tile.tile}`;
        const tileRes = await held.respond(new Request(tileUrl), new URL(tileUrl));
        expect(tileRes.status).toBe(200);
        expect((await tileRes.arrayBuffer()).byteLength).toBe(tile.bytes);
      }

      const hostDay = dayOf(expectedHostId);
      const rpUrl = `${root}/route-pack?block=${routeBlock}&day=${hostDay}&version=2`;
      expect((await held.respond(new Request(rpUrl), new URL(rpUrl))).status).toBe(200);

      await deletePack(env, pack.id);
    }

    // Pre-fix partial save at +25:30 lacking f024 self-repairs online without wiping healthy f027+ data.
    const initialNet = network({ buildId: LATE, cycle, routePacks: true });
    const caches = cacheStorage();
    const pack = await createPack(db, { id: 'repair', name: 'Alps', bounds: BOUNDS }, t2530);
    await syncPack({ ...deps(initialNet.fetchImpl, caches), now: () => t2530 }, pack.id, live);

    // Strip f024 descriptor, f024 tiles, and day-1 route packs to simulate a pre-fix save.
    const cache = await caches.open(buildCache(LATE));
    await cache.delete(`${root}/data/f024`);
    const f024Day = dayOf('f024');
    for (const { url } of await cache.keys()) {
      if (url.includes(`/route-pack?`) && url.includes(`&day=${f024Day}&`)) await cache.delete(url);
    }
    const tx = db.transaction('tiles', 'readwrite');
    for (const tile of tiles) await tx.store.delete([LATE, 'f024', tile.kind, tile.tile]);
    await tx.done;

    // Online sync at +25:30 must NOT short-circuit holds(); it repairs f024 without re-fetching f027+.
    const repairNet = network({ buildId: LATE, cycle, routePacks: true });
    expect((await syncPack({ ...deps(repairNet.fetchImpl, caches), now: () => t2530 }, pack.id, live)).whole).toBe(true);
    expect(repairNet.seen).toContain(`${root}/data/f024`);
    expect(repairNet.seen.some(url => url.includes('/data/f024/'))).toBe(true);
    expect(repairNet.seen.some(url => url.includes(`/data/f027`))).toBe(false);
    expect(repairNet.seen.some(url => url.includes(`day=${f024Day}`))).toBe(true);

    // Offline responder now serves f024 descriptor, tiles, and route-pack day, as well as f027 at +27:00.
    for (const [checkAt, frameId] of [[t2530, 'f024'], [t2700, 'f027']] as const) {
      const held = createHeldResponder({ store: async () => db, caches, fetch: async () => { throw new TypeError('Failed to fetch'); }, now: () => checkAt });
      expect((await held.respond(new Request(`${root}/data/${frameId}`), new URL(`${root}/data/${frameId}`))).status).toBe(200);
      const tile = tiles[0]!;
      expect((await held.respond(new Request(`${root}/data/${frameId}/${tile.kind}/${tile.tile}`), new URL(`${root}/data/${frameId}/${tile.kind}/${tile.tile}`))).status).toBe(200);
      const rpUrl = `${root}/route-pack?block=${routeBlock}&day=${dayOf(frameId)}&version=2`;
      expect((await held.respond(new Request(rpUrl), new URL(rpUrl))).status).toBe(200);
    }

    // Subsequent online sync at +25:30 short-circuits cleanly once f024 is present.
    const idleNet = network({ buildId: LATE, cycle, routePacks: true });
    await syncPack({ ...deps(idleNet.fetchImpl, caches), now: () => t2530 }, pack.id, live);
    expect(idleNet.seen).toEqual([`${API}/v1/catalog`, VECTOR_TILEJSON_URL]);
    await deletePack({ ...deps(idleNet.fetchImpl, caches), now: () => t2530 }, pack.id);

    // Expired run (> 1h past last rendered frame) is not planned or held.
    const expiredAt = Date.parse(rendered.at(-1)!.validTime) + 3_600_001;
    const expiredNet = network({ buildId: LATE, cycle, routePacks: true });
    const expiredPack = await createPack(db, { id: 'expired', name: 'Alps', bounds: BOUNDS }, expiredAt);
    const syncedExpired = await syncPack({ ...deps(expiredNet.fetchImpl), now: () => expiredAt }, expiredPack.id, live);
    expect(syncedExpired.builds).toEqual([]);
    expect(expiredNet.seen.some(url => url.includes('/data/'))).toBe(false);
    await deletePack({ ...deps(expiredNet.fetchImpl), now: () => expiredAt }, expiredPack.id);

    // Quota failure during late-run download still rejects with PackQuotaError.
    const full = cacheStorage();
    full.open = async () => ({ match: async () => undefined, keys: async () => [], put: async () => { throw new DOMException('full', 'QuotaExceededError'); } }) as unknown as Cache;
    const fullPack = await createPack(db, { id: 'late-full', name: 'Alps', bounds: BOUNDS }, t2530);
    await expect(syncPack({ ...deps(network({ buildId: LATE, cycle, routePacks: true }).fetchImpl, full), now: () => t2530 }, fullPack.id, live)).rejects.toBeInstanceOf(PackQuotaError);
  } finally {
    manifests.delete(LATE);
  }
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

it('withholds whole when all lift-* chunks 404, keeps partial valid data usable, and repairs only missing lift keys on resync', async () => {
  const manifest = manifestOf(A), tiles = packTiles(layoutOf(manifest), gridsOf(manifest), BOUNDS), frame = manifest.frames[0]!.id;
  const liftTiles = tiles.filter(tile => tile.kind.startsWith('lift-'));
  const fineTile = tiles.find(tile => tile.kind === 'fine')!;
  expect(liftTiles.length).toBeGreaterThan(0);

  const caches = cacheStorage();
  const missingLiftNet = network({ buildId: A, status: url => /\/lift-\d+\//.test(url) ? 404 : undefined });
  const pack = await createPack(db, { id: 'missing-lift', name: 'Alps', bounds: BOUNDS }, NOW);
  const incomplete = await syncPack(deps(missingLiftNet.fetchImpl, caches), pack.id, live);

  // Partial valid data (fine, overview, field, route packs) is stored and usable, while whole is withheld.
  expect(incomplete.whole).toBe(false);
  expect(packWhole(incomplete, NOW)).toBe(false);
  expect(incomplete.builds).toHaveLength(1);
  expect(incomplete.builds[0]!.held).toBe(true);
  expect(incomplete.builds[0]!.missing?.lift?.length).toBe(liftTiles.length * manifest.frames.length);
  expect(incomplete.builds[0]!.missing?.route).toBeUndefined();
  expect((await readTiles(db, A, frame, fineTile.kind, fineTile.tile, fineTile.tile))?.length).toBe(fineTile.bytes);
  expect(await readTiles(db, A, frame, liftTiles[0]!.kind, liftTiles[0]!.tile, liftTiles[0]!.tile)).toBeNull();

  // Re-syncing the same buildId repairs ONLY the missing lift-* chunks without re-fetching fine, overview, field, or route packs.
  const repairNet = network({ buildId: A });
  const repaired = await syncPack(deps(repairNet.fetchImpl, caches), pack.id, live);
  expect(repaired.whole).toBe(true);
  expect(packWhole(repaired, NOW)).toBe(true);
  expect(repaired.builds[0]!.missing).toBeUndefined();
  const dataRequests = repairNet.seen.filter(url => /\/data\/[^/]+\/(?:pack\?|[a-z0-9-]+\/\d)/.test(url));
  expect(dataRequests.length).toBeGreaterThan(0);
  expect(dataRequests.every(url => /lift-\d+/.test(url) && !/(?:^|[,/])(?:fine|overview-|field-|wind)/.test(url))).toBe(true);
  expect(repairNet.seen.some(url => url.includes('/route-pack'))).toBe(false);
  expect(repairNet.seen.some(url => url.endsWith('/data-layout'))).toBe(false);
  for (const tile of liftTiles) expect((await readTiles(db, A, frame, tile.kind, tile.tile, tile.tile))?.length).toBe(tile.bytes);

  // Subsequent idle sync short-circuits cleanly.
  const idleNet = network({ buildId: A });
  await syncPack(deps(idleNet.fetchImpl, caches), pack.id, live);
  expect(idleNet.seen).toEqual([`${API}/v1/catalog`, VECTOR_TILEJSON_URL]);
});

it('withholds whole when route blocks 404 or exceed MAX_ROUTE_PACKS, and repairs only missing route blocks on resync', async () => {
  const caches = cacheStorage();
  const line = [{ lat: 45.2, lon: 6.2 }, { lat: 45.8, lon: 6.8 }];
  const missingRouteNet = network({ buildId: A, routePacks: 'none' });
  const pack = await createPack(db, { id: 'route', name: 'Route', bounds: BOUNDS, line }, NOW);
  const incomplete = await syncPack(deps(missingRouteNet.fetchImpl, caches), pack.id, live);

  expect(incomplete.whole).toBe(false);
  expect(packWhole(incomplete, NOW)).toBe(false);
  expect(incomplete.builds[0]!.held).toBe(true);
  expect(incomplete.builds[0]!.missing?.route?.length).toBeGreaterThan(0);
  expect(incomplete.builds[0]!.missing?.lift).toBeUndefined();

  // Re-syncing the same buildId fetches ONLY the missing route blocks (zero tile, /series, or descriptor requests).
  const repairNet = network({ buildId: A, routePacks: true });
  const repaired = await syncPack(deps(repairNet.fetchImpl, caches), pack.id, live);
  expect(repaired.whole).toBe(true);
  expect(packWhole(repaired, NOW)).toBe(true);
  expect(repaired.builds[0]!.missing).toBeUndefined();
  expect(repairNet.seen.some(url => url.includes('/route-pack'))).toBe(true);
  expect(repairNet.seen.some(url => /\/data\/[^/]+/.test(url))).toBe(false);
  expect(repairNet.seen.some(url => url.includes('/series'))).toBe(false);
  await deletePack(deps(repairNet.fetchImpl, caches), pack.id);

  // Route days exceeding MAX_ROUTE_PACKS (240) record omitted route blocks and withhold whole: true.
  const CAPPED = '20261030T000000Z-44444444-4444-4444-8444-444444444444';
  const cycle = '2026-10-30T00:00:00.000Z', cycleMs = Date.parse(cycle);
  const manyDays = Array.from({ length: 12 }, (_, day) => ({
    id: `f${String(day * 24).padStart(3, '0')}`,
    validTime: new Date(cycleMs + day * 24 * 3_600_000).toISOString(),
    intervalStart: new Date(cycleMs + Math.max(0, day * 24 - 1) * 3_600_000).toISOString(),
    intervalEnd: new Date(cycleMs + day * 24 * 3_600_000).toISOString()
  }));
  const wideBounds: GeographicBounds = [0, 35, 30, 55];
  manifests.set(CAPPED, fixtureManifestV5({ buildId: CAPPED, cycle, expiresAt: '2026-11-15T00:00:00.000Z', mapData: { sha256: sha, bytes: 100 }, frames: manyDays }));
  try {
    const cappedNet = network({ buildId: CAPPED, cycle, routePacks: true, area: { bounds: wideBounds, detail: [] } });
    const cappedPack = await createPack(db, { id: 'capped-route', name: 'Wide', bounds: wideBounds }, NOW);
    const capped = await syncPack(deps(cappedNet.fetchImpl), cappedPack.id, live);
    expect(capped.whole).toBe(false);
    expect(packWhole(capped, NOW)).toBe(false);
    expect(capped.builds[0]!.held).toBe(true);
    expect(capped.builds[0]!.missing?.route?.length).toBeGreaterThan(0);
    await deletePack(deps(cappedNet.fetchImpl), cappedPack.id);
  } finally {
    manifests.delete(CAPPED);
  }
});

it('marks pack whole when upgrading from an incomplete build A to a complete build B', async () => {
  const caches = cacheStorage();
  const incompleteNet = network({ buildId: A, status: url => /\/lift-\d+\//.test(url) ? 404 : undefined });
  const pack = await createPack(db, { id: 'upgrade', name: 'Alps', bounds: BOUNDS }, NOW);
  const first = await syncPack(deps(incompleteNet.fetchImpl, caches), pack.id, live);
  expect(first.whole).toBe(false);
  expect(packWhole(first, NOW)).toBe(false);
  expect(first.builds[0]!.missing?.lift?.length).toBeGreaterThan(0);

  // Upgrading directly to newer complete build B clears whole: false and sweeps superseded A.
  const completeNet = network({ buildId: B, cycle: '2026-10-30T06:00:00.000Z' });
  const upgraded = await syncPack(deps(completeNet.fetchImpl, caches), pack.id, live);
  expect(upgraded.whole).toBe(true);
  expect(packWhole(upgraded, NOW)).toBe(true);
  expect(upgraded.builds).toHaveLength(1);
  expect(upgraded.builds[0]).toMatchObject({ buildId: B, held: true });
  expect(upgraded.builds[0]!.missing).toBeUndefined();
});

it('does not let another disjoint pack\'s stored tiles satisfy holds() on a shared buildId', async () => {
  const manifest = manifestOf(A), layout = layoutOf(manifest), grids = gridsOf(manifest);
  const farBounds: GeographicBounds = [100, 10, 101, 11];
  const alpsLift = packTiles(layout, grids, BOUNDS).filter(tile => tile.kind.startsWith('lift-'));
  const farLift = packTiles(layout, grids, farBounds).filter(tile => tile.kind.startsWith('lift-'));
  const alpsSet = new Set(alpsLift.map(tile => `${tile.kind}/${tile.tile}`));
  // Ensure the two packs have disjoint lift-* tiles on the shared global GFS build.
  expect(farLift.length).toBeGreaterThan(0);
  expect(farLift.some(tile => !alpsSet.has(`${tile.kind}/${tile.tile}`))).toBe(true);

  const caches = cacheStorage();
  const alpsPack = await createPack(db, { id: 'alps-shared', name: 'Alps', bounds: BOUNDS }, NOW);
  const farPack = await createPack(db, { id: 'far-shared', name: 'Far', bounds: farBounds }, NOW);
  await syncPack(deps(network({ buildId: A }).fetchImpl, caches), alpsPack.id, live);
  await syncPack(deps(network({ buildId: A, area: { bounds: farBounds, detail: [] } }).fetchImpl, caches), farPack.id, live);

  // Strip every lift-* tile belonging to farPack across all frames while alpsPack's tiles remain in IDB.
  const tx = db.transaction('tiles', 'readwrite');
  for (const frame of manifest.frames) {
    for (const tile of farLift) await tx.store.delete([A, frame.id, tile.kind, tile.tile]);
  }
  await tx.done;

  // Re-syncing farPack must NOT short-circuit holds() due to alpsPack's lift-* tiles; it must repair farPack's tiles.
  const repairNet = network({ buildId: A, area: { bounds: farBounds, detail: [] } });
  const repaired = await syncPack(deps(repairNet.fetchImpl, caches), farPack.id, live);
  expect(repaired.whole).toBe(true);
  expect(repairNet.seen.some(url => /lift-\d+/.test(url))).toBe(true);
  const frame0 = manifest.frames[0]!.id;
  for (const tile of farLift) expect((await readTiles(db, A, frame0, tile.kind, tile.tile, tile.tile))?.length).toBe(tile.bytes);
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

it('downloads route and area packs crossing the antimeridian with route-pack blocks', async () => {
  const route = [{ lat: 10, lon: 179.6 }, { lat: 10.4, lon: -179.6 }];
  const bounds = routePackBounds(route)!;
  expect(bounds).not.toBeNull();
  expect(bounds[0]).toBeGreaterThan(bounds[2]);

  const manifest = manifestOf(A), root = `${API}/v1/models/gfs/runs/${A}`;
  const expectedReads = routePackReads(
    { manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt) },
    route.map(point => ({ ...point, frame: manifest.frames[0]!.id }))
  ).packs;
  expect(expectedReads.length).toBeGreaterThan(0);

  // 1. Area pack (no line) with west > east downloads route-pack blocks instead of skipping them.
  const areaCaches = cacheStorage();
  const areaNet = network({ buildId: A, routePacks: true, area: { bounds, detail: [] } });
  const areaPack = await createPack(db, { id: 'dateline-area', name: 'Dateline', bounds }, NOW);
  const syncedArea = await syncPack(deps(areaNet.fetchImpl, areaCaches), areaPack.id, live);
  expect(syncedArea.whole).toBe(true);
  expect(packWhole(syncedArea, NOW)).toBe(true);
  const areaCache = areaCaches.stores.get(buildCache(A))!;
  for (const { block, day } of expectedReads) {
    expect(areaCache.has(`${root}/route-pack?block=${block[0]},${block[1]}&day=${day}&version=2`)).toBe(true);
  }

  // 2. Saved route pack across the antimeridian syncs whole via createPacks.
  const routeCaches = cacheStorage();
  const routeDetail: GeographicBounds[] = route.map(point => {
    const wide = 0.06 / Math.max(0.2, Math.cos(point.lat * Math.PI / 180));
    const wrap = (lon: number) => lon - 360 * Math.round(lon / 360);
    return [wrap(point.lon - wide), point.lat - 0.06, wrap(point.lon + wide), point.lat + 0.06];
  });
  const routeNet = network({ buildId: A, routePacks: true, area: { bounds, detail: routeDetail } });
  const packs = createPacks({ api: API, origin: 'https://app.test', fetch: routeNet.fetchImpl, caches: routeCaches, store: async () => db, now: () => NOW });
  try {
    await packs.sync({ launches: [], recent: [], route });
    const routePack = packs.state.value.packs.find(pack => pack.id === 'route')!;
    expect(routePack).toBeDefined();
    expect(routePack.bounds).toEqual(bounds);
    expect(routePack.whole).toBe(true);
    expect(routePack.points).toEqual(route);
    const routeCache = routeCaches.stores.get(buildCache(A))!;
    for (const { block, day } of expectedReads) {
      expect(routeCache.has(`${root}/route-pack?block=${block[0]},${block[1]}&day=${day}&version=2`)).toBe(true);
    }
  } finally {
    packs.dispose();
  }
});

it('splits wrapping area route-pack blocks across a +-180 grid seam without fetching the whole globe', async () => {
  const bounds = routePackBounds([{ lat: 10, lon: 179.6 }, { lat: 10.4, lon: -179.6 }])!;
  const base = manifestOf(A);
  // Shift the wrapping grid's seam to +-180 (lon0: -180) so west > east splits across column 0 and width - 1.
  const seamManifest = {
    ...base,
    surfaces: base.surfaces.map(surface => surface.grid.kind === 'regular-latlon'
      ? { ...surface, grid: { ...surface.grid, lon0: -180 } }
      : surface)
  };
  const root = `${API}/v1/models/gfs/runs/${A}`;
  const layout = layoutOf(seamManifest), grids = gridsOf(seamManifest);
  const tiles = packTiles(layout, grids, bounds);
  const frames = seamManifest.frames.map(frame => frame.id);
  const fetchImpl = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (url === `${API}/v1/catalog`) return Response.json({ models: [{ model: 'gfs', available: true, nominalDxMeters: 27_800, bounds: [-180, -55, 180, 65], latestBuildId: A }] });
    if (url === `${API}/v1/models/gfs/latest?expand=manifest`) return Response.json(fixtureLatest(seamManifest, API));
    if (url === `${root}/data-layout`) return Response.json(layout);
    const pack = /\/data\/([^/]+)\/pack\?spans=(.+)$/.exec(url);
    if (url.startsWith(root) && pack) {
      const spans = pack[2]!.split(',').map(item => /^([a-z0-9-]+):(\d+)(?:-(\d+))?$/.exec(item)!);
      const body = spans.flatMap(item => {
        const bytes = tiles.find(tile => tile.kind === item[1])!.bytes;
        const count = Number(item[3] ?? item[2]) - Number(item[2]) + 1;
        return new Array<number>(count * bytes).fill(1);
      });
      return new Response(Uint8Array.from(body));
    }
    if (url.startsWith(`${root}/data/`)) return Response.json({ frame: url });
    const alone = /\/route-pack\?block=(\d+,\d+)&day=(\d+)(?:&version=2)?$/.exec(url);
    if (url.startsWith(root) && alone) return new Response(routePackBytes(A, alone[1]!, alone[2]!));
    const together = /\/route-packs\?blocks=([\d,;]+)&day=(\d+)(?:&version=2)?$/.exec(url);
    if (url.startsWith(root) && together) {
      return new Response(joinRoutePacks(together[1]!.split(';').map(block => routePackBytes(A, block, together[2]!))));
    }
    if (url === VECTOR_TILEJSON_URL) return Response.json({ tiles: ['https://tiles.test/v1/{z}/{x}/{y}.pbf'], maxzoom: 14 });
    return new Response('asset');
  }) as unknown as typeof fetch;

  const caches = cacheStorage();
  const pack = await createPack(db, { id: 'seam-area', name: 'Seam', bounds }, NOW);
  const synced = await syncPack(deps(fetchImpl, caches), pack.id, live);
  expect(synced.whole).toBe(true);

  const routeKeys = [...(caches.stores.get(buildCache(A))?.keys() ?? [])].filter(key => key.includes('/route-pack?'));
  const blockCols = new Set(routeKeys.map(key => Number(/block=(\d+),/.exec(key)![1])));
  const routeGrid = routePackSurface(seamManifest.surfaces)!.grid;
  const maxBlockCol = Math.ceil(routeGrid.width / ROUTE_PACK_SIDE) - 1;
  // Blocks are fetched on both sides of the +-180 seam (col 0 and last col), never across the middle of the globe.
  expect(blockCols.has(0)).toBe(true);
  expect(blockCols.has(maxBlockCol)).toBe(true);
  expect(blockCols.size).toBeLessThanOrEqual(4);
  expect(frames.length).toBeGreaterThan(0);
});

it('estimates incremental weather deltas (tiles, route extras, points, headroom) and dedupes cached data with zero extra network calls on pan', async () => {
  const caches = cacheStorage();
  const net = network({ buildId: A, routePacks: true });
  const pointA = { lat: 45.5, lon: 6.5 };
  const pointB = { lat: 45.6, lon: 6.6 };
  const estimate = createEstimator({ api: API, fetch: net.fetchImpl, caches, store: db, now: () => NOW });

  // Fresh estimate includes map tiles, route extras, deduplicated points, and overlapping-run headroom.
  const fresh = await estimate({ bounds: BOUNDS, detail: [], points: [pointA, pointA] }, live);
  expect(fresh.tiles).toBeGreaterThan(0);
  expect(fresh.route).toBeGreaterThan(0);
  expect(fresh.points).toBeGreaterThan(0);
  expect(fresh.weather).toBe(fresh.tiles + fresh.route + fresh.points);
  expect(fresh.headroom).toBe(fresh.weather);

  // Route line packs also include route extras and points.
  const routeEstimate = await estimate({ bounds: BOUNDS, detail: [], line: [pointA, pointB], points: [pointA, pointB] }, live);
  expect(routeEstimate.route).toBeGreaterThan(0);
  expect(routeEstimate.points).toBe(fresh.points * 2);

  // Panning within the same model makes zero extra network calls.
  const requestsBeforePan = net.seen.length;
  const shiftedBounds: GeographicBounds = [6.1, 45.1, 7.1, 46.1];
  const panned = await estimate({ bounds: shiftedBounds, detail: [] }, live);
  expect(panned.weather).toBeGreaterThan(0);
  expect(net.seen.length).toBe(requestsBeforePan);

  // Sync the pack (tiles, route packs, and pointA) into local storage, then re-estimate.
  const pack = await createPack(db, { id: 'est-alps', name: 'Alps', bounds: BOUNDS, points: [pointA] }, NOW);
  await syncPack(deps(network({ buildId: A, routePacks: true }).fetchImpl, caches), pack.id, live);

  const afterSync = await estimate({ bounds: BOUNDS, detail: [], points: [pointA] }, live);
  expect(afterSync).toEqual({ tiles: 0, route: 0, points: 0, weather: 0, headroom: 0 });

  // Adding an uncached point reports only the incremental point delta and its headroom.
  const withNewPoint = await estimate({ bounds: BOUNDS, detail: [], points: [pointA, pointB] }, live);
  expect(withNewPoint.tiles).toBe(0);
  expect(withNewPoint.route).toBe(0);
  expect(withNewPoint.points).toBe(fresh.points);
  expect(withNewPoint.weather).toBe(fresh.points);
  expect(withNewPoint.headroom).toBe(fresh.points);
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

it('keeps complete build A active and intact across all replacement fault-injection modes and repairs B cleanly on healthy retry', async () => {
  const point = { lat: 45.5, lon: 6.5 };
  const cycleB = '2026-10-30T06:00:00.000Z';
  const manifestA = manifestOf(A), tilesA = packTiles(layoutOf(manifestA), gridsOf(manifestA), BOUNDS);
  const manifestB = manifestOf(B, cycleB), tilesB = packTiles(layoutOf(manifestB), gridsOf(manifestB), BOUNDS);
  const frame0 = manifestA.frames[0]!.id;
  const f006 = manifestB.frames.find(f => f.id === 'f006')?.id ?? manifestB.frames[2]!.id;
  const sampleLayer = manifestA.layers[0]!;
  const overviewTileA = tilesA.find(t => t.kind.startsWith('overview-'))!;
  const precipTileA = tilesA.find(t => t.kind.startsWith('field-'))!;
  const liftTileA = tilesA.find(t => t.kind.startsWith('lift-'))!;
  const overviewTileB = tilesB.find(t => t.kind.startsWith('overview-'))!;
  const precipTileB = tilesB.find(t => t.kind.startsWith('field-'))!;
  const liftTileB = tilesB.find(t => t.kind.startsWith('lift-'))!;
  const FAULT_AT = NOW + 60_000, REPAIR_AT = NOW + 120_000;

  const scenarios: ReadonlyArray<{
    readonly name: string;
    readonly status?: (url: string) => number | undefined;
    readonly abortAtPoint?: boolean;
    readonly expectMissing?: (missing: PackBuildMissing | undefined) => void;
    readonly expectRepair: (seen: readonly string[]) => void;
  }> = [
    {
      name: '404-overview-and-precip',
      status: url => /\/(?:overview-\d+|field-[a-z0-9-]+)\//.test(url) ? 404 : undefined,
      expectMissing: missing => {
        expect(missing?.overview?.length).toBeGreaterThan(0);
        expect(missing?.field?.length).toBeGreaterThan(0);
        expect(missing?.lift).toBeUndefined();
        expect(missing?.fine).toBeUndefined();
      },
      expectRepair: seen => {
        const data = seen.filter(url => /\/data\/[^/]+\/(?:pack\?|[a-z0-9-]+\/\d)/.test(url));
        expect(data.length).toBeGreaterThan(0);
        expect(data.some(url => /overview-\d+/.test(url))).toBe(true);
        expect(data.some(url => /field-/.test(url))).toBe(true);
        expect(data.every(url => /(?:overview-\d+|field-)/.test(url) && !/(?:^|[,/])(?:fine|lift-\d+|wind)/.test(url))).toBe(true);
      }
    },
    {
      name: '404-single-hour-f006',
      status: url => url.includes(`/data/${f006}/`) ? 404 : undefined,
      expectMissing: missing => {
        const keys = Object.values(missing ?? {}).flatMap(list => list ?? []);
        expect(keys.length).toBeGreaterThan(0);
        expect(keys.every(key => key.startsWith(`${f006}/`))).toBe(true);
      },
      expectRepair: seen => {
        const data = seen.filter(url => /\/data\/[^/]+\/(?:pack\?|[a-z0-9-]+\/\d)/.test(url));
        expect(data.length).toBeGreaterThan(0);
        expect(data.every(url => url.includes(`/data/${f006}/`))).toBe(true);
      }
    },
    {
      name: '404-all-lift',
      status: url => /\/lift-\d+\//.test(url) ? 404 : undefined,
      expectMissing: missing => {
        expect(missing?.lift?.length).toBeGreaterThan(0);
        expect(missing?.fine).toBeUndefined();
        expect(missing?.overview).toBeUndefined();
        expect(missing?.field).toBeUndefined();
      },
      expectRepair: seen => {
        const data = seen.filter(url => /\/data\/[^/]+\/(?:pack\?|[a-z0-9-]+\/\d)/.test(url));
        expect(data.length).toBeGreaterThan(0);
        expect(data.every(url => /lift-\d+/.test(url) && !/(?:^|[,/])(?:fine|overview-|field-|wind)/.test(url))).toBe(true);
      }
    },
    {
      name: '404-point-sample',
      status: url => url.includes('/sample?') ? 404 : undefined,
      expectMissing: missing => {
        expect(missing?.points).toEqual(['45.5,6.5']);
        expect(missing?.lift).toBeUndefined();
        expect(missing?.fine).toBeUndefined();
        expect(missing?.overview).toBeUndefined();
        expect(missing?.field).toBeUndefined();
      },
      expectRepair: seen => {
        expect(seen.some(url => url.includes('/sample?'))).toBe(true);
        expect(seen.some(url => /\/data\/[^/]+\/(?:pack\?|[a-z0-9-]+\/\d)/.test(url))).toBe(false);
      }
    },
    {
      name: 'abort-at-point-stage',
      abortAtPoint: true,
      expectRepair: seen => {
        expect(seen.some(url => url.includes('/sample?'))).toBe(true);
        expect(seen.some(url => /\/data\/[^/]+\/(?:pack\?|[a-z0-9-]+\/\d)/.test(url))).toBe(false);
      }
    }
  ];

  for (const scenario of scenarios) {
    const caches = cacheStorage();
    const pack = await createPack(db, { id: `fault-${scenario.name}`, name: 'Alps', bounds: BOUNDS, points: [point] }, NOW);
    const initial = await syncPack(deps(network({ buildId: A }).fetchImpl, caches), pack.id, live);
    expect(initial.whole).toBe(true);
    expect(initial.syncedAt).toBe(NOW);
    expect(await hasPoint(db, A, point)).toBe(true);

    if (scenario.abortAtPoint) {
      const controller = new AbortController();
      const base = network({ buildId: B, cycle: cycleB });
      const abortingFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes(`${B}/sample?`) || url.includes(`${B}/profile?`)) {
          controller.abort(new DOMException('Aborted', 'AbortError'));
          throw controller.signal.reason;
        }
        return base.fetchImpl(input, init);
      }) as unknown as typeof fetch;
      await expect(syncPack({ ...deps(abortingFetch, caches), now: () => FAULT_AT }, pack.id, controller.signal)).rejects.toThrow();
    } else {
      const faulty = network({ buildId: B, cycle: cycleB, status: scenario.status });
      const afterFault = await syncPack({ ...deps(faulty.fetchImpl, caches), now: () => FAULT_AT }, pack.id, live);
      expect(afterFault.whole, scenario.name).toBe(false);
      expect(packWhole(afterFault, FAULT_AT), scenario.name).toBe(false);
      expect(afterFault.checkedAt, scenario.name).toBe(FAULT_AT);
    }

    // Build A remains the sole active/served build with its tiles, point payload, and syncedAt intact; B stays staged (held: false).
    const storedPack = (await db.get('packs', pack.id))!;
    const buildA = storedPack.builds.find(b => b.buildId === A);
    const buildB = storedPack.builds.find(b => b.buildId === B);
    expect(storedPack.syncedAt, scenario.name).toBe(NOW);
    expect(buildA?.held, scenario.name).toBe(true);
    expect(buildB?.held, scenario.name).toBe(false);
    scenario.expectMissing?.(buildB?.missing);
    const held = await heldBuilds(db, FAULT_AT);
    expect(held.latest.get('gfs')?.buildId, scenario.name).toBe(A);
    expect([...held.builds.keys()], scenario.name).toEqual([A]);
    expect(await hasPoint(db, A, point), scenario.name).toBe(true);
    expect(await hasPoint(db, B, point), scenario.name).toBe(false);
    expect(await readPoint(db, A, 'sample', point, [frame0], [sampleLayer]), scenario.name).not.toBeNull();
    expect((await readTiles(db, A, frame0, overviewTileA.kind, overviewTileA.tile, overviewTileA.tile))?.length, scenario.name).toBe(overviewTileA.bytes);
    expect((await readTiles(db, A, frame0, precipTileA.kind, precipTileA.tile, precipTileA.tile))?.length, scenario.name).toBe(precipTileA.bytes);
    expect((await readTiles(db, A, frame0, liftTileA.kind, liftTileA.tile, liftTileA.tile))?.length, scenario.name).toBe(liftTileA.bytes);
    expect((await readTiles(db, A, f006, liftTileA.kind, liftTileA.tile, liftTileA.tile))?.length, scenario.name).toBe(liftTileA.bytes);

    // Subsequent healthy sync repairs only what B lacks, promotes B to whole, and sweeps A's cache, tiles, and points.
    const healthy = network({ buildId: B, cycle: cycleB });
    const repaired = await syncPack({ ...deps(healthy.fetchImpl, caches), now: () => REPAIR_AT }, pack.id, live);
    expect(repaired.whole, scenario.name).toBe(true);
    expect(repaired.syncedAt, scenario.name).toBe(REPAIR_AT);
    expect(packWhole(repaired, REPAIR_AT), scenario.name).toBe(true);
    expect(repaired.builds, scenario.name).toHaveLength(1);
    expect(repaired.builds[0], scenario.name).toMatchObject({ buildId: B, held: true });
    expect(repaired.builds[0]!.missing, scenario.name).toBeUndefined();
    expect((await heldBuilds(db, REPAIR_AT)).latest.get('gfs')?.buildId, scenario.name).toBe(B);
    expect(await hasPoint(db, B, point), scenario.name).toBe(true);
    expect(await readPoint(db, B, 'sample', point, [frame0], [sampleLayer]), scenario.name).not.toBeNull();
    expect((await readTiles(db, B, frame0, overviewTileB.kind, overviewTileB.tile, overviewTileB.tile))?.length, scenario.name).toBe(overviewTileB.bytes);
    expect((await readTiles(db, B, frame0, precipTileB.kind, precipTileB.tile, precipTileB.tile))?.length, scenario.name).toBe(precipTileB.bytes);
    expect((await readTiles(db, B, f006, liftTileB.kind, liftTileB.tile, liftTileB.tile))?.length, scenario.name).toBe(liftTileB.bytes);
    expect(caches.stores.has(buildCache(A)), scenario.name).toBe(false);
    expect((await storedTiles(db, A)).size, scenario.name).toBe(0);
    expect(await hasPoint(db, A, point), scenario.name).toBe(false);
    expect(await readPoint(db, A, 'sample', point, [frame0], [sampleLayer]), scenario.name).toBeNull();
    scenario.expectRepair(healthy.seen);

    await deletePack(deps(healthy.fetchImpl, caches), pack.id);
  }
});

it('records missing.points on cold install so a point-incomplete build cannot displace a complete build on another pack', async () => {
  const point = { lat: 45.5, lon: 6.5 };
  const caches = cacheStorage();
  const existing = await createPack(db, { id: 'complete-a', name: 'Alps A', bounds: BOUNDS, points: [point] }, NOW);
  await syncPack(deps(network({ buildId: A }).fetchImpl, caches), existing.id, live);

  // Cold-install a second pack on newer build B while /sample returns 404.
  const cold = await createPack(db, { id: 'cold-b', name: 'Alps B', bounds: BOUNDS, points: [point] }, NOW);
  const point404 = network({ buildId: B, cycle: '2026-10-30T06:00:00.000Z', status: url => url.includes('/sample?') ? 404 : undefined });
  const incomplete = await syncPack(deps(point404.fetchImpl, caches), cold.id, live);

  expect(incomplete.whole).toBe(false);
  expect(incomplete.builds).toHaveLength(1);
  expect(incomplete.builds[0]).toMatchObject({ buildId: B, held: true, missing: { points: ['45.5,6.5'] } });
  expect(buildMissing(incomplete.builds[0]!)).toBe(true);
  // Because B records missing.points, servedBuilds keeps serving complete build A rather than displacing it with point-incomplete B.
  const packs = await db.getAll('packs');
  expect(servedBuilds(packs, NOW).get('gfs')).toBe(A);
  expect((await heldBuilds(db, NOW)).latest.get('gfs')?.buildId).toBe(A);

  // Healthy retry on cold-b fetches only the missing point and clears missing.points.
  const repairNet = network({ buildId: B, cycle: '2026-10-30T06:00:00.000Z' });
  const repaired = await syncPack(deps(repairNet.fetchImpl, caches), cold.id, live);
  expect(repaired.whole).toBe(true);
  expect(repaired.builds[0]!.missing).toBeUndefined();
  expect(repairNet.seen.some(url => url.includes('/sample?'))).toBe(true);
  expect(repairNet.seen.some(url => /\/data\/[^/]+\/(?:pack\?|[a-z0-9-]+\/\d)/.test(url))).toBe(false);
});

it('quarantines withdrawn build A unconditionally even when replacement B is incomplete', async () => {
  const caches = cacheStorage();
  const pack = await createPack(db, { id: 'rollback-incomplete', name: 'Alps', bounds: BOUNDS }, NOW);
  await syncPack(deps(network({ buildId: A }).fetchImpl, caches), pack.id, live);

  const withdrawnNet = network({
    buildId: B,
    cycle: '2026-10-30T06:00:00.000Z',
    rolledBackFrom: [A],
    status: url => /\/lift-\d+\//.test(url) ? 404 : undefined
  });
  const after = await syncPack(deps(withdrawnNet.fetchImpl, caches), pack.id, live);
  expect(after.whole).toBe(false);
  expect(after.builds.map(b => b.buildId)).toEqual([B]);
  expect((await heldBuilds(db, NOW)).latest.get('gfs')?.buildId).toBe(B);
  expect(await db.get('meta', 'withdrawn')).toContain(A);
  expect(caches.stores.has(buildCache(A))).toBe(false);
});
