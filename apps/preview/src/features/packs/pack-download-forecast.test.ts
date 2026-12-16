import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GeographicBounds } from '@av/contracts/geometry';
import { encodeRoutePack, joinRoutePacks, ROUTE_LAYERS, ROUTE_PACKS_MAX_BYTES, routePackCells, routePackDataBytes, routePackDays, routePackSurface } from '@av/contracts/route-pack';
import { fieldStrides, liftOverviewStrides, overviewStrides, type FrameLayout } from '@av/contracts/wind-data';
import { selectHostFrame } from '@av/client';
import { packTiles } from '@av/client/pack-plan';
import { frameIndexFor } from '../timeline/timeline-model';
import { routePackReads } from '../../../../../packages/client/src/client-route';
import { renderedFrames } from '@av/contracts/publication';
import { fixturePointSample, fixtureProfileResponse } from '../../../../../tests/client-point-fixture';
import { fixtureBuild, fixtureLatest, fixtureManifestV5 } from '../../../../../tests/forecast-fixture';
import { fromPack } from './held-parent';
import { createHeldResponder } from '../../sw/held';
import { VECTOR_TILEJSON_URL } from '../map/basemap';
import { SITE_TILES } from '../sites/site-tiles';
import { createPack, deletePack, syncLaunchPack, syncPack, type PackDownloadDeps } from './pack-download';
import { ASSET_CACHE, buildCache, hasPoint, heldBuilds, openPackStore, packAge, PackQuotaError, packRetained, packWhole, readTiles, trimPacks, type PackStore } from './pack-store';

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

it('syncLaunchPack stores a standalone launch forecast, map tiles, and box route packs', async () => {
  const detail: GeographicBounds[] = [[6.4, 45.4, 6.6, 45.6]];
  const net = network({ buildId: A, routePacks: true, area: { bounds: BOUNDS, detail } }), env = deps(net.fetchImpl), launch = { lat: 45.5, lon: 6.5 };
  const pack = await createPack(db, { id: 'site:45.5,6.5', name: 'Verbier', bounds: BOUNDS, detail, points: [launch], launch: { slug: 'verbier', version: SITE_TILES.version, site: { name: 'Verbier', ...launch } } }, NOW);
  const done = await syncLaunchPack(env, pack.id, live);
  expect(packWhole(done, NOW)).toBe(true);
  expect(await hasPoint(db, A, launch)).toBe(true);
  expect(net.seen.some(url => url.includes('/route-pack'))).toBe(true);
});
