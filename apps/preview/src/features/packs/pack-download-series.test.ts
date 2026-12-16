import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GeographicBounds } from '@av/contracts/geometry';
import { encodeRoutePack, joinRoutePacks, ROUTE_LAYERS, ROUTE_PACKS_MAX_BYTES, routePackCells, routePackDataBytes, routePackDays, routePackSurface } from '@av/contracts/route-pack';
import { fieldStrides, liftOverviewStrides, overviewStrides, type FrameLayout } from '@av/contracts/wind-data';
import { packSpans, packTiles } from '@av/client/pack-plan';
import { renderedFrames } from '@av/contracts/publication';
import { fixturePointSample, fixtureProfileResponse } from '../../../../../tests/client-point-fixture';
import { fixtureLatest, fixtureManifestV5 } from '../../../../../tests/forecast-fixture';
import { VECTOR_TILEJSON_URL } from '../map/basemap';
import { SITE_TILES } from '../sites/site-tiles';
import { createPack, deletePack, syncPack, type PackDownloadDeps } from './pack-download';
import { openPackStore, readTiles, type PackStore } from './pack-store';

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
