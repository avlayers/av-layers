import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GeographicBounds } from '@av/contracts/geometry';
import { validFrameSpan, WIND_OVERVIEW_CHUNK_BYTES } from '@av/contracts/wind-data';
import * as plan from '@av/client/pack-plan';
import { packSpans, packTiles } from '@av/client/pack-plan';
import { A, API, BOUNDS, cacheStorage, chunkFill, createPackNetwork, gridsOf, layoutOf, live, manifestOf, NOW } from '~tests/pack-download-fixture';
import * as assets from './assets';
import { VECTOR_TILEJSON_URL } from './sources';
import { createPack, deletePack, syncPack, type PackDownloadDeps } from './download';
import { openPackStore, readTiles, type PackStore } from './store';


const network = createPackNetwork(VECTOR_TILEJSON_URL);
let db: PackStore;
// Chunks stored raw: deflate belongs to store.test and the resume case in download-forecast.
beforeEach(async () => {
  vi.stubGlobal('CompressionStream', undefined);
  db = await openPackStore();
  // download-assets exercises the basemap and terrain pyramids.
  vi.spyOn(assets, 'packAssets').mockReturnValue([]);
  vi.spyOn(assets, 'packAssetUrls').mockReturnValue([]);
});
afterEach(async () => { db.close(); await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; }); });
const deps = (fetchImpl: typeof fetch, caches = cacheStorage()): PackDownloadDeps & { caches: ReturnType<typeof cacheStorage> } => ({ api: API, origin: 'https://app.test', airspaceTag: '', store: db, caches, fetch: fetchImpl, now: () => NOW, busyMs: 0 });


const manifest = manifestOf(A), frames = manifest.frames.map(frame => frame.id);
const tiles = packTiles(layoutOf(manifest), gridsOf(manifest), BOUNDS);

async function checkChunks(chunks = tiles, from = 0) {
  for (let i = from; i < frames.length; i++) {
    const frame = frames[i]!;
    for (const { kind, tile, bytes } of chunks) {
      const chunk = await readTiles(db, A, frame, kind, tile, tile);
      const expected = chunkFill(i, tile);
      expect(chunk?.length === bytes && chunk.every(value => value === expected), `${frame} ${kind} ${tile}`).toBe(true);
    }
  }
}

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
  const old = network({ buildId: A, packs: false }), again = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  expect((await syncPack(deps(old.fetchImpl), again.id, live)).whole).toBe(true);
  // Only the lanes already asking when the first refusal lands ask for a pack.
  expect(old.seen.filter(url => url.includes('/pack?')).length).toBeLessThanOrEqual(12);
  // A pack carries many spans.
  expect(spans(old.seen).length).toBeGreaterThan(packs * 4);
  await checkChunks();
});

it('reads a run with a series copy window by window, each chunk stored under its own frame', async () => {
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
  await checkChunks();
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
  let releaseCut!: () => void, released = false, checking = false, recheck = false;
  const earlierStored = new Promise<void>(resolve => { releaseCut = () => { released = true; resolve(); }; });
  const checkEarlier = () => {
    if (released) return;
    if (checking) { recheck = true; return; }
    checking = true; recheck = false;
    void Promise.all([
      ...tiles.map(tile => readTiles(db, A, frames[0]!, tile.kind, tile.tile, tile.tile)),
      ...tiles.filter(tile => tile.kind === 'fine').map(tile => readTiles(db, A, frames[3]!, tile.kind, tile.tile, tile.tile))
    ]).then(held => { checking = false; if (held.every(Boolean)) releaseCut(); else if (recheck) checkEarlier(); });
  };
  const cutFetch: typeof fetch = async (input, init) => {
    if (windows([String(input)]).some(request => request.at === 6)) await earlierStored;
    return cut.fetchImpl(input, init);
  };
  const again = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW), cache = cacheStorage();
  await expect(syncPack(deps(cutFetch, cache), again.id, live, checkEarlier)).rejects.toThrow('Failed to fetch');
  const rest = network({ buildId: A, series: 3 });
  expect((await syncPack(deps(rest.fetchImpl, cache), again.id, live)).whole).toBe(true);
  expect(new Set(windows(rest.seen).map(request => request.url))).toEqual(new Set(asked.filter(request => request.at === 6).map(request => request.url)));
  await checkChunks();
  await deletePack(deps(rest.fetchImpl), again.id);

  // A copy that went between the question and the read: one request learns it, and every chunk arrives frame by frame.
  const went = network({ buildId: A, series: 3, status: url => url.includes('/series/pack') ? 404 : undefined }), third = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW), steps: number[] = [];
  expect((await syncPack(deps(went.fetchImpl), third.id, live, value => steps.push(value.done / value.total))).whole).toBe(true);
  expect(windows(went.seen).length).toBeLessThanOrEqual(12);
  expect(went.seen.some(url => url.includes('/pack?spans='))).toBe(true);
  expect(Math.max(...steps)).toBe(1);
  expect(steps.at(-1)).toBe(1);
  await checkChunks();
  await deletePack(deps(went.fetchImpl), third.id);

  // Hours already past are not stored, though the window that holds them is read; windows wholly past are not asked for.
  const later = Date.parse(manifest.frames[7]!.validTime) + 1_800_000, fourth = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW), late = network({ buildId: A, series: 3 });
  await syncPack({ ...deps(late.fetchImpl), now: () => later }, fourth.id, live);
  expect(new Set(windows(late.seen).map(request => request.at))).toEqual(new Set([6]));
  for (const tile of tiles) expect(await readTiles(db, A, frames[6]!, tile.kind, tile.tile, tile.tile)).toBeNull();
  await checkChunks(tiles, 7);
});

it.each([0, 508])('bounds frame retries when a one-frame series tail disappears at overview chunk %i', async first => {
  // 72 consecutive overview chunks fit one series request (368,640 B), even across the 511/512 page boundary.
  const chunks = Array.from({ length: 72 }, (_, i) => ({ kind: 'overview-2', tile: first + i, bytes: WIND_OVERVIEW_CHUNK_BYTES }));
  const planned = vi.spyOn(plan, 'packTiles').mockReturnValue(chunks);
  const retries: number[] = [], refused: string[] = [];
  const net = network({ buildId: A, status: url => {
    if (url.includes('/series/pack')) return 404;
    // The fixture checks each span in a frame pack under its individual chunk URL too.
    const span = /\/overview-2\/(\d+)(?:-(\d+))?$/.exec(url);
    if (!span) return;
    const start = Number(span[1]), end = Number(span[2] ?? span[1]);
    if (!validFrameSpan(start, end)) { refused.push(span[0]); return 400; }
    for (let tile = start; tile <= end; tile++) retries.push(tile);
  } });
  try {
    const pack = await createPack(db, { name: 'Tail', bounds: BOUNDS }, NOW);
    const later = Date.parse(manifest.frames.at(-1)!.validTime) + 1_800_000;
    const fetchImpl: typeof fetch = (input, init) => String(input).endsWith('/series')
      ? Promise.resolve(Response.json({ frames, kinds: [{ kind: 'overview-2', window: frames.length - 1, chunks: first + chunks.length, chunkBytes: WIND_OVERVIEW_CHUNK_BYTES }] }))
      : net.fetchImpl(input, init);
    const done = await syncPack({ ...deps(fetchImpl), now: () => later }, pack.id, live);
    expect(net.seen.filter(url => url.includes('/series/pack'))).toHaveLength(1);
    expect(refused).toEqual([]);
    expect(retries.sort((a, b) => a - b)).toEqual(chunks.map(chunk => chunk.tile));
    expect(done.whole).toBe(true);
    await checkChunks(chunks, frames.length - 1);
  } finally { planned.mockRestore(); }
});

it('reads neighbouring chunks as one run, and native wind for a detail area frame by frame beside the copy', async () => {
  const area = { bounds: [2, 41, 11, 50] as GeographicBounds, detail: [BOUNDS] }, tiles = packTiles(layoutOf(manifest), gridsOf(manifest), area.bounds, { detail: area.detail });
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
    expect(runs.length).toBeLessThanOrEqual(24);
    const bytes = runs.reduce((sum, [kind, window, chunks]) => { const [first, last = first] = chunks.split('-').map(Number) as [number, number?]; expect(Math.floor(first / 512)).toBe(Math.floor(last / 512));
      return sum + (last - first + 1) * tiles.find(tile => tile.kind === kind)!.bytes * Math.min(kind === 'fine' ? 3 : 6, 8 - Number(window) * (kind === 'fine' ? 3 : 6)); }, 0);
    expect(bytes).toBeLessThanOrEqual(512 * 1024);
    largest = Math.max(largest, bytes);
  }
  expect(largest).toBeGreaterThan(256 * 1024);
  expect(Math.max(...progress)).toBe(1);
  expect(progress.at(-1)).toBe(1);
  await checkChunks(tiles);
}, 30_000);

it('reads frame by frame the kinds a copy lacks, and all of a run whose copy is not of its frames', async () => {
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
  await checkChunks();
  await deletePack(deps(part.fetchImpl), pack.id);
  for (const change of [
    (layout: { frames: string[] }) => ({ ...layout, frames: layout.frames.slice(1) }),
    (layout: { frames: string[] }) => ({ ...layout, frames: [...layout.frames].reverse() }),
    (layout: { frames: string[] }) => ({ ...layout, frames: [...layout.frames, layout.frames[0]] }),
    (layout: { kinds: object[] }) => ({ ...layout, kinds: [...layout.kinds, layout.kinds[0]] }),
    (layout: { kinds: object[] }) => ({ ...layout, kinds: [...layout.kinds, { ...layout.kinds[0], kind: 'wind' }] }),
    (layout: { kinds: object[] }) => ({ ...layout, kinds: layout.kinds.map(kind => ({ ...kind, chunks: undefined })) }),
    (layout: { kinds: Array<{ window: number }> }) => ({ ...layout, kinds: layout.kinds.map(kind => ({ ...kind, window: 0 })) }),
    () => ({ frames: 'none' }), () => null
  ]) {
    const odd = answering(change as never), next = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
    expect((await syncPack(deps(odd.fetchImpl), next.id, live)).whole).toBe(true);
    expect(odd.seen.some(url => url.includes('/series/pack'))).toBe(false);
    await checkChunks();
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

it('ends the stall watch of a body given up unread', async () => {
  // A busy answer with a body: the download cancels it and asks again.
  let busy = true;
  const net = network({ buildId: A }), pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: BOUNDS }, NOW);
  const fetchImpl = ((input, init) => String(input).includes('/pack?') && busy ? (busy = false, Promise.resolve(new Response('busy', { status: 503 }))) : net.fetchImpl(input, init)) as typeof fetch;
  const held = new Set<unknown>(), add = AbortSignal.prototype.addEventListener, remove = AbortSignal.prototype.removeEventListener;
  vi.spyOn(AbortSignal.prototype, 'addEventListener').mockImplementation(function (this: AbortSignal, type, listener, options) { if (type === 'abort') held.add(listener); add.call(this, type, listener, options); });
  vi.spyOn(AbortSignal.prototype, 'removeEventListener').mockImplementation(function (this: AbortSignal, type, listener, options) { held.delete(listener); remove.call(this, type, listener, options); });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const result = syncPack(deps(fetchImpl), pack.id, live);
    // Well inside the 30 s stall watch, so only its end clears a stall timer.
    for (let turn = 0; turn < 100; turn++) await vi.advanceTimersByTimeAsync(10);
    expect((await result).whole).toBe(true);
    expect(busy).toBe(false);
    expect(held.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); vi.restoreAllMocks(); }
});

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
