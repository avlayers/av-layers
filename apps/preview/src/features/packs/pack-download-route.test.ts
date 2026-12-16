import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GeographicBounds } from '@av/contracts/geometry';
import { encodeRoutePack, joinRoutePacks, ROUTE_LAYERS, ROUTE_PACK_SIDE, ROUTE_PACKS_MAX_BYTES, routePackCells, routePackDataBytes, routePackDays, routePackSurface } from '@av/contracts/route-pack';
import { fieldStrides, liftOverviewStrides, overviewStrides, type FrameLayout } from '@av/contracts/wind-data';
import { packTiles } from '@av/client/pack-plan';
import { routePackReads } from '../../../../../packages/client/src/client-route';
import { renderedFrames } from '@av/contracts/publication';
import { fixturePointSample, fixtureProfileBuild, fixtureProfileResponse, outlookPointBuild } from '../../../../../tests/client-point-fixture';
import { fixtureBuild, fixtureLatest, fixtureManifestV5 } from '../../../../../tests/forecast-fixture';
import { fromPack } from './held-parent';
import { createHeldResponder } from '../../sw/held';
import { VECTOR_TILEJSON_URL } from '../map/basemap';
import { SITE_TILES } from '../sites/site-tiles';
import { createPack, deletePack, syncPack, type PackDownloadDeps } from './pack-download';
import { createEstimator } from './pack-estimate';
import { routePackBounds } from './pack-ids';
import { createPacks } from './packs';
import { buildCache, heldBuilds, openPackStore, packWhole, type PackStore } from './pack-store';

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
