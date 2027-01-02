import { waitFor } from '~tests/wait-for.js';
import { afterEach, expect, it, vi } from 'vitest';
import { FIELD_CELL_BYTES, FIELD_CHUNK_BYTES, FIELD_TILE_SIZE, FINE_CELL, OVERVIEW_TERRAIN_ENCODING, OVERVIEW_TERRAIN_FIELD, WIND_FINE_CELL_BYTES, WIND_FRAME_LIMIT, WIND_LIFT_MODE, WIND_MSL_HEIGHTS, WIND_OVERVIEW_CHUNK_BYTES, WIND_OVERVIEW_MODES, decodeLift, encodeLift, encodeOverviewMode, encodeWindByte, fieldStrides, liftOverviewLayout, liftOverviewStrides, toBytePlanes, windFrameLayout, windLayout, windOverviewLayout } from '@av/contracts/wind-data';
import { STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { planSample, sampleCells } from '@av/contracts/sample-reduction';
import { decodePackedWindChunk, encodeWindColumns, samplePackedWindColumns } from '@av/records/wind';
import { fixtureBuild } from '~tests/forecast-fixture.ts';
import { preparedBounds, WIND_NUMERIC_BYTES, WIND_WINDOW_BYTES, WIND_WINDOW_ENTRIES, WindCapacityError, WindDataCache, WindDataSource } from './client-wind.ts';
import type { ForecastRequestHandle, ForecastRequestSpec } from './client-request-scheduler.ts';
import type { PreparationBudget } from './client-preparation-budget.ts';
import { createPreparationBudget } from './client-preparation-budget.ts';
import { createForecastRequestScheduler } from './client-request-scheduler.ts';
import { LiftMapSource } from './client-lift-map.ts';
import { isTransientNumericError, WindTransport } from './client-wind-transport.ts';
import { createStallTimeout, STALL_MS } from './client-timeout.ts';
import { bytesResponse, deferred, fakeFetch, jsonResponse, streamResponse } from '~tests/client-fetch.ts';

const TERRAIN_SAMPLE_SPEC = { supportsNoLift: false, noLiftSampleValue: null, supportsLiftFlags: false, zeroOnNoLiftInterpolation: false } as const;

const bounds = [-1, -1, 2, 2] as const;
function build() {
  const result = fixtureBuild();
  result.expiresAtMs = Date.now() + 60000;
  result.manifest.expiresAt = new Date(result.expiresAtMs).toISOString();
  result.manifest.recipe.id = 'gfs';
  result.manifest.descriptors.bounds = [...bounds];
  const grid = { kind: 'regular-latlon' as const, width: 2, height: 2, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
  for (const surface of result.manifest.surfaces) surface.grid = grid;
  return result;
}
const column = { surface: { u: 1, v: 2 }, levels: [{ height: 100, wind: { u: 2, v: 4 } }, { height: 1000, wind: { u: 4, v: 8 } }] };
const wind = encodeWindColumns(Array.from({ length: 256 }, (_, index) => index % 16 < 2 && Math.floor(index / 16) < 2 ? column : null));
/** Writes one interleaved fine cell: `packed` is the terrain status plus the output bit, `liftFlags` both lift flag bytes. */
function setFine(view: DataView, pos: number, terrain: number, lift: number, packed = 16, liftFlags = STATUS_VALID) {
  const stored = (liftFlags & STATUS_MASK) >= STATUS_UNAVAILABLE ? 0 : encodeLift(lift);
  view.setInt16(pos + FINE_CELL.terrain, terrain, true);
  view.setUint16(pos + FINE_CELL.liftMsl, stored, true);
  view.setUint16(pos + FINE_CELL.liftAgl, stored && encodeLift(lift - terrain), true);
  view.setUint8(pos + FINE_CELL.mslFlags, liftFlags); view.setUint8(pos + FINE_CELL.aglFlags, liftFlags);
  view.setUint8(pos + FINE_CELL.packed, packed);
}
/** Fine cells as the batch stores them: byte planes. */
const planes = (cells: Uint8Array) => toBytePlanes(cells, WIND_FINE_CELL_BYTES);
/** A stored fine tile whose every cell holds `terrain` and `lift`. */
const fineTile = (terrain: number, lift: number) => {
  const bytes = new Uint8Array(64 * 64 * WIND_FINE_CELL_BYTES), cells = new DataView(bytes.buffer);
  for (let i = 0; i < 64 * 64; i++) setFine(cells, i * WIND_FINE_CELL_BYTES, terrain, lift);
  return planes(bytes);
};
/** Lift pyramid levels for a fine grid: level 2 stores `fineCount` tiles (the fine mask's), the rest are dense. */
const liftLevels = (grid: { width: number; height: number }, fineCount?: number) => liftOverviewStrides(grid).map(stride => {
  const layout = liftOverviewLayout(grid, stride, stride === 2 ? fineCount : undefined);
  return { stride, shards: Array.from({ length: layout.pages }, (_, page) => ({ sha256: 'e'.repeat(64), indexSha256: 'f'.repeat(64), count: layout.pageCount(page), bytes: layout.pageCount(page) * layout.chunkBytes })) };
});
const fineCells = new Uint8Array(64 * 64 * WIND_FINE_CELL_BYTES), view = new DataView(fineCells.buffer);
for (let i = 0; i < 64 * 64; i++) {
  const inside = i % 64 < 2 && Math.floor(i / 64) < 2;
  if (inside) setFine(view, i * WIND_FINE_CELL_BYTES, 100, 550);
  else setFine(view, i * WIND_FINE_CELL_BYTES, 0, 0, STATUS_OUTSIDE, STATUS_OUTSIDE);
}
const fine = planes(fineCells);
const descriptor = (frame: string) => JSON.stringify({ version: 6, frame, levels: 2, tileSize: 16, fineTileSize: 64,
  wind: [{ sha256: 'a'.repeat(64), bytes: wind.length, indexSha256: 'b'.repeat(64), count: 1 }],
  fine: [{ sha256: 'c'.repeat(64), bytes: fine.length, indexSha256: 'd'.repeat(64), count: 1 }], lift: liftLevels({ width: 2, height: 2 }) });
function layoutDescriptor(pinned: ReturnType<typeof build>, metadata: ReturnType<typeof JSON.parse>) {
  for (const [kind, size, levels] of [['wind', metadata.tileSize, metadata.levels], ['fine', metadata.fineTileSize, undefined]] as const) {
    const grid = pinned.manifest.surfaces.find(surface => surface.kind === (kind === 'wind' ? 'native' : 'fine'))!.grid;
    const layout = windLayout(grid.width, grid.height, size, levels);
    metadata[kind] = Array.from({ length: layout.pages }, (_, page) => ({ ...metadata[kind][0], count: layout.pageCount(page), bytes: layout.pageCount(page) * layout.chunkBytes }));
  }
  for (const level of metadata.overview ?? []) {
    const grid = pinned.manifest.surfaces.find(surface => surface.kind === 'native')!.grid;
    const layout = windOverviewLayout(grid, level.stride);
    level.shards = Array.from({ length: layout.pages }, (_, page) => ({ ...level.shards[0], count: layout.pageCount(page), bytes: layout.pageCount(page) * layout.chunkBytes }));
  }
  metadata.lift = liftLevels(pinned.manifest.surfaces.find(surface => surface.kind === 'fine')!.grid);
  return JSON.stringify(metadata);
}
const reply = (bytes: Uint8Array) => bytesResponse(bytes);
const budgetCache = (budget: PreparationBudget) => new WindDataCache(WIND_NUMERIC_BYTES, WIND_WINDOW_ENTRIES, budget);
/** Tests build overview tiles the way the batch does before publishing: every mode interleaved as float32 u, float32 v, uint8 status. */
const SCRATCH_CELL = WIND_OVERVIEW_MODES * 9, SCRATCH_TILE = 32 * 32 * SCRATCH_CELL;
/** The published chunk for `mode` of one interleaved tile. */
function modeChunk(tile: Uint8Array, mode: number): Uint8Array {
  const view = new DataView(tile.buffer, tile.byteOffset, tile.byteLength), u = new Float32Array(1024), v = new Float32Array(1024), status = new Uint8Array(1024);
  for (let cell = 0; cell < 1024; cell++) {
    const pos = cell * SCRATCH_CELL + mode * 9;
    u[cell] = view.getFloat32(pos, true); v[cell] = view.getFloat32(pos + 4, true); status[cell] = view.getUint8(pos + 8);
  }
  return encodeOverviewMode(u, v, status);
}
/** Published bytes for an overview chunk or span URL, from the interleaved tile of each logical tile. */
function overviewReply(path: string, grid: { width: number; height: number }, tileFor: (tile: number) => Uint8Array): Response {
  const [, stride, lo, hi = lo] = /\/overview-(\d+)\/(\d+)(?:-(\d+))?$/.exec(path)!, tiles = windOverviewLayout(grid, Number(stride)).tiles;
  const out = new Uint8Array((Number(hi) - Number(lo) + 1) * WIND_OVERVIEW_CHUNK_BYTES);
  for (let id = Number(lo); id <= Number(hi); id++) out.set(modeChunk(tileFor(id % tiles), Math.floor(id / tiles)), (id - Number(lo)) * WIND_OVERVIEW_CHUNK_BYTES);
  return reply(out);
}
const API = 'https://api.test', shard = { sha256: 'e'.repeat(64), indexSha256: 'f'.repeat(64) };
/** An overview level whose one shard holds every chunk of `layout`. */
const level = (stride: number, layout: { count: number; chunkBytes: number }) => ({ stride, shards: [{ ...shard, count: layout.count, bytes: layout.count * layout.chunkBytes }] });
const overviewLevels = (grid: Parameters<typeof windOverviewLayout>[0], strides: number[]) => strides.map(stride => level(stride, windOverviewLayout(grid, stride)));
/** A level whose shard `layoutDescriptor` sizes. */
const stubLevel = (stride: number) => ({ stride, shards: [{ ...shard, count: 1, bytes: 1 }] });
/** Serves `frame`'s descriptor and the shared wind and fine chunks. */
const frameFetch = (frame: string) => fakeFetch(url => url.endsWith(`/data/${frame}`) ? jsonResponse(descriptor(frame)) : reply(url.includes('/wind/') ? wind : fine));
const handle = (response: Response): ForecastRequestHandle => ({ response: Promise.resolve(response), settled: Promise.resolve(), promote() {}, cancel() {} });
const forbidGlobalFetch = () => vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('unbounded fetch used'); }));
function reshape(pinned: ReturnType<typeof build>, bounds: [number, number, number, number], grid: object) {
  pinned.manifest.descriptors.bounds = bounds;
  for (const surface of pinned.manifest.surfaces) Object.assign(surface.grid, grid);
}
/** A 128 x 1 row of 8 wind tiles and 2 fine tiles. */
function row128(pinned: ReturnType<typeof build>, frame: string) {
  reshape(pinned, [0, 0, 128, 1], { width: 128, height: 1, lon0: 0 });
  const metadata = JSON.parse(descriptor(frame));
  metadata.wind[0].count = 8; metadata.wind[0].bytes = 8 * globalWind.length;
  metadata.fine[0].count = 2; metadata.fine[0].bytes = 2 * globalFine.length; metadata.lift = liftLevels(pinned.manifest.surfaces[1]!.grid);
  return metadata;
}
/** Repeated global tiles for a chunk or span URL ending in `/<first>[-<last>]`. */
function spanReply(path: string) {
  const [first, last = first] = path.split('/').at(-1)!.split('-').map(Number);
  const tile = path.includes('/wind/') ? globalWind : globalFine, bytes = new Uint8Array((last! - first! + 1) * tile.length);
  for (let offset = 0; offset < bytes.length; offset += tile.length) bytes.set(tile, offset);
  return reply(bytes);
}
/** An interleaved overview tile whose every cell holds `value(mode)` as [u, v, status]. */
function scratchTile(value: (mode: number) => readonly [number, number, number?]) {
  const tile = new Uint8Array(SCRATCH_TILE), view = new DataView(tile.buffer);
  for (let cell = 0; cell < 32 * 32; cell++) for (let mode = 0; mode < WIND_OVERVIEW_MODES; mode++) {
    const [u, v, status = 0] = value(mode), offset = cell * SCRATCH_CELL + mode * 9;
    view.setFloat32(offset, u, true); view.setFloat32(offset + 4, v, true); view.setUint8(offset + 8, status);
  }
  return tile;
}
/** Puts `frame`'s descriptor in `cache` as a fetched entry. */
function seedDescriptor(cache: WindDataCache, pinned: ReturnType<typeof build>, frame: string, charge?: boolean) {
  const entry = cache.take(`${API}/v1/models/${pinned.manifest.model}/runs/${pinned.manifest.buildId}/data/${frame}`, WIND_FRAME_LIMIT, pinned.expiresAtMs, charge);
  const bytes = new TextEncoder().encode(descriptor(frame));
  entry.bytes.set(bytes); entry.used = bytes.length;
  return entry;
}
const sources: WindDataSource[] = [];
/** A source on the test API, disposed after the test. */
const src = (options?: ConstructorParameters<typeof WindDataSource>[1]) => { const source = new WindDataSource(API, options); sources.push(source); return source; };
afterEach(() => { for (const source of sources.splice(0)) source.dispose(); vi.useRealTimers(); });

it('shares escaped frame keys under a path prefix and clears only the exact frame and its children', async () => {
  const pinned = build(), frame = 'h%2F1/2', cache = new WindDataCache();
  pinned.manifest.buildId = 'id%2F/a';
  pinned.manifest.frames[0]!.id = frame;
  const fetchImpl = vi.fn<typeof fetch>(async url => {
    const path = String(url);
    if (path.endsWith('/data-layout')) return new Response(null, { status: 404 });
    if (path.endsWith('/h%252F1%2F2')) return jsonResponse(descriptor(frame));
    return reply(path.includes('/wind/') ? wind : fine);
  });
  const root = `${API}/path/v1/models/gfs/runs/id%252F%2Fa`, descriptorUrl = `${root}/data/h%252F1%2F2`;
  for (let i = 0; i < 2; i++) {
    const source = new WindDataSource(`${API}/path//`, { cache, fetchImpl, priority: 'background' });
    sources.push(source);
    expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
  }
  expect(fetchImpl.mock.calls.map(([url]) => url).sort()).toEqual([
    `${root}/data-layout`, descriptorUrl, `${descriptorUrl}/wind/0`, `${descriptorUrl}/fine/0`
  ].sort());
  const keys = [descriptorUrl, `${descriptorUrl}/fine/0`, `${descriptorUrl}0/fine/0`, `${root}/data-layout`];
  for (const key of keys) cache.recordFailure(key);
  cache.clearFailuresFor(pinned.manifest.buildId, frame);
  expect(keys.map(key => cache.failureRemaining(key) > 0)).toEqual([false, false, true, true]);
});

it('reads one shared layout for background frames, never waits on it in the foreground, and falls back when a build has none', async () => {
  const pinned = build(), [first, second] = pinned.manifest.frames.map(item => item.id) as [string, string];
  let layout = true;
  const paths: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async url => {
    const path = new URL(String(url)).pathname; paths.push(path);
    if (path.endsWith('/data-layout')) return layout ? jsonResponse(JSON.stringify(windFrameLayout(JSON.parse(descriptor(first))))) : new Response(null, { status: 404 });
    const frame = /\/data\/([^/]+)$/.exec(path)?.[1];
    return frame ? jsonResponse(descriptor(frame)) : reply(path.includes('/wind/') ? wind : fine);
  });
  const cache = new WindDataCache();
  const foreground = src({ cache, fetchImpl: fetcher });
  const background = src({ cache, fetchImpl: fetcher, priority: 'background' });
  const json = () => paths.filter(path => !/\/(wind|fine)\/\d+$/.test(path));
  expect(await foreground.load({ build: pinned, frame: first, bounds })).toBe('ready');
  expect(json()).toEqual([expect.stringMatching(new RegExp(`/data/${first}$`))]);
  expect(await background.load({ build: pinned, frame: second, bounds })).toBe('ready');
  expect(json().slice(1)).toEqual([expect.stringMatching(/\/data-layout$/)]);
  paths.length = 0; cache.clear(); layout = false;
  expect(await background.load({ build: pinned, frame: second, bounds })).toBe('ready');
  expect(json()).toEqual([expect.stringMatching(/\/data-layout$/), expect.stringMatching(new RegExp(`/data/${second}$`))]);
  paths.length = 0;
  expect(await background.load({ build: pinned, frame: first, bounds })).toBe('ready');
  expect(json()).toEqual([expect.stringMatching(new RegExp(`/data/${first}$`))]);
});

it('releases a failed layout and switches a promoted load to the frame descriptor', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  let layout: (() => void) | null = null, failLayout = true;
  const paths: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async url => {
    const path = new URL(String(url)).pathname; paths.push(path);
    if (path.endsWith('/data-layout')) {
      if (failLayout) return new Response(null, { status: 503 });
      await new Promise<void>(resolve => { layout = resolve; });
      return jsonResponse(JSON.stringify(windFrameLayout(JSON.parse(descriptor(frame)))));
    }
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(descriptor(frame));
    return reply(path.includes('/wind/') ? wind : fine);
  });
  const cache = new WindDataCache();
  const failed = src({ cache, fetchImpl: fetcher, priority: 'background', retries: 0 });
  try {
    expect(await failed.load({ build: pinned, frame, bounds })).toBe('ready');
    expect(paths.some(path => path.endsWith(`/data/${frame}`))).toBe(true);
    // Only the frame descriptor and the chunks stay allocated: the failed layout entry was released.
    expect(cache.allocatedBytes).toBe(WIND_FRAME_LIMIT + wind.length + fine.length);
  } finally { failed.dispose(); cache.clear(); }
  failLayout = false; paths.length = 0;
  const promoted = src({ cache, fetchImpl: fetcher, priority: 'background' });
  try {
    const pending = promoted.load({ build: pinned, frame, bounds });
    await waitFor(() => expect(layout).not.toBeNull());
    promoted.setPriority('foreground');
    expect(await pending).toBe('ready');
    expect(paths.some(path => path.endsWith(`/data/${frame}`))).toBe(true);
    layout!();
  } finally { promoted.dispose(); cache.clear(); }
});

it('reads resident terrain independent of lift, retaining zero, negative and unmasked cells', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const bytes = fineCells.slice(), cells = new DataView(bytes.buffer);
  for (const [index, elevation] of [[0, 999], [1, 2000], [64, -75], [65, 0]] as const) {
    setFine(cells, index * WIND_FINE_CELL_BYTES, elevation, elevation, 16, STATUS_NO_LIFT);
  }
  const fetchImpl = fakeFetch(url => url.endsWith(`/data/${frame}`) ? jsonResponse(descriptor(frame)) : reply(url.includes('/wind/') ? wind : planes(bytes)));
  const source = src({ fetchImpl });
  expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
  expect(source.groundAt(0, 0)).toBe(999);
  expect(source.groundAt(0, 0.2)).toBeCloseTo(1199.2, 6);
  expect(source.groundAt(1, 0)).toBe(-75);
  expect(source.groundAt(1, 1)).toBe(0);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
});

it('loads once per view and samples surface, AGL, and lift without requests', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const fetcher = frameFetch(frame);
  const globalFetch = vi.fn(); vi.stubGlobal('fetch', globalFetch);
  const source = src({ fetchImpl: fetcher });
  expect(await source.load({ build: pinned, frame: pinned.manifest.frames[0].id, bounds })).toBe('ready');
  expect(source.sample(0.5, 0.5, 'surface')).toEqual({ status: 'valid', u: 1, v: 2 });
  expect(source.sample(0.5, 0.5, 450)).toEqual({ status: 'valid', u: 3, v: 6 });
  expect(source.sample(0.5, 0.5, 'lift')).toEqual({ status: 'valid', u: 3, v: 6 });
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(globalFetch).not.toHaveBeenCalled();
  pinned.expiresAtMs = Date.now() - 1;
  expect(source.sample(0.5, 0.5, 'surface').status).toBe('unavailable');
});

it('accepts a compressed numeric chunk whose encoded length differs', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const fetcher = vi.fn<typeof fetch>(async url => {
    if (String(url).endsWith(`/data/${frame}`)) return jsonResponse(descriptor(frame));
    const bytes = String(url).includes('/wind/') ? wind : fine;
    return new Response(Uint8Array.from(bytes), { headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.length + 1000), 'content-encoding': 'gzip' } });
  });
  const source = src({ fetchImpl: fetcher });
  expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
  expect(source.sample(0.5, 0.5, 'surface')).toEqual({ status: 'valid', u: 1, v: 2 });
});

it('reuses validated immutable chunks across panning, replacement views and timeline returns', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, cache = new WindDataCache();
  const fetcher = vi.fn<typeof fetch>(async url => String(url).includes('/wind/') || String(url).includes('/fine/')
    ? reply(String(url).includes('/wind/') ? wind : fine)
    : jsonResponse(descriptor(String(url).split('/').at(-1)!)));
  const source = src({ fetchImpl: fetcher, cache });
  expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
  source.dispose();
  const replacement = src({ fetchImpl: fetcher, cache });
  expect(await replacement.load({ build: pinned, frame, bounds: [0.1, 0.1, 0.9, 0.9] })).toBe('ready');
  expect(replacement.sample(0.5, 0.5, 450)).toEqual({ status: 'valid', u: 3, v: 6 });
  expect(fetcher).toHaveBeenCalledTimes(3);
  const nextFrame = pinned.manifest.frames[1].id;
  expect(await replacement.load({ build: pinned, frame: nextFrame, bounds })).toBe('ready');
  expect(fetcher).toHaveBeenCalledTimes(6);
  expect(await replacement.load({ build: pinned, frame, bounds })).toBe('ready');
  expect(fetcher).toHaveBeenCalledTimes(6);
  replacement.dispose(); cache.clear();
  const reopened = src({ fetchImpl: fetcher, cache });
  expect(await reopened.load({ build: pinned, frame, bounds })).toBe('ready');
  expect(fetcher).toHaveBeenCalledTimes(9);
});

it('charges active and in-flight buffers to the shared numeric memory budget', () => {
  const cache = new WindDataCache(), chunkBytes = 256 * 1024, expires = Date.now() + 60_000;
  const pinned = Array.from({ length: WIND_NUMERIC_BYTES / chunkBytes }, (_, index) => cache.take(String(index), chunkBytes, expires));
  expect(() => cache.take('over-budget', chunkBytes, expires)).toThrow('byte budget');
  const reusable = pinned[0]; reusable.used = chunkBytes;
  cache.release(reusable);
  const fresh = cache.take('new', chunkBytes, expires);
  expect(() => cache.take('0', chunkBytes, expires)).toThrow('byte budget');
  cache.release(fresh);
  for (const entry of pinned.slice(1)) cache.release(entry);
  cache.clear();
});

it('keeps detail on the camera when a padded view exceeds one admission', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const grid = { kind: 'regular-latlon' as const, width: 144, height: 128, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
  for (const surface of pinned.manifest.surfaces) surface.grid = grid;
  pinned.manifest.descriptors.bounds = [0, 0, 144, 80];
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = overviewLevels(grid, [2, 4, 8]);
  const fetcher = vi.fn<typeof fetch>(async url => String(url).endsWith(`/data/${frame}`)
    ? jsonResponse(layoutDescriptor(pinned, metadata))
    : reply(String(url).includes('/wind/') ? wind : fine));
  const source = src({ fetchImpl: fetcher });
  const core = [1, 1, 3, 3] as const;
  expect(await source.load({ build: pinned, frame, bounds: [-180, -10, 180, 10], core })).toBe('ready');
  expect(source.admitted).toEqual([...core]);
  const requests = fetcher.mock.calls.slice(1).map(([url]) => String(url));
  expect(requests.some(url => url.includes('/wind/'))).toBe(true);
  expect(requests.some(url => url.includes('/overview-'))).toBe(false);
});

it('retains a rested timeline beyond one view admission', () => {
  const cache = new WindDataCache(WIND_WINDOW_BYTES, WIND_WINDOW_ENTRIES), chunkBytes = 1024 * 1024, expires = Date.now() + 60_000;
  for (let index = 0; index < 16; index++) cache.take(String(index), chunkBytes, expires);
  expect(cache.allocatedBytes).toBe(16 * chunkBytes);
  cache.clear();
});

it('keeps cancelled allocations charged until their requests settle', async () => {
  const cache = new WindDataCache(), expires = Date.now() + 60_000;
  const pinned = cache.take('resident', WIND_NUMERIC_BYTES - 32 * 1024, expires);
  let settle!: () => void;
  const fetcher = vi.fn<typeof fetch>((_url, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => { settle = () => reject(init!.signal!.reason); }, { once: true });
  }));
  const source = src({ fetchImpl: fetcher, cache }), current = build();
  const load = source.load({ build: current, frame: current.manifest.frames[0].id, bounds });
  const rejected = expect(load).rejects.toMatchObject({ name: 'AbortError' });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  source.dispose();
  expect(() => cache.take('replacement', 32 * 1024, expires)).toThrow('byte budget');
  settle(); await rejected;
  const replacement = cache.take('replacement', 32 * 1024, expires);
  cache.release(replacement); cache.release(pinned);
});

it('demotes future chunk and preparation claims after a held descriptor', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const budget = createPreparationBudget(4 * 1024 * 1024), reserve = vi.spyOn(budget, 'reserve');
  let resolveDescriptor!: (response: Response) => void;
  const fetcher = vi.fn<typeof fetch>(async url => String(url).endsWith(`/data/${frame}`)
    ? new Promise(resolve => { resolveDescriptor = resolve; })
    : reply(String(url).includes('/wind/') ? wind : fine));
  const scheduler = createForecastRequestScheduler({ fetchImpl: fetcher, budget });
  const request = vi.fn((spec: ForecastRequestSpec) => scheduler.request(spec));
  const source = src({ budget, request, coalesceSpans: false });
  const pending = source.load({ build: pinned, frame, bounds });
  try {
    await waitFor(() => expect(resolveDescriptor).toBeDefined());
    expect(request.mock.calls[0][0].priority).toBe('foreground');
    source.setPriority('background');
    resolveDescriptor(jsonResponse(descriptor(frame)));
    expect(await pending).toBe('ready');
    expect(request.mock.calls.slice(1).map(([spec]) => spec.priority)).toEqual(['background', 'background']);
    source.field('surface'); source.prepare('surface', 8);
    expect(reserve.mock.calls.filter(([category]) => category === 'wind-numeric').slice(1).every(([, , priority]) => priority === 'background')).toBe(true);
    expect(reserve.mock.calls.some(([category, , priority]) => category === 'wind-sampler' && priority === 'background')).toBe(true);
    expect(reserve.mock.calls.some(([category, , priority]) => category === 'wind-prepared' && priority === 'background')).toBe(true);
    source.promote(); source.field(450); source.prepare(450, 8);
    expect(reserve.mock.calls.some(([category, , priority]) => category === 'wind-sampler' && priority === 'foreground')).toBe(true);
    expect(reserve.mock.calls.some(([category, , priority]) => category === 'wind-prepared' && priority === 'foreground')).toBe(true);
  } finally { source.dispose(); scheduler.dispose(); await Promise.allSettled([pending]); }
});

it('reselects queued shared requests without changing their handles or cancelling another owner', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, cache = new WindDataCache();
  cache.release(seedDescriptor(cache, pinned, frame));
  const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>(), signals = new Map<string, AbortSignal>();
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const path = String(url); signals.set(path, init!.signal!);
    return new Response(new ReadableStream<Uint8Array>({ start(controller) { streams.set(path, controller); } }), { headers: { 'content-type': 'application/octet-stream' } });
  });
  const scheduler = createForecastRequestScheduler({ fetchImpl: fetcher }); scheduler.setForegroundPending(1, true);
  const handles: ForecastRequestHandle[] = [];
  const request = vi.fn((spec: ForecastRequestSpec) => { const handle = scheduler.request(spec); handles.push(handle); return handle; });
  const first = src({ cache, request, priority: 'background', coalesceSpans: false });
  const second = src({ cache, request, priority: 'background', coalesceSpans: false });
  const one = first.load({ build: pinned, frame, bounds }), two = second.load({ build: pinned, frame, bounds });
  const outcomes = Promise.allSettled([one, two]);
  try {
    await waitFor(() => expect(scheduler.stats().queued).toBe(2));
    expect(fetcher).not.toHaveBeenCalled();
    const originals = handles.map(handle => handle.response);
    second.setPriority('foreground');
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    first.setPriority('foreground'); first.setPriority('background');
    expect(handles.map(handle => handle.response)).toEqual(originals);
    expect(handles).toHaveLength(2);
    expect([...signals.values()].every(signal => !signal.aborted)).toBe(true);
    for (const [path, stream] of streams) { stream.enqueue(path.includes('/wind/') ? wind : fine); stream.close(); }
    expect(await one).toBe('ready'); expect(await two).toBe('ready');
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally { first.dispose(); second.dispose(); scheduler.dispose(); await outcomes; cache.clear(); }
});

it.each(['resolve', 'reject'] as const)('holds direct response and destination until the first body cancellation %ss', async mode => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, budget = createPreparationBudget(2 * 1024 * 1024);
  let finish!: () => void;
  const cancel = vi.fn(() => new Promise<void>((resolve, reject) => { finish = () => mode === 'resolve' ? resolve() : reject(new Error('cancel failed')); }));
  const response = jsonResponse(new ReadableStream<Uint8Array>({ cancel }));
  const source = src({ budget, fetchImpl: vi.fn(async () => response) });
  const pending = source.load({ build: pinned, frame, bounds });
  const outcome = pending.then(() => 'resolved', () => 'rejected');
  try {
    await waitFor(() => expect(budget.snapshot()).toEqual({ 'wind-numeric': WIND_FRAME_LIMIT, response: WIND_FRAME_LIMIT }));
    source.dispose();
    await waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    expect(budget.snapshot()).toEqual({ 'wind-numeric': WIND_FRAME_LIMIT, response: WIND_FRAME_LIMIT });
    expect(response.body?.locked).toBe(true);
    finish();
    expect(await outcome).toBe('rejected');
    expect(response.body?.locked).toBe(false);
    expect(budget.used).toBe(0);
  } finally { finish?.(); source.dispose(); await outcome; }
});

it('allows foreground raster and JSON while a real background wind wave is gated', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, MiB = 1024 * 1024;
  const budget = createPreparationBudget(2 * MiB, { foregroundReserveBytes: MiB });
  const cache = budgetCache(budget);
  cache.release(seedDescriptor(cache, pinned, frame, false));
  const fetcher = fakeFetch(async path => {
    if (path.endsWith('/selected-raster')) return new Response(new Uint8Array([1, 2]));
    if (path.endsWith('/selected-json')) return new Response('{}');
    return reply(path.includes('/wind/') ? wind : fine);
  });
  const scheduler = createForecastRequestScheduler({ budget, fetchImpl: fetcher });
  scheduler.setForegroundPending(1, true);
  const source = src({ cache, budget, priority: 'background', request: spec => scheduler.request(spec), coalesceSpans: false });
  const pending = source.load({ build: pinned, frame, bounds });
  const outcome = Promise.allSettled([pending]);
  try {
    await waitFor(() => expect(scheduler.stats().queued).toBeGreaterThan(0));
    expect(fetcher).not.toHaveBeenCalled();
    const raster = scheduler.request({ url: 'https://api.test/selected-raster', kind: 'raster', priority: 'foreground', maxResponseBytes: 1024 });
    const json = scheduler.request({ url: 'https://api.test/selected-json', kind: 'json', priority: 'foreground', maxResponseBytes: 1024 });
    const processing = budget.reserve('selected-processing', 512 * 1024)!;
    expect(processing).not.toBeNull();
    expect(Array.from(new Uint8Array(await (await raster.response).arrayBuffer()))).toEqual([1, 2]);
    expect(await (await json.response).text()).toBe('{}');
    await Promise.all([raster.settled, json.settled]); processing.release();
    expect(scheduler.stats().queued).toBeGreaterThan(0);
    scheduler.setForegroundPending(1, false);
    expect(await pending).toBe('ready');
  } finally { source.dispose(); scheduler.dispose(); await outcome; cache.clear(); }
  expect(budget.used).toBe(0);
});

it('refetches malformed chunks instead of retaining failed validation in the shared cache', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, cache = new WindDataCache();
  let corrupt = true;
  const fetcher = vi.fn<typeof fetch>(async url => {
    if (String(url).endsWith(`/data/${frame}`)) return jsonResponse(descriptor(frame));
    if (!String(url).includes('/wind/')) return reply(fine);
    const bytes = Uint8Array.from(wind);
    if (corrupt) new DataView(bytes.buffer).setFloat32(12, NaN, true);
    return reply(bytes);
  });
  const failed = src({ fetchImpl: fetcher, cache });
  await expect(failed.load({ build: pinned, frame, bounds })).rejects.toThrow('Invalid wind');
  failed.dispose(); corrupt = false;
  const source = src({ fetchImpl: fetcher, cache });
  expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
  expect(source.sample(0.5, 0.5, 'surface')).toEqual({ status: 'valid', u: 1, v: 2 });
  expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/wind/'))).toHaveLength(2);
});

it('preserves AGL and lift targets beside missing vertical brackets', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const gapped = encodeWindColumns(Array.from({ length: 256 }, () => ({
    surface: { u: 1, v: 2 }, levels: [
      { height: 100, wind: { u: 1, v: 2 } }, null,
      { height: 300, wind: { u: 3, v: 6 } }, { height: 400, wind: { u: 4, v: 8 } }
    ]
  })));
  const companion = Uint8Array.from(fineCells), targets = new DataView(companion.buffer);
  setFine(targets, 0, 99, 299);
  const metadata = JSON.parse(descriptor(frame));
  metadata.levels = 4; metadata.wind[0].bytes = gapped.length;
  const fetcher = vi.fn<typeof fetch>(async url => String(url).endsWith(`/data/${frame}`)
    ? jsonResponse(metadata)
    : reply(String(url).includes('/wind/') ? gapped : planes(companion)));
  const source = src({ fetchImpl: fetcher });
  expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
  expect(source.sample(0, 0, 'lift')).toEqual({ status: 'unavailable', u: null, v: null });
  expect(source.sample(0, 0, 200)).toEqual({ status: 'unavailable', u: null, v: null });
  expect(source.sample(0, 0, 'surface')).toEqual({ status: 'valid', u: 1, v: 2 });
});

it.each([FINE_CELL.mslFlags, FINE_CELL.aglFlags, FINE_CELL.packed, 9])('rejects invalid companion flags at byte %s', async offset => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, companion = Uint8Array.from(fineCells);
  companion[offset] = 0xff;
  const fetcher = vi.fn<typeof fetch>(async url => String(url).endsWith(`/data/${frame}`)
    ? jsonResponse(layoutDescriptor(pinned, JSON.parse(descriptor(frame))))
    : reply(String(url).includes('/wind/') ? wind : planes(companion)));
  const source = src({ fetchImpl: fetcher });
  await expect(source.load({ build: pinned, frame, bounds })).rejects.toThrow('Invalid numeric companion');
  expect(source.sample(0, 0, 'surface').status).toBe('unavailable');
});

it('returns unavailable for old builds and cancels a superseded request', async () => {
  let call = 0;
  const fetcher = vi.fn<typeof fetch>((_url, init) => ++call === 1 ? new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true })) : Promise.resolve(new Response(null, { status: 409 })));
  vi.stubGlobal('fetch', fetcher);
  const source = new WindDataSource('https://api.test'), pinned = build();
  const pending = source.load({ build: pinned, frame: pinned.manifest.frames[0].id, bounds });
  const rejection = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  expect(await source.load({ build: pinned, frame: pinned.manifest.frames[0].id, bounds })).toBe('unavailable');
  await rejection;
  expect(source.sample(0.5, 0.5, 'surface').status).toBe('unavailable');
});

it('waits for aborted loads to release their responses before starting replacements', async () => {
  let finish!: () => void;
  let calls = 0;
  const fetcher = vi.fn<typeof fetch>((_url, init) => ++calls === 1
    ? new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => { finish = () => reject(init!.signal!.reason); }, { once: true }))
    : Promise.resolve(new Response(null, { status: 404 })));
  const pinned = build(), source = src({ fetchImpl: fetcher }), frame = pinned.manifest.frames[0].id;
  const first = source.load({ build: pinned, frame, bounds });
  const aborted = expect(first).rejects.toMatchObject({ name: 'AbortError' });
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  const second = source.load({ build: pinned, frame, bounds });
  await Promise.resolve();
  expect(fetcher).toHaveBeenCalledTimes(1);
  finish();
  await aborted;
  expect(await second).toBe('unavailable');
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('rejects oversized descriptors before parsing or requesting chunks', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => jsonResponse(' '.repeat(32 * 1024 + 1)));
  const pinned = build(), source = src({ fetchImpl: fetcher });
  await expect(source.load({ build: pinned, frame: pinned.manifest.frames[0].id, bounds })).rejects.toThrow('exceeds budget');
  expect(fetcher).toHaveBeenCalledTimes(1);
});

function globalBuild(wrapLongitude: boolean) {
  const pinned = build();
  pinned.expiresAtMs = Date.now() + 600_000;
  pinned.manifest.expiresAt = new Date(pinned.expiresAtMs).toISOString();
  pinned.manifest.descriptors.bounds = [-180, -1, 180, 2];
  const grid = { kind: 'regular-latlon' as const, width: 1440, height: 2, lon0: -180, lat0: 0, dx: 0.25, dy: 1, earthRadiusM: 6371000, wrapLongitude };
  for (const surface of pinned.manifest.surfaces) surface.grid = grid;
  return pinned;
}

const globalWind = encodeWindColumns(Array.from({ length: 256 }, () => column));
const globalFine = fineTile(100, 550);

it('opens the pan margin during a visible span, sharing its donors, and skips the split on a warm view', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, cache = new WindDataCache();
  reshape(pinned, [0, 0, 127, 47], { width: 128, height: 48, lat0: 47, dy: -1 });
  const transfers = new Map<string, ReturnType<typeof streamResponse>>();
  const fetchImpl = fakeFetch(url => {
    if (url.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, JSON.parse(descriptor(frame))));
    if (!url.includes('/wind/')) return spanReply(url);
    const read = streamResponse({ headers: { 'content-type': 'application/octet-stream' } });
    transfers.set(url.split('/').at(-1)!, read);
    return read.response;
  });
  const make = () => src({ cache, fetchImpl, coalesceSpans: true });
  const visible = make(), whole = make(), request = { build: pinned, frame, bounds: [1, 3, 25, 46] as const };
  const fill = vi.fn(() => whole.load(request));
  const screen = { south: 20, north: 46, fill };
  const first = visible.load({ ...request, screen });
  await waitFor(() => expect([...transfers.keys()]).toEqual(['0-1', '8-9']));
  const row = transfers.get('0-1')!.stream;
  row.enqueue(globalWind);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(fill).not.toHaveBeenCalled();
  row.enqueue(globalWind);
  await waitFor(() => expect(transfers.has('16-17')).toBe(true));
  row.close();
  const finish = (key: string) => {
    const { stream } = transfers.get(key)!;
    stream.enqueue(globalWind); stream.enqueue(globalWind); stream.close();
  };
  finish('8-9');
  expect(await first).toBe('ready');
  expect(visible.sample(20, 25, 'surface')).toEqual({ status: 'valid', ...column.surface });
  expect(visible.admitted).toEqual([1, 20, 25, 46]);
  expect(visible.sample(16.5, 25, 'surface')).toEqual({ status: 'valid', ...column.surface });
  expect(visible.sample(15.5, 25, 'surface').status).toBe('unavailable');
  expect(visible.sample(12, 25, 'surface').status).toBe('unavailable');
  expect(visible.sample(2, 25, 'surface').status).toBe('outside');
  visible.dispose();
  finish('16-17');
  expect(await fill.mock.results[0]!.value).toBe('ready');
  expect(whole.sample(12, 25, 450)).toEqual({ status: 'valid', u: 3, v: 6 });
  const warm = make();
  expect(await warm.load({ ...request, screen })).toBe('ready');
  expect(warm.admitted).toEqual(request.bounds);
  expect(fill).toHaveBeenCalledOnce();
  expect(fetchImpl).toHaveBeenCalledTimes(5);
  warm.dispose(); whole.dispose(); cache.evictUnreferenced();
  expect(cache.allocatedBytes).toBe(0);
});

it('stages only new foreground rows with enough lanes for the full view', () => {
  const cache = new WindDataCache(), transport = new WindTransport(cache, undefined, {});
  const rows = [0, 1, 8, 9, 16, 17], first = new Set(rows.slice(0, 4));
  const eligible = () => transport.canStage(API, rows, globalWind.length, first, 1);
  expect(eligible()).toBe(true);
  expect(transport.canStage(API, rows, globalWind.length, first, 10)).toBe(false);
  expect(transport.canStage(API, rows.slice(1), globalWind.length, new Set([1, 8, 9]), 1)).toBe(false);
  transport.setPriority('background');
  expect(eligible()).toBe(false);
  transport.setPriority('foreground');
  const pending = cache.take(`${API}/wind/8`, globalWind.length, Date.now() + 60_000);
  expect(eligible()).toBe(false);
  cache.release(pending);
});

it('keeps adjacent rows in a single span across the screen edge', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  reshape(pinned, [0, 0, 31, 47], { width: 32, height: 48, lat0: 47, dy: -1 });
  const fetchImpl = fakeFetch(url => url.endsWith(`/data/${frame}`)
    ? jsonResponse(layoutDescriptor(pinned, JSON.parse(descriptor(frame)))) : spanReply(url));
  const source = src({ fetchImpl, coalesceSpans: true }), fill = vi.fn();
  await source.load({ build: pinned, frame, bounds: [1, 3, 25, 46], screen: { south: 20, north: 46, fill } });
  expect(fill).not.toHaveBeenCalled();
  expect(fetchImpl.mock.calls.map(([url]) => String(url).split('/').at(-1))).toContain('0-5');
});

it('loads both seam edges for wrapping grids and keeps regional grids unwrapped', async () => {
  const pinned = globalBuild(true), frame = pinned.manifest.frames[0].id;
  const fetcher = vi.fn<typeof fetch>(async url => String(url).endsWith(`/data/${frame}`)
    ? jsonResponse(layoutDescriptor(pinned, JSON.parse(descriptor(frame))))
    : reply(String(url).includes('/wind/') ? globalWind : globalFine));
  const source = src({ fetchImpl: fetcher });
  expect(await source.load({ build: pinned, frame, bounds: [179.85, 0, 179.95, 1] })).toBe('ready');
  const east = source.sample(0.5, 179.95, 450);
  expect(east).toEqual({ status: 'valid', u: 3, v: 6 });
  expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/wind/0'))).toBe(true);
  expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/fine/0'))).toBe(true);
  expect(await source.load({ build: pinned, frame, bounds: [-179.95, 0, -179.85, 1] })).toBe('ready');
  expect(source.sample(0.5, -179.95, 450)).toEqual(east);
  fetcher.mockClear();
  expect(await source.load({ build: globalBuild(false), frame, bounds: [179.55, 0, 179.7, 1] })).toBe('ready');
  expect(source.sample(0.5, 179.6, 450).status).toBe('valid');
  expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/wind/0') || String(url).endsWith('/fine/0'))).toBe(false);
});

it('loads just the fixed samples’ donors including the wrapped neighbour and falls back as a whole', async () => {
  const pinned = globalBuild(true), frame = pinned.manifest.frames[0].id, metadata = JSON.parse(descriptor(frame));
  const grid = pinned.manifest.surfaces[0]!.grid;
  metadata.overview = [stubLevel(2)];
  const fetcher = fakeFetch(async path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    if (path.includes('/overview-')) return overviewReply(path, grid, () => scratchTile(() => [7, 9]));
    return reply(path.includes('/wind/') ? globalWind : globalFine);
  });
  const source = src({ fetchImpl: fetcher });
  const load = (longitudes: number[]) => source.load({ build: pinned, frame, bounds: [-180, 0, 180, 1], detailGrids: [{ latitudes: [0.5], longitudes }] });
  expect(await load([-179.9, 179.95])).toBe('ready');
  expect(source.admitted).toBeNull();
  expect(source.sample(0.5, 179.95, 450)).toEqual({ status: 'valid', u: 3, v: 6 });
  expect(fetcher.mock.calls.slice(1).map(([url]) => String(url).split(`/${frame}/`)[1]).sort()).toEqual(['fine/0', 'fine/22', 'wind/0', 'wind/89']);
  expect(await load(Array.from({ length: 90 }, (_, i) => i * 4 - 180))).toBe('ready');
  expect(source.overviewStride).toBe(2);
  expect(source.sample(0.5, 0, 'surface')).toEqual({ status: 'valid', u: 7, v: 9 });
  source.dispose();
});

it('finishes multiple slow chunk waves within the workload deadline', async () => {
  vi.useFakeTimers();
  const pinned = globalBuild(true), frame = pinned.manifest.frames[0].id;
  const fetcher = vi.fn<typeof fetch>((url, init) => {
    if (String(url).endsWith(`/data/${frame}`)) return Promise.resolve(jsonResponse(layoutDescriptor(pinned, JSON.parse(descriptor(frame)))));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(reply(String(url).includes('/wind/') ? globalWind : globalFine)), 2_000);
      init!.signal!.addEventListener('abort', () => { clearTimeout(timer); reject(init!.signal!.reason); }, { once: true });
    });
  });
  const source = src({ fetchImpl: fetcher });
  const load = source.load({ build: pinned, frame, bounds: [-170, 0, 0, 1] });
  await vi.advanceTimersByTimeAsync(35_000);
  expect(await load).toBe('ready');
  expect(fetcher.mock.calls.length).toBeGreaterThan(40);
  expect(source.sample(0.5, -100, 450).status).toBe('valid');
});

it('times out a hanging body and cancels it', async () => {
  vi.useFakeTimers();
  const pinned = build(), frame = pinned.manifest.frames[0].id, cancel = vi.fn();
  const fetcher = vi.fn<typeof fetch>(async () => jsonResponse(new ReadableStream({ pull() {}, cancel })));
  const source = src({ fetchImpl: createStallTimeout()(fetcher) });
  const load = source.load({ build: pinned, frame, bounds });
  const rejected = expect(load).rejects.toMatchObject({ name: 'TimeoutError' });
  await vi.advanceTimersByTimeAsync(STALL_MS);
  await rejected;
  expect(cancel).toHaveBeenCalledOnce();
});

it('loads a slow chunked body that sends one chunk every 10 s for 60 s', async () => {
  vi.useFakeTimers();
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  pinned.expiresAtMs = Date.now() + 300_000;
  pinned.manifest.expiresAt = new Date(pinned.expiresAtMs).toISOString();
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith(`/data/${frame}`)) return jsonResponse(descriptor(frame));
    const payload = String(url).includes('/wind/') ? wind : fine;
    if (!String(url).includes('/wind/')) return reply(payload);
    const parts = 6, step = Math.ceil(payload.length / parts);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const timers: ReturnType<typeof setTimeout>[] = [];
        init?.signal?.addEventListener('abort', () => {
          for (const t of timers) clearTimeout(t);
          controller.error(init.signal!.reason);
        }, { once: true });
        for (let i = 0; i < parts; i++) {
          const slice = payload.subarray(i * step, Math.min(payload.length, (i + 1) * step));
          timers.push(setTimeout(() => {
            if (init?.signal?.aborted) return;
            controller.enqueue(slice);
            if (i === parts - 1) controller.close();
          }, (i + 1) * 10_000));
        }
      }
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
  });
  const source = src({ fetchImpl: createStallTimeout()(fetcher) });
  const load = source.load({ build: pinned, frame, bounds });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await load).toBe('ready');
  expect(source.sample(0.5, 0.5, 450).status).toBe('valid');
});

it('draws a ~900 kB multi-chunk view on a 350 kbit/s shared link in under 25 s without resending', async () => {
  vi.useFakeTimers();
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const grid = { kind: 'regular-latlon' as const, width: 160, height: 16, lon0: 0, lat0: 0, dx: 0.01, dy: 0.01, earthRadiusM: 6371000, wrapLongitude: false };
  pinned.manifest.descriptors.bounds = [0, 0, 1.6, 0.16];
  for (const surface of pinned.manifest.surfaces) surface.grid = grid;
  const meta = layoutDescriptor(pinned, JSON.parse(descriptor(frame)));
  const fineChunk = fineTile(100, 550);
  const requests = new Map<string, number>();
  // Shared 350 kbit/s link delivering 900,000 wire bytes across the 10 wind tiles (90 kB each).
  const WIRE_BYTES_PER_WIND_TILE = 90_000;
  const BYTES_PER_TICK = (350_000 / 8) * 0.25; // 250 ms ticks
  interface Transfer {
    wireLeft: number;
    payload: Uint8Array;
    sent: number;
    controller: ReadableStreamDefaultController<Uint8Array>;
  }
  const active = new Set<Transfer>();
  let totalWireBytes = 0;
  const ticker = setInterval(() => {
    if (!active.size) return;
    const share = BYTES_PER_TICK / active.size;
    for (const transfer of [...active]) {
      const step = Math.min(transfer.wireLeft, share);
      transfer.wireLeft -= step;
      totalWireBytes += step;
      const targetSent = transfer.wireLeft <= 0
        ? transfer.payload.length
        : Math.min(transfer.payload.length - 1, Math.floor((1 - transfer.wireLeft / WIRE_BYTES_PER_WIND_TILE) * transfer.payload.length));
      if (targetSent > transfer.sent) {
        transfer.controller.enqueue(transfer.payload.subarray(transfer.sent, targetSent));
        transfer.sent = targetSent;
      }
      if (transfer.wireLeft <= 0) {
        active.delete(transfer);
        transfer.controller.close();
      }
    }
  }, 250);
  try {
    const throttledFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      requests.set(url, (requests.get(url) ?? 0) + 1);
      if (url.endsWith(`/data/${frame}`)) return jsonResponse(meta);
      if (!url.includes('/wind/')) return reply(fineChunk);
      let transfer!: Transfer;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          transfer = { wireLeft: WIRE_BYTES_PER_WIND_TILE, payload: wind, sent: 0, controller };
          active.add(transfer);
          init?.signal?.addEventListener('abort', () => {
            active.delete(transfer);
            controller.error(init.signal!.reason);
          }, { once: true });
        },
        cancel() {
          active.delete(transfer);
        }
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    };
    const scheduler = createForecastRequestScheduler({ fetchImpl: createStallTimeout()(throttledFetch) });
    const source = src({ fetchImpl: scheduler.fetch, request: spec => scheduler.request(spec), coalesceSpans: false });
    const startedAt = Date.now();
    let finishedAt = -1;
    const load = source.load({ build: pinned, frame, bounds: [0, 0, 1.6, 0.16] });
    void load.then(() => { finishedAt = Date.now(); }, () => { finishedAt = Date.now(); });
    for (let ms = 0; ms < 30_000 && finishedAt < 0; ms += 250) {
      await vi.advanceTimersByTimeAsync(250);
    }
    expect(await load).toBe('ready');
    const elapsedMs = finishedAt - startedAt;
    expect(elapsedMs).toBeLessThan(25_000);
    expect([...requests.values()].every(count => count === 1)).toBe(true);
    expect(Math.round(totalWireBytes)).toBe(10 * WIRE_BYTES_PER_WIND_TILE);
    scheduler.dispose();
  } finally {
    clearInterval(ticker);
  }
});

it('propagates caller abort to an in-flight request', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, caller = new AbortController();
  const fetcher = vi.fn<typeof fetch>((url, init) => String(url).endsWith(`/data/${frame}`)
    ? new Promise((_resolve, reject) => { init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true }); })
    : Promise.resolve(reply(String(url).includes('/wind/') ? wind : fine)));
  const source = src({ fetchImpl: fetcher });
  const load = source.load({ build: pinned, frame, bounds, signal: caller.signal });
  const rejected = expect(load).rejects.toMatchObject({ name: 'AbortError' });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  caller.abort();
  await rejected;
  expect(fetcher.mock.calls[0][1]!.signal!.aborted).toBe(true);
});

it('does not rescan the cache when an aborted detail fetch cannot fall back', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, caller = new AbortController();
  const fetcher = vi.fn<typeof fetch>((url, init) => String(url).endsWith(`/data/${frame}`)
    ? Promise.resolve(jsonResponse(descriptor(frame)))
    : new Promise((_resolve, reject) => { init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true }); }));
  const cache = new WindDataCache(WIND_NUMERIC_BYTES, WIND_WINDOW_ENTRIES), source = src({ fetchImpl: fetcher, cache });
  const scans = vi.spyOn(cache, 'horizonScan');
  const rejected = expect(source.load({ build: pinned, frame, bounds, signal: caller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  await waitFor(() => expect(fetcher.mock.calls.length).toBeGreaterThan(1));
  caller.abort();
  await rejected;
  expect(scans).toHaveBeenCalledOnce();
});

it('aborts a queued caller without starting the next fetch early', async () => {
  let finish!: () => void, calls = 0;
  const fetcher = vi.fn<typeof fetch>((_url, init) => ++calls === 1
    ? new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => { finish = () => reject(init!.signal!.reason); }, { once: true }))
    : Promise.resolve(new Response(null, { status: 404 })));
  const pinned = build(), frame = pinned.manifest.frames[0].id, caller = new AbortController();
  const source = src({ fetchImpl: fetcher });
  const first = source.load({ build: pinned, frame, bounds });
  const firstRejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  const queued = source.load({ build: pinned, frame, bounds, signal: caller.signal });
  const queuedRejected = expect(queued).rejects.toMatchObject({ name: 'AbortError' });
  caller.abort();
  await queuedRejected;
  const next = source.load({ build: pinned, frame, bounds });
  await Promise.resolve();
  expect(fetcher).toHaveBeenCalledOnce();
  finish();
  await firstRejected;
  expect(await next).toBe('unavailable');
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('reuses decoded tiles across repeated samples without retaining coordinate caches', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const fetcher = frameFetch(frame);
  const source = src({ fetchImpl: fetcher });
  expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
  const internals = source as unknown as { current: { wind: Map<number, unknown>; fine: Map<number, unknown> } };
  const windTiles = [...internals.current.wind], fineTiles = [...internals.current.fine];
  const expected = source.sample(0.5, 0.5, 450);
  for (let i = 0; i < 3; i++) expect(source.sample(0.5, 0.5, 450)).toEqual(expected);
  expect([...internals.current.wind]).toEqual(windTiles);
  expect([...internals.current.fine]).toEqual(fineTiles);
  for (const [key, tile] of windTiles) expect(internals.current.wind.get(key)).toBe(tile);
  for (const [key, tile] of fineTiles) expect(internals.current.fine.get(key)).toBe(tile);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it('matches the reference sampler for mixed fine statuses and contributor counts', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, bytes = Uint8Array.from(fineCells), fineView = new DataView(bytes.buffer);
  const packed = decodePackedWindChunk(wind), grid = pinned.manifest.surfaces[0].grid;
  const fetcher = vi.fn<typeof fetch>(async url => String(url).endsWith(`/data/${frame}`)
    ? jsonResponse(descriptor(frame))
    : reply(String(url).includes('/wind/') ? wind : planes(bytes)));
  const source = src({ fetchImpl: fetcher });
  const patterns = [[0, 0, 0, 0], [0, 1, 1, 0], [1, 1, 1, 1], [0, 2, 0, 3], [2, 0, 3, 0], [1, 2, 0, 0], [4, 5, 0, 0]];
  for (const pattern of patterns) {
    pinned.manifest.buildId = `fixture-${pattern.join('-')}`;
    pinned.manifest.tool.useStoredMslNoLift = true;
    for (let i = 0; i < 4; i++) {
      const pos = (Math.floor(i / 2) * 64 + i % 2) * WIND_FINE_CELL_BYTES;
      setFine(fineView, pos, 100 + i * 20, 400 + i * 100, 16 | (pattern[i] & 3 ? 2 : 0), pattern[i]);
    }
    expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
    for (const [lat, lon] of [[0, 0], [0, 0.5], [0.5, 0.5], [0.2, 0.7]]) for (const height of [450, 'lift'] as const) {
      const plan = planSample(grid, lat, lon)!;
      const cells = plan.contributors.map(item => {
        const pos = (item.row * 64 + item.column) * WIND_FINE_CELL_BYTES, packed = fineView.getUint8(pos + FINE_CELL.packed);
        return height === 'lift' ? { value: decodeLift(fineView.getUint16(pos + FINE_CELL.liftMsl, true)), flags: fineView.getUint8(pos + FINE_CELL.mslFlags) }
          : { value: fineView.getInt16(pos + FINE_CELL.terrain, true), flags: packed & 3 };
      });
      const sampled = sampleCells(plan, cells, height === 'lift' ? 'usable-lift-msl' : TERRAIN_SAMPLE_SPEC);
      const selected = height === 'lift' || sampled.value === null ? sampled : { ...sampled, value: sampled.value + height };
      let expected;
      // Top of lift reads surface wind where there is no lift.
      const surface = height === 'lift' && selected.status === STATUS_NO_LIFT;
      if (!surface && (selected.status !== STATUS_VALID || selected.value === null)) expected = { status: selected.status === STATUS_NO_LIFT ? 'no-lift' : selected.status === STATUS_OUTSIDE ? 'outside' : 'unavailable', u: null, v: null };
      else {
        const result = samplePackedWindColumns(plan, plan.contributors.map(() => packed), plan.contributors.map(item => item.row * 16 + item.column), surface ? 'surface' : selected.value!);
        expected = result.status === STATUS_VALID ? { status: 'valid', u: result.u, v: result.v, ...surface ? { surface: true } : {} } : { status: result.status === STATUS_OUTSIDE ? 'outside' : 'unavailable', u: null, v: null };
      }
      expect(source.sample(lat, lon, height)).toEqual(expected);
    }
  }
});

it('renders a bounded whole-world overview and retains wrapped seam samples', async () => {
  const pinned = globalBuild(true), frame = pinned.manifest.frames[0].id;
  reshape(pinned, [-180, -90, 180, 90], { height: 721, lat0: -90, dy: 0.25 });
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = overviewLevels(pinned.manifest.surfaces[0].grid, [2, 4, 8, 16]);
  const bytes = scratchTile(mode => [mode + 1, (mode + 1) * 2]);
  const fetcher = vi.fn<typeof fetch>(async url => String(url).endsWith(`/data/${frame}`)
    ? jsonResponse(layoutDescriptor(pinned, metadata)) : overviewReply(String(url), pinned.manifest.surfaces[0].grid, () => bytes));
  const source = src({ fetchImpl: fetcher });
  expect(await source.load({ build: pinned, frame, bounds: [-180, -85, 180, 85] })).toBe('ready');
  const requests = fetcher.mock.calls.slice(1).map(([url]) => String(url));
  expect(requests.every(url => url.includes('/overview-'))).toBe(true);
  expect(requests.length * WIND_OVERVIEW_CHUNK_BYTES).toBeLessThan(4 * 1024 * 1024);
  // One height per chunk: other heights are unavailable until they are fetched.
  expect(source.sample(0, -179.95, 20)).toEqual({ status: 'unavailable', u: null, v: null });
  expect(source.hasHeight(20)).toBe(false);
  await source.loadHeight(20); await source.loadHeight('lift');
  expect(source.hasHeight(20)).toBe(true);
  expect(fetcher.mock.calls.length - 1).toBe(requests.length * 3);
  expect(source.sample(0, 179.95, 'surface')).toEqual({ status: 'valid', u: 1, v: 2 });
  expect(source.sample(0, -179.95, 20)).toEqual({ status: 'valid', u: 2, v: 4 });
  expect(source.sample(0, 0, 'lift')).toEqual({ status: 'valid', u: 12, v: 24 });
});

it('fetches one overview height at a time, by chunk id, and returns trimmed heights to the cache', async () => {
  const pinned = globalBuild(true), frame = pinned.manifest.frames[0].id, metadata = JSON.parse(descriptor(frame)), cache = new WindDataCache();
  const grid = pinned.manifest.surfaces[0].grid, layout = windOverviewLayout(grid, 2);
  metadata.overview = [level(2, layout)];
  const bytes = scratchTile(mode => [mode + 0.254, -mode]);
  const fetcher = vi.fn<typeof fetch>(async url => String(url).endsWith(`/data/${frame}`)
    ? jsonResponse(layoutDescriptor(pinned, metadata)) : overviewReply(String(url), grid, () => bytes));
  const ids = () => fetcher.mock.calls.map(([url]) => String(url)).filter(url => url.includes('/overview-2/')).map(url => Number(url.split('/').at(-1)));
  const source = src({ fetchImpl: fetcher, cache });
  try {
    // 500 m is mode 4: its chunks follow the four earlier modes' tiles.
    expect(await source.load({ build: pinned, frame, bounds: [-180, -1, 180, 2], height: 500 })).toBe('ready');
    const tiles = ids().length;
    expect(tiles).toBeGreaterThan(0);
    expect(ids().every(id => Math.floor(id / layout.tiles) === 4)).toBe(true);
    // Stored at 0.01 m/s.
    expect(source.sample(0.5, 0, 500)).toEqual({ status: 'valid', u: 4.25, v: -4 });
    expect(source.sample(0.5, 0, 'surface')).toEqual({ status: 'unavailable', u: null, v: null });
    expect(source.prepare('surface', 8)).toBeNull();
    // A sampler made before the height arrives must not keep its unavailable cells.
    expect(source.field('surface').sample(0.5, 0).status).toBe(STATUS_UNAVAILABLE);
    const prepared = await source.prepareAsync('surface', { size: 8 });
    expect(prepared?.data.some(byte => byte !== 0)).toBe(true);
    expect(ids().slice(tiles).every(id => id < layout.tiles)).toBe(true);
    expect(ids()).toHaveLength(tiles * 2);
    expect(source.field('surface').sample(0.5, 0)).toMatchObject({ status: STATUS_VALID, u: 0.25 });
    // Two callers share one fetch.
    await Promise.all([source.loadHeight('lift'), source.loadHeight('lift')]);
    expect(ids()).toHaveLength(tiles * 3);
    // Retaining a companion overview height (750 m for launches) keeps it alongside surface while dropping others.
    await source.loadHeight(750, undefined, false);
    source.trimHeights('surface', 750);
    expect([source.hasHeight('surface'), source.hasHeight(750), source.hasHeight(500), source.hasHeight('lift')]).toEqual([true, true, false, false]);
    expect(cache.evictUnreferenced()).toBe(tiles * 2 * layout.chunkBytes);
    const held = cache.allocatedBytes;
    source.trimHeights('surface');
    expect(source.hasHeight(750)).toBe(false);
    expect(source.hasHeight('surface')).toBe(true);
    expect(cache.evictUnreferenced()).toBe(tiles * layout.chunkBytes);
    expect(cache.allocatedBytes).toBe(held - tiles * layout.chunkBytes);
    // The horizon estimate follows the height in use, not the one fetched last.
    expect(source.memoryUsage().horizonNumericRemaining).toBe(0);
    // A height the overview does not carry never fetches.
    await source.loadHeight(123);
    expect(source.sample(0.5, 0, 123).status).toBe('unavailable');
    expect(ids()).toHaveLength(tiles * 4);
    // A budget with room for one height gives the old one back to fetch the new one (top of lift holds surface too).
    const one = cache.allocatedBytes;
    source.dispose(); cache.clear();
    const tight = new WindDataCache(one + 2 * tiles * layout.chunkBytes - 1), small = src({ fetchImpl: fetcher, cache: tight });
    try {
      expect(await small.load({ build: pinned, frame, bounds: [-180, -1, 180, 2], height: 500 })).toBe('ready');
      expect(await small.prepareAsync(500, { size: 8 })).not.toBeNull();
      expect(await small.prepareAsync('lift', { size: 8 })).not.toBeNull();
      expect(small.hasHeight('lift')).toBe(true);
      expect(small.hasHeight(500)).toBe(false);
      expect(small.hasPrepared(500, 8)).toBe(false);
      expect(small.hasHeight('surface')).toBe(true);
      expect(small.sample(0.5, 0, 'lift')).toEqual({ status: 'valid', u: 11.25, v: -11 });
    } finally { small.dispose(); tight.clear(); }
    // An older height's fetch that runs out of room must not evict the height asked for after it.
    const stalled: (() => void)[] = [];
    const slow = vi.fn<typeof fetch>(async (url, init) => {
      const id = Number(String(url).split('/').at(-1));
      if (String(url).includes('/overview-2/') && Math.floor(id / layout.tiles) === 6) await new Promise<void>(resolve => { stalled.push(resolve); });
      return fetcher(url, init);
    });
    const roomy = new WindDataCache(one + 3 * tiles * layout.chunkBytes - 1), racing = src({ fetchImpl: slow, cache: roomy });
    try {
      expect(await racing.load({ build: pinned, frame, bounds: [-180, -1, 180, 2], height: 500 })).toBe('ready');
      const stale = racing.loadHeight(1000);
      await waitFor(() => expect(stalled.length).toBeGreaterThan(0));
      expect(await racing.prepareAsync('lift', { size: 8 })).not.toBeNull();
      const release = setInterval(() => { for (const resume of stalled.splice(0)) resume(); }, 1);
      await stale.catch(error => { expect(error).toBeInstanceOf(WindCapacityError); }).finally(() => clearInterval(release));
      expect(racing.hasHeight('lift')).toBe(true);
      expect(racing.hasPrepared('lift', 8)).toBe(true);
    } finally { racing.dispose(); roomy.clear(); }
  } finally { source.dispose(); cache.clear(); }
});

it.each(['complete', 'abort'])('starts heights, top of lift and ground before the selected surface arrives (%s)', async outcome => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, metadata = JSON.parse(descriptor(frame));
  pinned.manifest.mapData = { sha256: 'c'.repeat(64), bytes: 1024 };
  metadata.overview = overviewLevels(pinned.manifest.surfaces[0].grid, [2]);
  metadata.fields = [{
    layer: OVERVIEW_TERRAIN_FIELD, scale: 1, offset: OVERVIEW_TERRAIN_ENCODING.offset,
    levels: [{ stride: 1 }], shards: [{ ...shard, count: 1, bytes: FIELD_CHUNK_BYTES }]
  }];
  const gate = deferred<Response>(), controller = new AbortController(), tile = scratchTile(mode => [mode, -mode]);
  const paths: string[] = [];
  const fetchImpl = fakeFetch(url => {
    if (url.endsWith('/data/' + frame)) return jsonResponse(metadata);
    paths.push(url.split('/data/' + frame + '/')[1]!);
    if (url.endsWith('/overview-2/0')) return gate.promise;
    if (!url.includes(OVERVIEW_TERRAIN_FIELD)) return overviewReply(url, pinned.manifest.surfaces[0].grid, () => tile);
    const data = new Uint8Array(FIELD_CHUNK_BYTES), view = new DataView(data.buffer);
    for (let i = 0; i < data.length; i += FIELD_CELL_BYTES) view.setUint16(i, OVERVIEW_TERRAIN_ENCODING.offset + 123, true);
    return reply(toBytePlanes(data, FIELD_CELL_BYTES));
  });
  const budget = createPreparationBudget(WIND_NUMERIC_BYTES), cache = budgetCache(budget);
  const source = src({ fetchImpl, budget, cache });
  const loading = source.load({ build: pinned, frame, bounds, overview: true, signal: controller.signal, stack: { heights: [20, 20], withGround: true, withLift: true } });
  await waitFor(() => expect(budget.snapshot()['field-mosaic']).toBeGreaterThan(0));
  expect(paths.sort()).toEqual([`field-${OVERVIEW_TERRAIN_FIELD}/0`, 'overview-2/0', 'overview-2/1', `overview-2/${WIND_LIFT_MODE}`]);
  expect(source.groundAt(0, 0)).toBeNull();
  if (outcome === 'abort') controller.abort();
  gate.resolve(reply(modeChunk(tile, 0)));
  if (outcome === 'abort') await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
  else {
    expect(await loading).toBe('ready');
    expect(source.groundAt(0, 0)).toBe(123);
    expect(source.sample(0, 0, 'surface')).toMatchObject({ status: 'valid', u: 0 });
    expect(source.sample(0, 0, 20)).toMatchObject({ status: 'valid', u: 1 });
    expect(source.sample(0, 0, 'lift')).toMatchObject({ status: 'valid', u: WIND_LIFT_MODE });
  }
  source.dispose(); cache.clear();
  expect(budget.used).toBe(0);
});

it('leaves an absent stack height unloaded when a saved area has only the other heights', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, metadata = JSON.parse(descriptor(frame));
  const grid = pinned.manifest.surfaces[0].grid;
  metadata.overview = overviewLevels(grid, [2]);
  const fetchImpl = fakeFetch(url => {
    if (url.endsWith('/data/' + frame)) return jsonResponse(metadata);
    if (url.endsWith('/overview-2/2')) return new Response(null, { status: 404 });
    return overviewReply(url, grid, () => scratchTile(mode => [mode, -mode]));
  });
  const source = src({ fetchImpl });
  await source.load({ build: { ...pinned, fromDevice: true }, frame, bounds, overview: true, stack: { heights: [20, 100] } });
  expect(source.hasHeight(20)).toBe(true);
  expect(source.hasHeight(100)).toBe(false);
  expect(source.sample(0, 0, 100)).toEqual({ status: 'unavailable', u: null, v: null });
  source.dispose();
});

/** One surface tile with modes 1, 2 and 4 ready for a two-span request. */
async function heightStack(pack: (bytes: Uint8Array) => Response = reply, fromDevice = false) {
  const pinned = build(), frame = pinned.manifest.frames[0].id, metadata = JSON.parse(descriptor(frame));
  const grid = pinned.manifest.surfaces[0].grid, tile = scratchTile(mode => [mode, -mode]);
  metadata.overview = overviewLevels(grid, [2]);
  const fetcher = fakeFetch(url => {
    if (url.endsWith(`/data/${frame}`)) return jsonResponse(metadata);
    if (!url.includes('/pack?')) return overviewReply(url, grid, () => tile);
    const response = new Uint8Array(3 * WIND_OVERVIEW_CHUNK_BYTES);
    [1, 2, 4].forEach((mode, i) => response.set(modeChunk(tile, mode), i * WIND_OVERVIEW_CHUNK_BYTES));
    return pack(response);
  });
  const cache = new WindDataCache(), source = src({ fetchImpl: fetcher, coalesceSpans: true, cache });
  await source.load({ build: { ...pinned, fromDevice }, frame, bounds, overview: true });
  fetcher.mockClear();
  return { fetcher, cache, source };
}

it.each([200, 400, 404])('packs only uncached height spans and reuses each chunk after a %i response', async status => {
  const { fetcher, cache, source } = await heightStack(bytes => status === 200 ? reply(bytes) : new Response(null, { status }));
  await source.loadHeight(250);
  expect(source.field(500).sample(0.5, 0).status).toBe(STATUS_UNAVAILABLE);
  fetcher.mockClear();
  await source.loadHeights([500, 20, 250, 100, 100], new AbortController().signal);
  expect(fetcher.mock.calls[0]![0]).toContain('/pack?spans=overview-2:1-2,overview-2:4');
  expect(fetcher).toHaveBeenCalledTimes(status === 200 ? 1 : 3);
  expect(source.field(500).sample(0.5, 0)).toMatchObject({ status: STATUS_VALID, u: 4 });
  expect(source.sample(0.5, 0, 20)).toEqual({ status: 'valid', u: 1, v: -1 });
  source.trimHeights('surface');
  await source.loadHeight(100);
  expect(source.sample(0.5, 0, 100)).toEqual({ status: 'valid', u: 2, v: -2 });
  expect(fetcher).toHaveBeenCalledTimes(status === 200 ? 1 : 3);
  expect(cache.spansUnsupported).toBe(false);
});

it.each(['before', 'during'])('cancelling %s a shared height wait leaves the other caller ready', async when => {
  const { source, fetcher } = await heightStack(), cancel = new AbortController();
  const kept = source.loadHeight(250);
  if (when === 'before') cancel.abort();
  const left = source.loadHeight(250, cancel.signal);
  if (when === 'during') cancel.abort();
  await expect(left).rejects.toBe(cancel.signal.reason);
  await kept;
  expect(fetcher).toHaveBeenCalledOnce();
  expect(source.hasHeight(250)).toBe(true);
  source.dispose();
});

it('cancelling a height stack keeps a concurrent single height loaded and accounted for', async () => {
  const { source, cache } = await heightStack();
  const controller = new AbortController();
  const stack = source.loadHeights([20, 100, 500], controller.signal);
  const single = source.loadHeight(20);
  const both = Promise.allSettled([stack, single]);
  controller.abort();
  expect(await both).toMatchObject([{ status: 'rejected' }, { status: 'fulfilled' }]);
  source.trimHeights(20);
  cache.evictUnreferenced();
  expect(source.sample(0.5, 0, 20)).toEqual({ status: 'valid', u: 1, v: -1 });
  expect(cache.allocatedBytes).toBe(WIND_FRAME_LIMIT + WIND_OVERVIEW_CHUNK_BYTES);
});

it('retires the whole stack after a truncated reply and retries cleanly', async () => {
  let short = true;
  const { source, cache } = await heightStack(bytes => reply(short ? bytes.subarray(0, -1) : bytes));
  const { signal } = new AbortController(), heights = [20, 100, 500];
  const original = cache.allocatedBytes;
  await expect(source.loadHeights(heights, signal)).rejects.toThrow('Numeric chunk length mismatch');
  expect(cache.allocatedBytes).toBe(original);
  expect(source.hasHeight(20)).toBe(false);
  short = false;
  await source.loadHeights(heights, signal);
  expect(source.sample(0.5, 0, 500)).toEqual({ status: 'valid', u: 4, v: -4 });
  source.dispose();
  cache.evictUnreferenced();
  expect(cache.allocatedBytes).toBe(0);
});

it('reads device-held builds by tile span without probing the network for a pack', async () => {
  const { source, fetcher } = await heightStack(reply, true);
  await source.loadHeights([20, 100, 500], new AbortController().signal);
  expect(fetcher.mock.calls.map(([url]) => String(url).split('/').at(-1)).sort()).toEqual(['1-2', '4']);
  expect(source.sample(0.5, 0, 100)).toEqual({ status: 'valid', u: 2, v: -2 });
});

it('warms another overview height into the cache without holding it or moving the height in use', async () => {
  const pinned = globalBuild(true), frame = pinned.manifest.frames[0].id, metadata = JSON.parse(descriptor(frame)), cache = new WindDataCache();
  const grid = pinned.manifest.surfaces[0].grid, layout = windOverviewLayout(grid, 2);
  metadata.overview = [level(2, layout)];
  const bytes = scratchTile(mode => [mode + 0.254, -mode]);
  const fetcher = vi.fn<typeof fetch>(async url => String(url).endsWith(`/data/${frame}`)
    ? jsonResponse(layoutDescriptor(pinned, metadata)) : overviewReply(String(url), grid, () => bytes));
  const ids = () => fetcher.mock.calls.map(([url]) => String(url)).filter(url => url.includes('/overview-2/')).map(url => Number(url.split('/').at(-1)));
  const source = src({ fetchImpl: fetcher, cache });
  expect(await source.load({ build: pinned, frame, bounds: [-180, -1, 180, 2], height: 500 })).toBe('ready');
  expect(await source.prepareAsync(500, { size: 8 })).not.toBeNull();
  const tiles = ids().length, held = cache.allocatedBytes, horizon = source.memoryUsage().horizonNumericRemaining;
  await source.warmHeight(750, new AbortController().signal);
  expect(ids().slice(tiles).every(id => Math.floor(id / layout.tiles) === 5)).toBe(true);
  expect(ids()).toHaveLength(tiles * 2);
  // Nothing warmed stays held, and the height in use and the horizon estimate are untouched.
  expect(source.hasHeight(750)).toBe(false);
  expect(source.hasPrepared(500, 8)).toBe(true);
  expect(source.memoryUsage().horizonNumericRemaining).toBe(horizon);
  expect(cache.allocatedBytes).toBe(held + tiles * layout.chunkBytes);
  // The switch finds every chunk in the cache: no request.
  expect(await source.prepareAsync(750, { size: 8 })).not.toBeNull();
  expect(ids()).toHaveLength(tiles * 2);
  expect(source.sample(0.5, 0, 750)).toEqual({ status: 'valid', u: 5.25, v: -5 });
  // Warming a loaded height, or after an abort, does nothing.
  const aborted = new AbortController(); aborted.abort();
  await source.warmHeight(750, new AbortController().signal); await source.warmHeight(1000, aborted.signal);
  expect(ids()).toHaveLength(tiles * 2);
});

it('preserves per-mode missing overview cells without inventing calm or bridging masks', async () => {
  const pinned = globalBuild(true), frame = pinned.manifest.frames[0].id, metadata = JSON.parse(descriptor(frame));
  const layout = windOverviewLayout(pinned.manifest.surfaces[0].grid, 2);
  metadata.overview = [level(2, layout)];
  const bytes = scratchTile(mode => mode === 0 ? [3, 4] : [0, 0, mode === WIND_LIFT_MODE ? STATUS_NO_LIFT : 2]);
  const fetcher = vi.fn<typeof fetch>(async url => String(url).endsWith(`/data/${frame}`)
    ? jsonResponse(layoutDescriptor(pinned, metadata)) : overviewReply(String(url), pinned.manifest.surfaces[0].grid, () => bytes));
  const source = src({ fetchImpl: fetcher });
  expect(await source.load({ build: pinned, frame, bounds: [-180, -1, 180, 2] })).toBe('ready');
  await source.loadHeight(20); await source.loadHeight('lift');
  expect(source.sample(0.5, 0, 'surface')).toEqual({ status: 'valid', u: 3, v: 4 });
  expect(source.sample(0.5, 0, 20)).toEqual({ status: 'unavailable', u: null, v: null });
  // No lift reads surface wind.
  expect(source.sample(0.5, 0, 'lift')).toEqual({ status: 'valid', u: 3, v: 4, surface: true });
  expect(source.sample(3, 0, 'surface')).toEqual({ status: 'outside', u: null, v: null });
});

it('reads surface wind at top of lift where the overview has no lift, and holds surface with it', async () => {
  const pinned = globalBuild(true), frame = pinned.manifest.frames[0].id, metadata = JSON.parse(descriptor(frame)), cache = new WindDataCache();
  const grid = pinned.manifest.surfaces[0].grid, layout = windOverviewLayout(grid, 2);
  metadata.overview = [level(2, layout)];
  const bytes = scratchTile(mode => mode === 0 ? [3, 4] : mode === WIND_LIFT_MODE ? [0, 0, STATUS_NO_LIFT] : [mode, -mode]);
  const fetcher = vi.fn<typeof fetch>(async url => String(url).endsWith(`/data/${frame}`)
    ? jsonResponse(layoutDescriptor(pinned, metadata)) : overviewReply(String(url), grid, () => bytes));
  const modes = () => new Set(fetcher.mock.calls.map(([url]) => String(url)).filter(url => url.includes('/overview-2/')).map(url => Math.floor(Number(url.split('/').at(-1)) / layout.tiles)));
  const source = src({ fetchImpl: fetcher, cache });
  try {
    // Loading at top of lift fetches surface in the same pass.
    expect(await source.load({ build: pinned, frame, bounds: [-180, -1, 180, 2], height: 'lift' })).toBe('ready');
    expect(modes()).toEqual(new Set([WIND_LIFT_MODE, 0]));
    expect(source.hasHeight('lift')).toBe(true);
    expect(source.sample(0.5, 0, 'lift')).toEqual({ status: 'valid', u: 3, v: 4, surface: true });
    expect(source.field('lift').sample(0.5, 0)).toMatchObject({ status: STATUS_VALID, u: 3, v: 4 });
    // The row filler draws the same surface wind.
    const prepared = source.prepare('lift', 8)!;
    expect(prepared.data.some(byte => byte === 255)).toBe(true);
    expect([...prepared.data]).toEqual([...source.prepare('surface', 8)!.data]);
    // Trimming to top of lift keeps surface.
    await source.loadHeight(500, undefined, false);
    source.trimHeights('lift');
    expect([source.hasHeight('lift'), source.hasHeight('surface'), source.hasHeight(500)]).toEqual([true, true, false]);
    // From another height, top of lift fetches what it lacks; a sampler made before then reads surface after.
    source.trimHeights(500);
    await source.loadHeight(500); source.trimHeights(500);
    expect(source.hasHeight('surface')).toBe(false);
    expect(source.field('lift').sample(0.5, 0).status).toBe(STATUS_UNAVAILABLE);
    await source.loadHeight('lift');
    expect(source.hasHeight('lift')).toBe(true);
    expect(source.field('lift').sample(0.5, 0)).toMatchObject({ status: STATUS_VALID, u: 3, v: 4 });
    // Fixed heights keep their own status.
    expect(source.sample(0.5, 0, 500)).toEqual({ status: 'valid', u: 4, v: -4 });
  } finally { source.dispose(); cache.clear(); }
});

it('registers averaged overview centers and partial edge cells to the source grid', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  reshape(pinned, [-129, -1, 129, 1], { width: 259, height: 1, lon0: -129 });
  const metadata = JSON.parse(descriptor(frame)), layout = windOverviewLayout(pinned.manifest.surfaces[0].grid, 2);
  metadata.levels = 77;
  metadata.wind[0].count = 17; metadata.wind[0].bytes = 17 * (12 + 256 * (9 + 13 * 77));
  metadata.fine[0].count = 5; metadata.fine[0].bytes = 5 * fine.length; metadata.lift = liftLevels(pinned.manifest.surfaces[1]!.grid);
  metadata.overview = [level(2, layout)];
  const fetcher = vi.fn<typeof fetch>(async url => {
    if (String(url).endsWith(`/data/${frame}`)) return jsonResponse(metadata);
    return overviewReply(String(url), pinned.manifest.surfaces[0].grid, tile => {
      const bytes = new Uint8Array(SCRATCH_TILE), view = new DataView(bytes.buffer);
      for (let i = 0; i < 32 * 32; i++) for (let mode = 0; mode < WIND_OVERVIEW_MODES; mode++) {
        const x = (tile * 32 + i % 32) * 2, offset = i * SCRATCH_CELL + mode * 9;
        if (x >= 259 || i >= 32) view.setUint8(offset + 8, STATUS_OUTSIDE);
        else view.setFloat32(offset, (x + Math.min(x + 1, 258)) / 2, true);
      }
      return bytes;
    });
  });
  const source = src({ fetchImpl: fetcher });
  expect(await source.load({ build: pinned, frame, bounds: [-129, -1, 129, 1] })).toBe('ready');
  for (const x of [1, 29, 64.5, 255, 256, 257, 258]) expect(source.sample(0, x - 129, 'surface').u).toBeCloseTo(x);
  expect(source.sample(0, -129, 'surface').u).toBe(0.5);
  expect(fetcher.mock.calls.slice(1).every(([url]) => String(url).includes('/overview-2/'))).toBe(true);
});

it('reserves descriptor memory while replacing a viewport near the numeric byte limit', async () => {
  const pinned = build(), cache = new WindDataCache(), bounds = [-0.01, -0.01, 0.16, 4.48] as const;
  const grid = { kind: 'regular-latlon' as const, width: 16, height: 448, lon0: 0, lat0: 0, dx: 0.01, dy: 0.01, earthRadiusM: 6371000, wrapLongitude: false };
  pinned.manifest.descriptors.bounds = [...bounds];
  for (const surface of pinned.manifest.surfaces) surface.grid = grid;
  const columns = encodeWindColumns(Array.from({ length: 256 }, () => ({ surface: { u: 1, v: 2 },
    levels: Array.from({ length: 41 }, (_, i) => ({ height: 100 + i * 50, wind: { u: 1, v: 2 } })) })));
  const layout = windOverviewLayout(grid, 2), overview = new Uint8Array(SCRATCH_TILE), view = new DataView(overview.buffer);
  for (let offset = 0; offset < overview.length; offset += 9) { view.setFloat32(offset, 1, true); view.setFloat32(offset + 4, 2, true); }
  const fetcher = fakeFetch(async path => {
    if (path.includes('/wind/')) return reply(columns);
    if (path.includes('/fine/')) return reply(fine);
    if (path.includes('/overview-2/')) return overviewReply(path, grid, () => overview);
    const metadata = JSON.parse(descriptor(path.split('/').at(-1)!));
    metadata.levels = 41;
    metadata.wind[0].count = 28; metadata.wind[0].bytes = 28 * columns.length;
    metadata.fine[0].count = 7; metadata.fine[0].bytes = 7 * fine.length; metadata.lift = liftLevels(grid);
    metadata.overview = [level(2, layout)];
    return jsonResponse(metadata);
  });
  const current = src({ fetchImpl: fetcher, cache });
  const replacement = src({ fetchImpl: fetcher, cache });
  try {
    expect(await current.load({ build: pinned, frame: pinned.manifest.frames[0].id, bounds })).toBe('ready');
    expect(await replacement.load({ build: pinned, frame: pinned.manifest.frames[1].id, bounds })).toBe('ready');
    for (const source of [current, replacement]) expect(source.sample(1, 0.1, 'surface')).toEqual({ status: 'valid', u: 1, v: 2 });
    expect(fetcher.mock.calls.some(([url]) => /\/(wind|fine)\//.test(String(url)))).toBe(false);
  } finally { current.dispose(); replacement.dispose(); cache.clear(); }
});

it('coalesces contiguous tile spans, slices per-tile cache entries, and serves quantized field samples', async () => {
  const pinned = globalBuild(true), frame = pinned.manifest.frames[0].id, cache = new WindDataCache();
  reshape(pinned, [-180, -90, 180, 90], { height: 721, lat0: -90, dy: 0.25 });
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = overviewLevels(pinned.manifest.surfaces[0].grid, [2, 4, 8]);
  const tileBytes = scratchTile(() => [5, -3]);
  const fetcher = fakeFetch(async path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    return overviewReply(path, pinned.manifest.surfaces[0].grid, () => tileBytes);
  });
  const source = src({ fetchImpl: fetcher, cache, coalesceSpans: true });
  expect(await source.load({ build: pinned, frame, bounds: [-180, -85, 180, 85] })).toBe('ready');
  expect(source.isOverview).toBe(true);
  const chunkCalls = fetcher.mock.calls.slice(1).map(([url]) => String(url));
  expect(chunkCalls.length).toBeLessThan(6);
  expect(chunkCalls.some(url => /\/overview-8\/\d+-\d+$/.test(url))).toBe(true);
  const field = source.field('surface');
  expect(field.sample(75, 20)).toEqual({ status: 0, u: 5, v: -3 });
  expect(field.sample(75.0004, 20.0004)).toEqual({ status: 0, u: 5, v: -3 });
  fetcher.mockClear();
  const replacement = src({ fetchImpl: fetcher, cache, coalesceSpans: true });
  expect(await replacement.load({ build: pinned, frame, bounds: [-20, -20, 20, 20] })).toBe('ready');
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('/overview-2/'))).toBe(true);
  pinned.expiresAtMs = Date.now() - 1;
  expect(field.sample(75, 20).status).toBe(2);
  source.dispose(); replacement.dispose(); cache.clear();

  pinned.expiresAtMs = Date.now() + 600_000;
  pinned.manifest.expiresAt = new Date(pinned.expiresAtMs).toISOString();
  const legacyCache = new WindDataCache();
  const legacyFetcher = fakeFetch(async path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    if (/\/\d+-\d+$/.test(path)) return new Response('Invalid wind chunk', { status: 400 });
    return overviewReply(path, pinned.manifest.surfaces[0].grid, () => tileBytes);
  });
  const fallbackSource = src({ fetchImpl: legacyFetcher, cache: legacyCache, coalesceSpans: true });
  expect(await fallbackSource.load({ build: pinned, frame, bounds: [-180, -85, 180, 85] })).toBe('ready');
  expect(fallbackSource.sample(75, 20, 'surface')).toEqual({ status: 'valid', u: 5, v: -3 });
  // A second rejected span marks spans unsupported.
  const regional = src({ fetchImpl: legacyFetcher, cache: legacyCache, coalesceSpans: true });
  expect(await regional.load({ build: pinned, frame, bounds: [-20, -20, 20, 20] })).toBe('ready');
  expect(legacyCache.spansUnsupported).toBe(true);
  fallbackSource.dispose(); regional.dispose(); legacyCache.clear();
});

it('skips outside sparse wind/fine tiles during admission and falls back to overview on a missing detail chunk', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  pinned.manifest.descriptors.bounds = [0, 0, 128, 16];
  pinned.manifest.surfaces[0]!.grid = { kind: 'regular-latlon', width: 128, height: 16, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
  pinned.manifest.surfaces[1]!.grid = { kind: 'regular-latlon', width: 512, height: 64, lon0: 0, lat0: 0, dx: 0.25, dy: 0.25, earthRadiusM: 6371000, wrapLongitude: false };
  // Logical tiles: 8 wind tiles (0..7) and 8 fine tiles (0..7). Only logical tile 7 (easternmost island x=112..127) is covered!
  const maskBits = Uint8Array.of(0x80);
  const b64 = btoa(String.fromCharCode(...maskBits));
  const islandWind = encodeWindColumns(Array.from({ length: 256 }, () => column));
  const islandFine = fineTile(100, 550);
  const ovLayout = windOverviewLayout(pinned.manifest.surfaces[0]!.grid, 2);
  const ovBytes = scratchTile(() => [7, 9]);
  const sparseDesc = JSON.stringify({
    version: 6, frame, levels: 2, tileSize: 16, fineTileSize: 64, windMask: b64, fineMask: b64, lift: liftLevels(pinned.manifest.surfaces[1]!.grid, 1),
    wind: [{ sha256: 'a'.repeat(64), bytes: islandWind.length, indexSha256: 'b'.repeat(64), count: 1 }],
    fine: [{ sha256: 'c'.repeat(64), bytes: islandFine.length, indexSha256: 'd'.repeat(64), count: 1 }],
    overview: [level(2, ovLayout)]
  });
  let failDetail = false;
  const fetcher = fakeFetch(async path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(sparseDesc);
    if (failDetail && (path.includes('/wind/') || path.includes('/fine/'))) return new Response(null, { status: 404 });
    if (path.includes('/overview-2/')) return overviewReply(path, pinned.manifest.surfaces[0]!.grid, () => ovBytes);
    return reply(path.includes('/wind/') ? islandWind : islandFine);
  });
  const source = src({ fetchImpl: fetcher, coalesceSpans: true });
  // Pure-ocean viewport [0..20, 0..10] skips all outside tiles -> zero chunk HTTP requests!
  expect(await source.load({ build: pinned, frame, bounds: [0, 0, 20, 10] })).toBe('ready');
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(source.sample(5, 10, 'surface')).toEqual({ status: 'outside', u: null, v: null });

  // Mixed ocean + island viewport [80..126, 0..12] fetches only slot 0 for wind and slot 0 for fine!
  fetcher.mockClear();
  expect(await source.load({ build: pinned, frame, bounds: [80, 0, 126, 12] })).toBe('ready');
  expect(source.isOverview).toBe(false);
  expect(fetcher.mock.calls.map(([u]) => String(u).split('/data/')[1])).toEqual([`${frame}/fine/0`, `${frame}/wind/0`]);
  expect(source.sample(5, 90, 'surface')).toEqual({ status: 'outside', u: null, v: null });
  expect(source.sample(5, 120, 450)).toEqual({ status: 'valid', u: 3, v: 6 });

  // Missing detail chunk falls back cleanly to overview instead of rejecting the viewport.
  failDetail = true;
  const resilient = src({ fetchImpl: fetcher, coalesceSpans: true });
  expect(await resilient.load({ build: pinned, frame, bounds: [80, 0, 126, 12] })).toBe('ready');
  expect(resilient.isOverview).toBe(true);
  expect(resilient.sample(5, 120, 'surface')).toEqual({ status: 'valid', u: 7, v: 9 });
});

it('caches 409 builds with a bounded TTL, isolates single-span 404/400 fallbacks, admits overview-less viewports, and invalidates field slots on reload', async () => {
  vi.useFakeTimers();
  const nonNumeric = build(), frame = nonNumeric.manifest.frames[0].id, cache = new WindDataCache();
  const unavailFetch = vi.fn<typeof fetch>(async () => new Response(null, { status: 409 }));
  const probe = src({ fetchImpl: unavailFetch, cache });
  expect(await probe.load({ build: nonNumeric, frame, bounds })).toBe('unavailable');
  expect(cache.isBuildUnavailable(nonNumeric.manifest.buildId)).toBe(true);
  expect(await probe.load({ build: nonNumeric, frame: nonNumeric.manifest.frames[1].id, bounds })).toBe('unavailable');
  expect(unavailFetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(30_001);
  expect(cache.isBuildUnavailable(nonNumeric.manifest.buildId)).toBe(false);
  probe.dispose();
  vi.useRealTimers();

  // Single 404 or single 400 on a multi-tile span falls back to single-tile requests without permanently flipping spansUnsupported.
  const spanBuild = globalBuild(true), spanFrame = spanBuild.manifest.frames[0].id, spanCache = new WindDataCache();
  reshape(spanBuild, [-180, -90, 180, 90], { height: 721, lat0: -90, dy: 0.25 });
  const spanMeta = JSON.parse(descriptor(spanFrame));
  spanMeta.overview = overviewLevels(spanBuild.manifest.surfaces[0].grid, [2, 4, 8]);
  const spanTile = scratchTile(() => [3, 4]);
  let spanCalls = 0;
  const spanFetch = fakeFetch(async path => {
    if (path.endsWith(`/data/${spanFrame}`)) return jsonResponse(layoutDescriptor(spanBuild, spanMeta));
    if (/\/\d+-\d+$/.test(path)) {
      spanCalls++;
      if (spanCalls === 1) return new Response(null, { status: 404 });
      if (spanCalls === 2) return new Response(null, { status: 400 });
      return overviewReply(path, spanBuild.manifest.surfaces[0].grid, () => spanTile);
    }
    return overviewReply(path, spanBuild.manifest.surfaces[0].grid, () => spanTile);
  });
  for (const view of [[-180, -85, 180, 85], [-20, -20, 20, 20], [100, 20, 140, 60]] as const) {
    const spanSource = src({ fetchImpl: spanFetch, cache: spanCache, coalesceSpans: true });
    expect(await spanSource.load({ build: spanBuild, frame: spanFrame, bounds: view })).toBe('ready');
    spanSource.dispose();
  }
  expect(spanCalls).toBeGreaterThanOrEqual(3);
  expect(spanCache.spansUnsupported).toBe(false);
  spanCache.clear();

  // Overview-less regional build (e.g. pre-overview av-wrf at z=8.02: 55 wind + 6 fine = 7.34 MiB > 4 MiB) uses SINGLE_VIEW_MAX_BYTES.
  const regional = build();
  regional.manifest.buildId = 'av-wrf-no-overview';
  regional.manifest.descriptors.bounds = [0, 0, 160, 80];
  regional.manifest.surfaces[0]!.grid = { kind: 'regular-latlon', width: 176, height: 80, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
  regional.manifest.surfaces[1]!.grid = { kind: 'regular-latlon', width: 176, height: 80, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
  let windSpeed = 4;
  const makeRegionalWind = (u: number) => encodeWindColumns(Array.from({ length: 256 }, () => ({
    surface: { u, v: -2 },
    levels: Array.from({ length: 40 }, (_, i) => ({ height: 50 + i * 100, wind: { u, v: -2 } }))
  })));
  const regionalFine = fineTile(100, 1500);
  const firstWind = makeRegionalWind(windSpeed);
  const noOverviewDesc = (f: string) => JSON.stringify({
    version: 6, frame: f, levels: 40, tileSize: 16, fineTileSize: 64, lift: liftLevels(regional.manifest.surfaces.find(surface => surface.kind === 'fine')!.grid),
    wind: [{ sha256: 'a'.repeat(64), bytes: 55 * firstWind.length, indexSha256: 'b'.repeat(64), count: 55 }],
    fine: [{ sha256: 'c'.repeat(64), bytes: 6 * regionalFine.length, indexSha256: 'd'.repeat(64), count: 6 }]
  });
  const regionalFetch = fakeFetch(async path => {
    if (/\/data\/f\d+$/.test(path)) return jsonResponse(noOverviewDesc(path.split('/').at(-1)!));
    return reply(path.includes('/wind/') ? makeRegionalWind(windSpeed) : regionalFine);
  });
  const regionalSource = src({ fetchImpl: regionalFetch });
  expect(55 * firstWind.length + 6 * regionalFine.length).toBeGreaterThan(WIND_NUMERIC_BYTES / 2);
  expect(await regionalSource.load({ build: regional, frame, bounds: [0, 0, 160, 80] })).toBe('ready');
  const surfaceField = regionalSource.field('surface');
  expect(surfaceField.sample(10, 10)).toEqual({ status: STATUS_VALID, u: 4, v: -2 });

  // Reloading a new frame on the same WindDataSource invalidates cached quantized field slots.
  windSpeed = 9;
  expect(await regionalSource.load({ build: regional, frame: regional.manifest.frames[1].id, bounds: [0, 0, 160, 80] })).toBe('ready');
  expect(surfaceField.sample(10, 10)).toEqual({ status: STATUS_VALID, u: 9, v: -2 });
});


it.each([503, 429])('retries transient numeric responses (%s) and cools an exhausted immutable resource', async status => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, cache = new WindDataCache();
  let windAttempts = 0, fail = false;
  const fetcher = fakeFetch(async target => {
    if (target.endsWith(`/data/${frame}`)) return jsonResponse(descriptor(frame));
    if (target.includes('/wind/')) {
      windAttempts++;
      if (fail || windAttempts === 1) return new Response(null, { status });
    }
    return reply(target.includes('/wind/') ? wind : fine);
  });
  const source = src({ fetchImpl: fetcher, cache, retries: 2, retryMinTimeoutMs: 1 });
  expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
  expect(windAttempts).toBe(2);
  source.dispose();

  windAttempts = 0; fail = true;
  const failingCache = new WindDataCache();
  const failing = src({ fetchImpl: fetcher, cache: failingCache, retries: 2, retryMinTimeoutMs: 1 });
  await expect(failing.load({ build: pinned, frame, bounds })).rejects.toThrow(`Transient numeric response ${status}`);
  expect(fetcher.mock.calls.filter(call => String(call[0]).includes('/wind/'))).toHaveLength(5);
  failing.dispose();

  const before = fetcher.mock.calls.length;
  const cooling = src({ fetchImpl: fetcher, cache: failingCache, retries: 2, retryMinTimeoutMs: 1 });
  await expect(cooling.load({ build: pinned, frame, bounds })).rejects.toThrow('cooling down');
  expect(fetcher.mock.calls).toHaveLength(before);
  expect(failingCache.failedResources).toBeGreaterThan(0);
});

it('exposes capacity as a typed error and keeps ordinary validation as RangeError', () => {
  const cache = new WindDataCache(WIND_NUMERIC_BYTES, 2);
  let error: unknown;
  try { cache.take('https://example.test/chunk', WIND_NUMERIC_BYTES + 1, Date.now() + 1000); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(WindCapacityError);
  expect((error as WindCapacityError).code).toBe('capacity');
  expect(() => new WindDataCache(1024, 1)).toThrow(RangeError);
});


it('prepares a quantized rendered lattice once per height and extent', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const fetcher = frameFetch(frame);
  const source = src({ fetchImpl: fetcher });
  expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
  const sample = vi.spyOn(source, 'sample');
  const first = source.prepare('surface', 4)!;
  expect(first.size).toBe(4);
  expect(first.bounds).toEqual([...bounds]);
  expect(sample).toHaveBeenCalledTimes(16);
  expect(first.data.some(byte => byte !== 0)).toBe(true);
  expect(source.prepare('surface', 4)).toBe(first);
  expect(sample).toHaveBeenCalledTimes(16);
  const agl = source.prepare(450, 4)!;
  expect(agl).not.toBe(first);
  expect(sample).toHaveBeenCalledTimes(32);
});


it('prepares one coherent longitude interval across the dateline', () => {
  for (const bounds of [[179.85, 0, -179.85, 1], [179.85, 0, 180.15, 1]] as const) {
    const prepared = preparedBounds(bounds);
    expect(prepared[2] - prepared[0]).toBeCloseTo(0.3, 6);
    expect((prepared[0] + prepared[2]) / 2).toBeGreaterThanOrEqual(-180);
    expect((prepared[0] + prepared[2]) / 2).toBeLessThanOrEqual(180);
  }
  expect(preparedBounds([-1, -1, 2, 2])).toEqual([-1, -1, 2, 2]);
});

it('shares descriptor and chunk acquisitions across six concurrent sources', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, cache = new WindDataCache();
  let releaseDescriptor!: () => void, releaseChunks!: () => void;
  const descriptorGate = new Promise<void>(resolve => { releaseDescriptor = resolve; });
  const chunkGate = new Promise<void>(resolve => { releaseChunks = resolve; });
  const fetcher = fakeFetch(async path => {
    if (path.endsWith(`/data/${frame}`)) {
      await descriptorGate;
      return jsonResponse(descriptor(frame));
    }
    await chunkGate;
    return reply(path.includes('/wind/') ? wind : fine);
  });
  const sources = Array.from({ length: 6 }, () => src({ fetchImpl: fetcher, cache }));
  const loads = sources.map(source => source.load({ build: pinned, frame, bounds }));
  try {
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    releaseDescriptor();
    await waitFor(() => expect(fetcher.mock.calls.some(([url]) => String(url).includes('/wind/'))).toBe(true));
    releaseChunks();
    expect(await Promise.all(loads)).toEqual(Array(6).fill('ready'));
    expect(fetcher.mock.calls.map(([url]) => String(url)).sort()).toEqual([
      `https://api.test/v1/models/${pinned.manifest.model}/runs/${pinned.manifest.buildId}/data/${frame}`,
      `https://api.test/v1/models/${pinned.manifest.model}/runs/${pinned.manifest.buildId}/data/${frame}/fine/0`,
      `https://api.test/v1/models/${pinned.manifest.model}/runs/${pinned.manifest.buildId}/data/${frame}/wind/0`
    ].sort());
    expect(cache.allocatedBytes).toBe(WIND_FRAME_LIMIT + wind.length + fine.length);
    for (const source of sources) expect(source.sample(0.5, 0.5, 450)).toEqual({ status: 'valid', u: 3, v: 6 });
  } finally {
    releaseDescriptor(); releaseChunks();
    sources.forEach(source => source.dispose());
    await Promise.allSettled(loads);
    cache.clear();
  }
});

it('keeps a shared acquisition alive until its last consumer cancels', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, cache = new WindDataCache();
  const signals: AbortSignal[] = [];
  const fetcher = vi.fn<typeof fetch>((_url, init) => new Promise((_resolve, reject) => {
    const signal = init!.signal!;
    signals.push(signal);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const first = src({ fetchImpl: fetcher, cache });
  const second = src({ fetchImpl: fetcher, cache });
  const loads = [first.load({ build: pinned, frame, bounds }), second.load({ build: pinned, frame, bounds })];
  const settled = Promise.allSettled(loads);
  try {
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 0));
    first.dispose();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(signals.filter(signal => signal.aborted)).toHaveLength(0);
    expect(fetcher).toHaveBeenCalledOnce();
    second.dispose();
    await settled;
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(true);
    expect(cache.allocatedBytes).toBe(0);
  } finally {
    first.dispose(); second.dispose();
    await settled;
    cache.clear();
  }
});

it('rolls back complete view admission before starting chunks and retries after capacity is released', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const cache = new WindDataCache(WIND_FRAME_LIMIT + wind.length + fine.length, 8);
  const blocker = cache.take('blocker', fine.length, pinned.expiresAtMs);
  const fetcher = frameFetch(frame);
  const source = src({ fetchImpl: fetcher, cache });
  try {
    const first = await Promise.allSettled([source.load({ build: pinned, frame, bounds })]);
    const firstCalls = fetcher.mock.calls.length, firstBytes = cache.allocatedBytes;
    cache.release(blocker);
    expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
    expect(source.sample(0.5, 0.5, 450)).toEqual({ status: 'valid', u: 3, v: 6 });
    expect(first[0]).toMatchObject({ status: 'rejected', reason: expect.any(WindCapacityError) });
    expect(firstCalls).toBe(1);
    expect(firstBytes).toBe(fine.length + WIND_FRAME_LIMIT);
  } finally { source.dispose(); cache.clear(); }
});

it('reuses bounded field samplers per source and height without changing point samples', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const fetcher = frameFetch(frame);
  const source = src({ fetchImpl: fetcher });
  expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
  expect(source.hasField(450)).toBe(false);
  const surface = source.field('surface'), agl = source.field(450), lift = source.field('lift');
  expect(source.hasField(450)).toBe(true);
  expect(source.field('surface')).toBe(surface);
  expect(source.field(450)).toBe(agl);
  expect(source.field('lift')).toBe(lift);
  expect(agl).not.toBe(surface);
  expect(agl.sample(0.5, 0.5)).toEqual({ status: STATUS_VALID, u: 3, v: 6 });
  expect(source.sample(0.5, 0.5, 450)).toEqual({ status: 'valid', u: 3, v: 6 });
  for (let height = 0; height < 20; height++) source.field(height);
  expect(source.hasField(450)).toBe(false);
  const usage = (source as WindDataSource & { memoryUsage(): { fieldSamplerBytes: number } }).memoryUsage();
  expect(usage.fieldSamplerBytes).toBeGreaterThan(0);
  expect(usage.fieldSamplerBytes).toBeLessThanOrEqual(4 * 8192 * (8 + 8 + 1));
});

it('uses bounded scheduler handles for descriptor and exact chunk lengths', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const requests: Array<ForecastRequestSpec & { init?: RequestInit }> = [];
  const request = (spec: ForecastRequestSpec & { init?: RequestInit }): ForecastRequestHandle => {
    requests.push(spec);
    const response = spec.url.endsWith('/data-layout')
      ? jsonResponse(JSON.stringify(windFrameLayout(JSON.parse(descriptor(frame)))))
      : reply(spec.url.includes('/wind/') ? wind : fine);
    return handle(response);
  };
  forbidGlobalFetch();
  const source = src({ request, priority: 'background' } as ConstructorParameters<typeof WindDataSource>[1]);
  expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
  // A background load reads the build's shared layout instead of the frame descriptor.
  expect(requests).toHaveLength(3);
  const desc = requests.find(spec => spec.url.endsWith('/data-layout'))!;
  expect(desc).toMatchObject({ kind: 'json', priority: 'background', maxResponseBytes: WIND_FRAME_LIMIT });
  expect(desc.exactResponseBytes).toBeUndefined();
  for (const spec of requests) {
    expect(spec.init?.redirect).toBe('error');
    if (spec.kind === 'json') continue;
    const bytes = spec.url.includes('/wind/') ? wind.length : fine.length;
    expect(spec).toMatchObject({ kind: 'wind', priority: 'background', maxResponseBytes: bytes, exactResponseBytes: bytes });
  }
});

it('splits span requests at aligned 64-tile stripes', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  // 96 wind tiles in one row; the view needs tiles 50–80, across the stripe boundary at 64.
  reshape(pinned, [0, 0, 153.6, 1], { width: 1536, height: 1, lon0: 0, dx: 0.1 });
  const metadata = JSON.parse(descriptor(frame));
  const urls: string[] = [];
  const fetcher = fakeFetch(async path => {
    urls.push(path);
    return path.endsWith(`/data/${frame}`) ? jsonResponse(layoutDescriptor(pinned, metadata)) : spanReply(path);
  });
  const source = src({ fetchImpl: fetcher, coalesceSpans: true });
  expect(await source.load({ build: pinned, frame, bounds: [80.4, 0, 129.2, 1] })).toBe('ready');
  expect(urls.filter(url => url.includes('/wind/')).map(url => url.split('/').at(-1))).toEqual(['50-63', '64-80']);
});

it('keeps the full pan margin but skips the second ring of regular-grid surface wind cells', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  reshape(pinned, [0, 0, 47, 47], { width: 48, height: 48, lat0: 47, dy: -1 });
  const layout = layoutDescriptor(pinned, JSON.parse(descriptor(frame)));
  const load = async (edge: number, height: 'surface' | number = 'surface', fromDevice = false) => {
    const tiles: string[] = [];
    const source = src({ fetchImpl: fakeFetch(url => {
      if (url.endsWith('/data/' + frame)) return jsonResponse(layout);
      if (url.includes('/wind/')) tiles.push(url.split('/').at(-1)!);
      return spanReply(url);
    }) });
    const area = [17.5, 47 - edge, edge, 29.5] as const;
    expect(await source.load({ build: { ...pinned, fromDevice }, frame, bounds: area, core: [20, 20, 24, 24], height })).toBe('ready');
    expect(source.admitted).toEqual(area);
    for (const lat of [area[1], area[3]]) for (const lon of [area[0], area[2]]) {
      expect(source.sample(lat, lon, 'surface')).toMatchObject({ status: 'valid', u: 1, v: 2 });
    }
    return tiles;
  };
  // The high corner needs indices 30 and 31. At 31.5 the diagonal donor lives in tile 8.
  expect(await load(30.5)).toEqual(['4']);
  expect(await load(31.5)).toEqual(['4', '5', '7', '8']);
  expect(await load(47)).toEqual(['4', '5', '7', '8']);
  expect(await load(30.5, 100)).toHaveLength(9);
  expect(await load(30.5, 'surface', true)).toHaveLength(9);
});

it('keeps the bilinear wind donors at both edges of a smaller margin, including lift and ground', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const metadata = row128(pinned, frame);
  const load = async (inner: boolean) => {
    const requests: string[] = [];
    const request = (spec: ForecastRequestSpec): ForecastRequestHandle => {
      if (spec.url.includes('/wind/')) requests.push(spec.url.split('/wind/')[1]!);
      return handle(spec.kind === 'json' ? jsonResponse(metadata) : spanReply(spec.url));
    };
    const source = src({ request, coalesceSpans: true });
    expect(await source.load({ build: pinned, frame, bounds: [0, 0, 127, 1], stack: { heights: [], withLift: true, withGround: true }, ...(inner && { windBounds: [31.9, 0, 48.1, 1] as const }) })).toBe('ready');
    return { requests, sample: (lon: number) => [source.sample(0, lon, 'surface'), source.sample(0, lon, 'lift'), source.groundAt(0, lon)] };
  };
  const full = await load(false), narrow = await load(true);
  expect(narrow.requests).toEqual(['1-3']);
  expect(full.requests.join()).toContain('0-');
  for (const lon of [31.9, 32, 40, 47.75, 48.1]) expect(narrow.sample(lon)).toEqual(full.sample(lon));
  expect(narrow.sample(8)[2]).toBeNull();
});

it('binds scheduler span limits to the sum of validated tile lengths', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const metadata = row128(pinned, frame);
  const requests: ForecastRequestSpec[] = [];
  const request = (spec: ForecastRequestSpec): ForecastRequestHandle => {
    requests.push(spec);
    return handle(spec.kind === 'json' ? jsonResponse(metadata) : spanReply(spec.url));
  };
  forbidGlobalFetch();
  const source = src({ request, coalesceSpans: true } as ConstructorParameters<typeof WindDataSource>[1]);
  expect(await source.load({ build: pinned, frame, bounds: [0, 0, 127, 1] })).toBe('ready');
  const chunks = requests.filter(spec => spec.kind === 'wind');
  expect(chunks.some(spec => /\/\d+-\d+$/.test(spec.url))).toBe(true);
  for (const spec of chunks) {
    const [first, last = first] = spec.url.split('/').at(-1)!.split('-').map(Number);
    const bytes = (last! - first! + 1) * (spec.url.includes('/wind/') ? globalWind.length : globalFine.length);
    expect(spec.maxResponseBytes).toBe(bytes);
    expect(spec.exactResponseBytes).toBe(bytes);
  }
});

it('rejects an inconsistent descriptor layout before requesting any chunks', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const metadata = JSON.parse(descriptor(frame));
  metadata.wind[0].bytes++;
  const fetcher = vi.fn<typeof fetch>(async () => jsonResponse(metadata));
  const source = src({ fetchImpl: fetcher });
  await expect(source.load({ build: pinned, frame, bounds })).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledOnce();
});

it('promotes active and queued handles and future chunks without restarting a load', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const metadata = row128(pinned, frame);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const requests: Array<{ spec: ForecastRequestSpec; promote: ReturnType<typeof vi.fn> }> = [];
  const request = (spec: ForecastRequestSpec): ForecastRequestHandle => {
    const promote = vi.fn();
    requests.push({ spec, promote });
    const response = spec.kind === 'json'
      ? Promise.resolve(jsonResponse(JSON.stringify(spec.url.endsWith('/data-layout') ? windFrameLayout(metadata) : metadata)))
      : gate.then(() => reply(spec.url.includes('/wind/') ? globalWind : globalFine));
    return { response, settled: Promise.resolve(), promote, cancel() {} };
  };
  forbidGlobalFetch();
  const source = src({ request, priority: 'background', coalesceSpans: false } as ConstructorParameters<typeof WindDataSource>[1]);
  const load = source.load({ build: pinned, frame, bounds: [0, 0, 127, 1] });
  const settled = Promise.allSettled([load]);
  try {
    await waitFor(() => expect(requests.filter(item => item.spec.kind === 'wind')).toHaveLength(4));
    const inFlight = requests.filter(item => item.spec.kind === 'wind');
    (source as WindDataSource & { promote(): void }).promote();
    for (const item of inFlight) expect(item.promote).toHaveBeenCalledOnce();
    release();
    expect(await load).toBe('ready');
    expect(requests.filter(item => item.spec.kind === 'wind')).toHaveLength(10);
    expect(requests.slice(5).every(item => item.spec.priority === 'foreground')).toBe(true);
    expect(new Set(requests.map(item => item.spec.url)).size).toBe(requests.length);
  } finally { release(); source.dispose(); await settled; }
});

it('does not allocate or fetch overlapping pending tiles twice across spans', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, cache = new WindDataCache();
  const metadata = row128(pinned, frame);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const fetcher = fakeFetch(async path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(metadata);
    await gate;
    return spanReply(path);
  });
  const sources = Array.from({ length: 2 }, () => src({ fetchImpl: fetcher, cache, coalesceSpans: true }));
  const loads = [sources[0]!.load({ build: pinned, frame, bounds: [0, 0, 64, 1] }), sources[1]!.load({ build: pinned, frame, bounds: [48, 0, 127, 1] })];
  try {
    await waitFor(() => expect(fetcher.mock.calls.some(([url]) => /\/(wind|fine)\//.test(String(url)))).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 0));
    release();
    expect(await Promise.all(loads)).toEqual(['ready', 'ready']);
    const tiles: string[] = [];
    for (const [url] of fetcher.mock.calls) {
      const match = String(url).match(/\/(wind|fine)\/(\d+)(?:-(\d+))?$/);
      if (!match) continue;
      for (let tile = Number(match[2]); tile <= Number(match[3] ?? match[2]); tile++) tiles.push(`${match[1]}/${tile}`);
    }
    expect(new Set(tiles).size).toBe(tiles.length);
    expect(cache.allocatedBytes).toBe(WIND_FRAME_LIMIT + 8 * globalWind.length + 2 * globalFine.length);
    expect(sources[0]!.sample(0, 50, 'surface')).toEqual({ status: 'valid', u: 1, v: 2 });
    expect(sources[1]!.sample(0, 50, 'surface')).toEqual({ status: 'valid', u: 1, v: 2 });
  } finally { release(); sources.forEach(source => source.dispose()); await Promise.allSettled(loads); cache.clear(); }
});

it.each([
  ['wind', 'nested', ['0-2']], ['map', 'nested', ['0-1', '2']],
  ['wind', 'partial', ['0-2', '3']], ['map', 'partial', ['1-3', '0']]
] as const)('shares fine cells with %s first and %s spans', async (first, overlap, expected) => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  reshape(pinned, [0, 0, 128, 1], { width: 256, height: 1, lon0: 0, dx: 0.5 });
  pinned.manifest.mapData = { sha256: 'c'.repeat(64), bytes: 1024 };
  const metadata = layoutDescriptor(pinned, JSON.parse(descriptor(frame)));
  const budget = createPreparationBudget(4 * 1024 * 1024), windCache = budgetCache(budget);
  const mapCache = new WindDataCache(undefined, undefined, budget);
  mapCache.shareFineWith(windCache);
  const started = deferred(), gate = deferred(), spans: string[] = [];
  let bytes = 0;
  const fetchImpl = fakeFetch(async path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(metadata);
    if (path.includes('/wind/')) return spanReply(path);
    spans.push(path.split('/').at(-1)!);
    started.resolve();
    await gate.promise;
    const response = spanReply(path);
    const body = await response.clone().arrayBuffer();
    bytes += body.byteLength;
    return response;
  });
  const wind = src({ cache: windCache, fetchImpl, coalesceSpans: true });
  const map = new LiftMapSource({ baseUrl: API, cache: mapCache, fetchImpl, coalesceSpans: true });
  const loadWind = () => wind.load({ build: pinned, frame, bounds: [4, 0, 92, 1] });
  const loadMap = () => map.load({ build: pinned, frame, bounds: overlap === 'nested' ? [4, 0, 60, 1] : [36, 0, 124, 1],
    metresPerPixel: 100, priority: 'foreground', signal: new AbortController().signal });
  const take = vi.spyOn(first === 'wind' ? mapCache : windCache, 'take');
  const leading = first === 'wind' ? loadWind() : loadMap();
  await started.promise;
  const trailing = first === 'wind' ? loadMap() : loadWind();
  await waitFor(() => expect(take.mock.calls.some(([url]) => url.endsWith('/fine/1'))).toBe(true));
  gate.resolve();
  const [status, mosaic] = await Promise.all(first === 'wind' ? [leading, trailing] : [trailing, leading]);
  expect(status).toBe('ready');
  if (typeof mosaic === 'string') throw new Error(mosaic);
  expect(spans).toEqual(expected);
  expect(bytes).toBe((overlap === 'nested' ? 3 : 4) * globalFine.length);
  expect(decodeLift(mosaic.msl[80 - mosaic.originX]!)).toBe(550);
  expect(wind.groundAt(0, 40)).toBe(100);
  expect(wind.sample(0, 40, 'lift')).toEqual({ status: 'valid', u: 3, v: 6 });
  expect(budget.used).toBe(windCache.allocatedBytes + mapCache.allocatedBytes + mosaic.bytes);
  mosaic.release(); map.dispose(); wind.dispose(); mapCache.clear(); windCache.clear();
  expect(budget.used).toBe(0);
});

it('charges shared numeric backing once and retains prepared arrays while callers hold them', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, budget = createPreparationBudget(1024 * 1024);
  const cache = budgetCache(budget);
  const fetcher = frameFetch(frame);
  const sources = Array.from({ length: 2 }, () => src({ fetchImpl: fetcher, cache }));
  try {
    expect(await Promise.all(sources.map(source => source.load({ build: pinned, frame, bounds })))).toEqual(['ready', 'ready']);
    const numeric = WIND_FRAME_LIMIT + wind.length + fine.length;
    expect(budget.snapshot()['wind-numeric']).toBe(numeric);
    const sampler = sources[0]!.field('surface');
    expect(budget.snapshot()['wind-sampler']).toBe(8192 * 17);
    const grid = sources[0]!.prepare('surface', 4)!;
    const releaseGrid = grid.retain!();
    expect(budget.snapshot()['wind-prepared']).toBe(grid.data.byteLength);
    sources.forEach(source => source.dispose());
    cache.clear();
    expect(sampler.sample(0.5, 0.5)).toEqual({ status: 2, u: null, v: null });
    expect(budget.used).toBe(grid.data.byteLength);
    expect(sources[0]!.memoryUsage().preparedBytes).toBe(grid.data.byteLength);
    expect(grid.data.some(byte => byte !== 0)).toBe(true);
    releaseGrid(); releaseGrid();
    expect(budget.used).toBe(0);
    expect(sources[0]!.memoryUsage().preparedBytes).toBe(0);
    expect(() => grid.retain!()).toThrow('Wind prepared grid is released');
  } finally { sources.forEach(source => source.dispose()); cache.clear(); }
});

it('rolls back shared budget claims after failed whole-view admission', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const budget = createPreparationBudget(WIND_FRAME_LIMIT + wind.length + fine.length - 1);
  const cache = budgetCache(budget);
  const fetcher = frameFetch(frame);
  const source = src({ fetchImpl: fetcher, cache });
  try {
    await expect(source.load({ build: pinned, frame, bounds })).rejects.toBeInstanceOf(WindCapacityError);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(budget.used).toBe(WIND_FRAME_LIMIT);
    source.dispose(); cache.clear();
    expect(budget.used).toBe(0);
  } finally { source.dispose(); cache.clear(); }
});

it('keeps a joined consumer usable when another source is cancelled', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, cache = new WindDataCache();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const signals: AbortSignal[] = [];
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    signals.push(init!.signal!);
    if (String(url).endsWith(`/data/${frame}`)) {
      await gate;
      init!.signal!.throwIfAborted();
      return jsonResponse(descriptor(frame));
    }
    return reply(String(url).includes('/wind/') ? wind : fine);
  });
  const first = src({ fetchImpl: fetcher, cache });
  const second = src({ fetchImpl: fetcher, cache });
  const one = first.load({ build: pinned, frame, bounds }), two = second.load({ build: pinned, frame, bounds });
  const rejected = expect(one).rejects.toMatchObject({ name: 'AbortError' });
  try {
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    first.dispose();
    await rejected;
    expect(signals[0]!.aborted).toBe(false);
    release();
    expect(await two).toBe('ready');
    expect(second.sample(0.5, 0.5, 450)).toEqual({ status: 'valid', u: 3, v: 6 });
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally { release(); first.dispose(); second.dispose(); await Promise.allSettled([one, two]); cache.clear(); }
});

it('keeps native quality when it fits and uses a cheaper supported overview for a constrained horizon', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  reshape(pinned, [-128, 0, 127, 1], { width: 256, height: 1, lon0: -128 });
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = [2, 4].map(stubLevel);
  const overview = scratchTile(() => [7, 8, STATUS_VALID]);
  const fetcher = fakeFetch(async path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    if (path.includes('/overview-')) return overviewReply(path, pinned.manifest.surfaces[0].grid, () => overview);
    return reply(path.includes('/wind/') ? globalWind : globalFine);
  });
  const native = src({ fetchImpl: fetcher, horizon: 30 });
  const horizon = src({ fetchImpl: fetcher, horizon: 30, overviewForHorizon: true });
  expect(await native.load({ build: pinned, frame, bounds: [-128, 0, 127, 1] })).toBe('ready');
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('/wind/'))).toBe(true);
  expect(native.sample(0, 0, 450)).toEqual({ status: 'valid', u: 3, v: 6 });
  fetcher.mockClear();
  expect(await horizon.load({ build: pinned, frame, bounds: [-128, 0, 127, 1] })).toBe('ready');
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('/overview-2/'))).toBe(true);
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('/wind/'))).toBe(false);
  expect(horizon.sample(0, 0, 'surface')).toEqual({ status: 'valid', u: 7, v: 8 });
  await horizon.loadHeight(1500);
  expect(horizon.sample(0, 0, 1500)).toEqual({ status: 'valid', u: 7, v: 8 });
  expect(horizon.sample(0, 0, 450)).toEqual({ status: 'unavailable', u: null, v: null });
});

it('accounts for shared-budget pressure and restores native quality after release', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  reshape(pinned, [-128, 0, 127, 1], { width: 256, height: 1, lon0: -128 });
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = [2, 4].map(stubLevel);
  const overview = new Uint8Array(SCRATCH_TILE);
  const fetcher = fakeFetch(async path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    return path.includes('/overview-') ? overviewReply(path, pinned.manifest.surfaces[0].grid, () => overview) : reply(path.includes('/wind/') ? globalWind : globalFine);
  });
  const budget = createPreparationBudget(WIND_NUMERIC_BYTES), blocker = budget.reserve('raster', 5 * 1024 * 1024)!;
  const cache = budgetCache(budget);
  const first = src({ fetchImpl: fetcher, cache, horizon: 10, overviewForHorizon: true });
  const second = src({ fetchImpl: fetcher, cache, horizon: 10, overviewForHorizon: true });
  try {
    expect(await first.load({ build: pinned, frame, bounds: [-128, 0, 127, 1] })).toBe('ready');
    expect(first.isOverview).toBe(true);
    first.dispose(); blocker.release();
    expect(await second.load({ build: pinned, frame, bounds: [-128, 0, 127, 1] })).toBe('ready');
    expect(second.isOverview).toBe(false);
  } finally { first.dispose(); second.dispose(); blocker.release(); cache.clear(); }
});

it.each(['numeric', 'shared'] as const)('loads a usable selected overview when the full horizon exceeds the %s budget', async constrained => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  reshape(pinned, [-128, 0, 127, 1], { width: 256, height: 1, lon0: -128 });
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = [2, 4].map(stubLevel);
  const overview = new Uint8Array(SCRATCH_TILE);
  const fetcher = vi.fn<typeof fetch>(async url => String(url).endsWith(`/data/${frame}`)
    ? jsonResponse(layoutDescriptor(pinned, metadata))
    : overviewReply(String(url), pinned.manifest.surfaces[0].grid, () => overview));
  const budget = createPreparationBudget(constrained === 'shared' ? 512 * 1024 : WIND_WINDOW_BYTES);
  const cache = new WindDataCache(constrained === 'numeric' ? 512 * 1024 : WIND_WINDOW_BYTES, WIND_WINDOW_ENTRIES, budget);
  const source = src({ fetchImpl: fetcher, cache, horizon: 40, overviewForHorizon: true });
  try {
    expect(await source.load({ build: pinned, frame, bounds: [-128, 0, 127, 1] })).toBe('ready');
    expect(source.isOverview).toBe(true);
    const paths = fetcher.mock.calls.slice(1).map(([url]) => String(url).split('/').slice(-2).join('/'));
    expect(paths).toEqual(['overview-2/0', 'overview-2/1', 'overview-2/2', 'overview-2/3']);
    expect(source.prepare('surface')).not.toBeNull();
    expect(source.field('surface').sample(0, 0)).toEqual({ status: STATUS_VALID, u: 0, v: 0 });
    expect(cache.allocatedBytes).toBe(WIND_FRAME_LIMIT + paths.length * WIND_OVERVIEW_CHUNK_BYTES);
    expect(budget.used).toBeLessThanOrEqual(budget.limit);
  } finally { source.dispose(); cache.clear(); }
  expect(budget.used).toBe(0);
});

it('scans the wind cache once per preparation pass', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  reshape(pinned, [-128, 0, 127, 1], { width: 256, height: 1, lon0: -128 });
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = [2, 4].map(stubLevel);
  const overview = new Uint8Array(SCRATCH_TILE);
  const fetcher = vi.fn<typeof fetch>(async url => String(url).endsWith(`/data/${frame}`)
    ? jsonResponse(layoutDescriptor(pinned, metadata))
    : overviewReply(String(url), pinned.manifest.surfaces[0].grid, () => overview));
  const cache = new WindDataCache(512 * 1024, WIND_WINDOW_ENTRIES, createPreparationBudget(WIND_WINDOW_BYTES));
  const source = src({ fetchImpl: fetcher, cache, horizon: 40, overviewForHorizon: true });
  const scans = vi.spyOn(cache, 'horizonScan');
  try {
    // Detail admission, core admission, and each overview level and extent read one scan.
    expect(await source.load({ build: pinned, frame, bounds: [-128, 0, 127, 1], core: [-64, 0, 63, 1] })).toBe('ready');
    expect(source.isOverview).toBe(true);
    expect(scans).toHaveBeenCalledTimes(1);
  } finally { source.dispose(); cache.clear(); }
});

it('counts shared pending horizon backing once even with several source leases', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, other = `${frame}-other`;
  pinned.manifest.frames.push({ ...pinned.manifest.frames[0], id: other });
  const perFrame = WIND_FRAME_LIMIT + wind.length + fine.length;
  const budget = createPreparationBudget((perFrame + wind.length + fine.length) * 2), cache = budgetCache(budget);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const fetcher = fakeFetch(async path => {
    if (path.endsWith(`/data/${frame}`) || path.endsWith(`/data/${other}`)) {
      return jsonResponse(descriptor(path.endsWith(`/data/${frame}`) ? frame : other));
    }
    await gate;
    return reply(path.includes('/wind/') ? wind : fine);
  });
  const sources = Array.from({ length: 3 }, () => src({ fetchImpl: fetcher, cache, horizon: 2 }));
  const loads = sources.map((source, index) => source.load({ build: pinned, frame: index === 2 ? other : frame, bounds }));
  const settled = Promise.allSettled(loads);
  try {
    await waitFor(() => expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/wind/'))).toHaveLength(2));
    expect(budget.used).toBe((perFrame + wind.length + fine.length) * 2);
    expect(sources[0]!.memoryUsage().horizonNumericRemaining).toBe(0);
    release();
    expect(await Promise.all(loads)).toEqual(['ready', 'ready', 'ready']);
    expect(fetcher).toHaveBeenCalledTimes(6);
  } finally { release(); sources.forEach(source => source.dispose()); await settled; cache.clear(); }
  expect(budget.used).toBe(0);
});

it('releases failed detail claims before choosing an overview under a tight budget', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, metadata = JSON.parse(descriptor(frame));
  const layout = windOverviewLayout(pinned.manifest.surfaces[0].grid, 2);
  metadata.overview = [level(2, layout)];
  // Too small for the detail chunks and the overview at once.
  const budget = createPreparationBudget(WIND_FRAME_LIMIT + wind.length + fine.length + layout.chunkBytes - 1);
  const cache = budgetCache(budget);
  const fetcher = fakeFetch(async path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(metadata);
    if (path.includes('/wind/')) return new Response(null, { status: 404 });
    return reply(path.includes('/overview-') ? new Uint8Array(layout.chunkBytes) : fine);
  });
  const source = src({ fetchImpl: fetcher, cache });
  try {
    expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
    expect(source.isOverview).toBe(true);
    expect(budget.used).toBe(WIND_FRAME_LIMIT + layout.chunkBytes);
  } finally { source.dispose(); cache.clear(); }
  expect(budget.used).toBe(0);
});

it('releases evicted and disposed borrowed grids without garbage collection', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, gridBytes = 32 * 32 * 4;
  const numeric = WIND_FRAME_LIMIT + wind.length + fine.length;
  const budget = createPreparationBudget(numeric + wind.length + fine.length), cache = budgetCache(budget);
  const fetcher = frameFetch(frame);
  const source = src({ fetchImpl: fetcher, cache });
  try {
    expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
    const grids: Array<NonNullable<ReturnType<WindDataSource['prepare']>>> = [];
    for (let height = 0; height < 20; height++) {
      grids.push(source.prepare(height, 32)!);
      expect(budget.used).toBeLessThanOrEqual(numeric + 5 * gridBytes);
    }
    expect(budget.used).toBe(numeric + 5 * gridBytes);
    expect(() => grids[0]!.retain!()).toThrow('Wind prepared grid is released');
    source.dispose(); cache.clear();
    expect(budget.used).toBe(0);
    expect(source.memoryUsage().preparedBytes).toBe(0);
  } finally { source.dispose(); cache.clear(); }
});

it('does not report expired prepared data as ready even after sampling clears the current view', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const fetcher = frameFetch(frame);
  const source = src({ fetchImpl: fetcher });
  expect(await source.load({ build: pinned, frame, bounds })).toBe('ready');
  expect(source.prepare('surface', 4)).not.toBeNull();
  expect(source.hasPrepared('surface', 4)).toBe(true);
  pinned.expiresAtMs = Date.now() - 1;
  expect(source.hasPrepared('surface', 4)).toBe(false);
  expect(source.sample(0.5, 0.5, 'surface').status).toBe('unavailable');
  expect(source.hasPrepared('surface', 4)).toBe(false);
});

it('stops unshared detail followers promptly after a missing chunk and falls back to overview', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  reshape(pinned, [0, 0, 128, 1], { width: 256, height: 1, lon0: 0, dx: 0.5 });
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = [2, 4].map(stubLevel);
  const layout = windOverviewLayout(pinned.manifest.surfaces[0].grid, 4);
  const started: string[] = [], cancelled: string[] = [];
  const fetcher = fakeFetch(async (path, init) => {
    started.push(path);
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    if (path.endsWith('/wind/0')) return new Response(null, { status: 404 });
    if (path.includes('/overview-')) return reply(new Uint8Array(layout.chunkBytes));
    return new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => { cancelled.push(path); reject(init!.signal!.reason); }, { once: true });
    });
  });
  const source = src({ fetchImpl: fetcher, coalesceSpans: false });
  expect(await source.load({ build: pinned, frame, bounds: [0, 0, 127, 1] })).toBe('ready');
  expect(source.isOverview).toBe(true);
  expect(started.filter(path => /\/wind\//.test(path))).toHaveLength(12);
  expect(cancelled).toHaveLength(11);
  expect(started.some(path => /\/wind\/1[2-5]$/.test(path))).toBe(false);
});

it('fails one source promptly without cancelling a different consumer of shared chunks', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, cache = new WindDataCache();
  reshape(pinned, [0, 0, 128, 1], { width: 128, height: 1, lon0: 0 });
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = [2, 4].map(stubLevel);
  const layout = windOverviewLayout(pinned.manifest.surfaces[0].grid, 4);
  let fail!: () => void, release!: () => void;
  const failureGate = new Promise<void>(resolve => { fail = resolve; });
  const chunkGate = new Promise<void>(resolve => { release = resolve; });
  const signals = new Map<string, AbortSignal>();
  const fetcher = fakeFetch(async (path, init) => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    if (path.includes('/overview-')) return reply(new Uint8Array(layout.chunkBytes));
    signals.set(path, init!.signal!);
    if (path.endsWith('/wind/0')) { await failureGate; return new Response(null, { status: 404 }); }
    await Promise.race([chunkGate, new Promise<never>((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true }))]);
    init!.signal!.throwIfAborted();
    return reply(path.includes('/wind/') ? globalWind : globalFine);
  });
  const first = src({ fetchImpl: fetcher, cache, coalesceSpans: false });
  const second = src({ fetchImpl: fetcher, cache, coalesceSpans: false });
  const one = first.load({ build: pinned, frame, bounds: [0, 0, 127, 1] });
  const two = second.load({ build: pinned, frame, bounds: [48, 0, 64, 1] });
  const settled = Promise.allSettled([one, two]);
  try {
    await waitFor(() => expect([...signals.keys()].some(path => path.endsWith('/wind/2'))).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 0));
    fail();
    expect(await Promise.race([one, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('fallback stalled')), 1000))])).toBe('ready');
    expect(first.isOverview).toBe(true);
    const shared = [...signals.entries()].find(([path]) => path.endsWith('/wind/2'))!;
    expect(shared[1].aborted).toBe(false);
    release();
    expect(await two).toBe('ready');
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/wind/2'))).toHaveLength(1);
  } finally { fail(); release(); first.dispose(); second.dispose(); await settled; cache.clear(); }
});

it('waits for unshared aborted bodies before replanning a missing detail chunk', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  reshape(pinned, [0, 0, 128, 1], { width: 256, height: 1, lon0: 0, dx: 0.5 });
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = [2, 4].map(stubLevel);
  const layout = windOverviewLayout(pinned.manifest.surfaces[0].grid, 4);
  const budget = createPreparationBudget(2 * 1024 * 1024);
  const cache = budgetCache(budget), take = vi.spyOn(cache, 'take');
  let fail!: () => void;
  const failed = new Promise<void>(resolve => { fail = resolve; });
  const cancels: Array<() => void> = [];
  const fetcher = fakeFetch(async path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    if (path.endsWith('/wind/0')) { await failed; return new Response(null, { status: 404 }); }
    if (path.includes('/overview-')) return reply(new Uint8Array(layout.chunkBytes));
    return new Response(new ReadableStream<Uint8Array>({ cancel: () => new Promise<void>(resolve => { cancels.push(resolve); }) }), { headers: { 'content-type': 'application/octet-stream' } });
  });
  const scheduler = createForecastRequestScheduler({ fetchImpl: fetcher, budget });
  const source = src({ budget, cache, request: spec => scheduler.request(spec), coalesceSpans: false });
  const sharedSource = src({ budget, cache, request: spec => scheduler.request(spec), coalesceSpans: false });
  const pending = source.load({ build: pinned, frame, bounds: [0, 0, 127, 1] });
  let shared: Promise<'ready' | 'unavailable'> | undefined;
  let pressure: ReturnType<typeof budget.reserve> = null;
  try {
    await Promise.race([waitFor(() => expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/wind/')).length).toBe(12)), pending.then(value => { throw new Error(`unexpected ${value}`); })]);
    shared = sharedSource.load({ build: pinned, frame, bounds: [17, 0, 21, 1] });
    void shared.catch(() => {});
    await waitFor(() => expect(take.mock.calls.filter(([url]) => url.endsWith('/wind/2')).length).toBe(2));
    pressure = budget.reserve('other', budget.limit - budget.used - 2 * layout.chunkBytes - 2 * globalFine.length);
    expect(pressure).not.toBeNull();
    fail();
    await waitFor(() => expect(cancels).toHaveLength(10));
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('/overview-'))).toBe(false);
    cancels.forEach(resolve => resolve());
    expect(await pending).toBe('ready');
    expect(source.isOverview).toBe(true);
    expect(cancels).toHaveLength(10);
  } finally {
    pressure?.release(); fail(); source.dispose(); sharedSource.dispose(); scheduler.dispose();
    await Promise.resolve(); cancels.forEach(resolve => resolve());
    await Promise.allSettled([pending, ...(shared ? [shared] : [])]); cache.clear();
  }
  expect(budget.used).toBe(0);
});

it('drains newly unshared cancellation while another shared body stays live', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  reshape(pinned, [0, 0, 128, 1], { width: 256, height: 1, lon0: 0, dx: 0.5 });
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = [2, 4].map(stubLevel);
  const layout = windOverviewLayout(pinned.manifest.surfaces[0].grid, 4);
  const budget = createPreparationBudget(2 * 1024 * 1024), cache = budgetCache(budget);
  const take = vi.spyOn(cache, 'take'), cancellations = new Map<string, () => void>();
  let fail!: () => void;
  const failed = new Promise<void>(resolve => { fail = resolve; });
  const signals = new Map<string, AbortSignal>();
  const fetcher = fakeFetch(async (path, init) => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    if (path.endsWith('/wind/0')) { await failed; return new Response(null, { status: 404 }); }
    if (path.includes('/overview-')) return reply(new Uint8Array(layout.chunkBytes));
    signals.set(path, init!.signal!);
    return new Response(new ReadableStream<Uint8Array>({ cancel: () => new Promise<void>(resolve => { cancellations.set(path, resolve); }) }), { headers: { 'content-type': 'application/octet-stream' } });
  });
  const scheduler = createForecastRequestScheduler({ fetchImpl: fetcher, budget });
  const create = () => src({ budget, cache, request: spec => scheduler.request(spec), coalesceSpans: false });
  const first = create(), departing = create(), retained = create();
  const one = first.load({ build: pinned, frame, bounds: [0, 0, 127, 1] });
  let two: Promise<'ready' | 'unavailable'> | undefined, three: Promise<'ready' | 'unavailable'> | undefined;
  let outcome = 'pending', pressure: ReturnType<typeof budget.reserve> = null;
  void one.then(() => { outcome = 'ready'; }, () => { outcome = 'failed'; });
  try {
    await waitFor(() => expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/wind/')).length).toBe(12));
    two = departing.load({ build: pinned, frame, bounds: [17, 0, 21, 1] }); void two.catch(() => {});
    three = retained.load({ build: pinned, frame, bounds: [25, 0, 29, 1] }); void three.catch(() => {});
    await waitFor(() => expect(take.mock.calls.filter(([url]) => url.endsWith('/wind/3')).length).toBe(2));
    pressure = budget.reserve('other', budget.limit - budget.used - 2 * layout.chunkBytes - 2 * globalFine.length);
    expect(pressure).not.toBeNull();
    fail();
    await waitFor(() => expect([...cancellations.keys()].some(path => path.endsWith('/wind/1'))).toBe(true));
    departing.dispose();
    await waitFor(() => expect([...cancellations.keys()].some(path => path.endsWith('/wind/2'))).toBe(true));
    const before = budget.used;
    [...cancellations.entries()].find(([path]) => path.endsWith('/wind/1'))![1]();
    await waitFor(() => expect(budget.used).toBeLessThan(before));
    await Promise.resolve(); await Promise.resolve();
    expect(outcome).toBe('pending');
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('/overview-'))).toBe(false);
    expect([...signals.entries()].find(([path]) => path.endsWith('/wind/3'))![1].aborted).toBe(false);
    // Every other unshared lane (wind/2 and wind/4–11) drains before the overview fallback.
    await waitFor(() => expect(cancellations.size).toBe(10));
    for (const [path, release] of cancellations) if (!path.endsWith('/wind/1')) release();
    expect(await one).toBe('ready');
    expect(first.isOverview).toBe(true);
  } finally {
    pressure?.release(); fail(); first.dispose(); departing.dispose(); retained.dispose(); scheduler.dispose();
    await Promise.resolve(); for (const release of cancellations.values()) release();
    await Promise.allSettled([one, ...(two ? [two] : []), ...(three ? [three] : [])]); cache.clear();
  }
  expect(budget.used).toBe(0);
});

it('cancels unstarted lane followers without waiting for a shared predecessor', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  reshape(pinned, [0, 0, 128, 1], { width: 256, height: 1, lon0: 0, dx: 0.5 });
  const cache = new WindDataCache(), take = vi.spyOn(cache, 'take');
  const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>(), signals = new Map<string, AbortSignal>();
  const fetcher = fakeFetch(async (path, init) => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, JSON.parse(descriptor(frame))));
    signals.set(path, init!.signal!);
    return new Response(new ReadableStream<Uint8Array>({ start(controller) { streams.set(path, controller); } }), { headers: { 'content-type': 'application/octet-stream' } });
  });
  const scheduler = createForecastRequestScheduler({ fetchImpl: fetcher });
  const first = src({ cache, request: spec => scheduler.request(spec), coalesceSpans: false });
  const second = src({ cache, request: spec => scheduler.request(spec), coalesceSpans: false });
  const one = first.load({ build: pinned, frame, bounds: [0, 0, 127, 1] });
  const two = second.load({ build: pinned, frame, bounds: [0, 0, 5, 1] });
  const outcome = Promise.allSettled([one, two]);
  try {
    await waitFor(() => expect(take.mock.calls.filter(([url]) => url.endsWith('/wind/0')).length).toBe(2));
    await waitFor(() => expect([...signals.keys()].some(path => path.endsWith('/wind/11'))).toBe(true));
    first.dispose();
    expect(await Promise.race([one.then(() => 'ready', () => 'cancelled'), new Promise<string>(resolve => setTimeout(() => resolve('stalled'), 1000))])).toBe('cancelled');
    const shared = [...signals.entries()].find(([path]) => path.endsWith('/wind/0'))!;
    expect(shared[1].aborted).toBe(false);
    expect([...signals.keys()].some(path => path.endsWith('/wind/12'))).toBe(false);
    for (const [path, controller] of streams) if (!signals.get(path)!.aborted) { controller.enqueue(path.includes('/wind/') ? globalWind : globalFine); controller.close(); }
    expect(await two).toBe('ready');
  } finally { first.dispose(); second.dispose(); scheduler.dispose(); await outcome; cache.clear(); }
});

it('dispatches later lanes at live priority while retaining a different foreground owner', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  reshape(pinned, [0, 0, 128, 1], { width: 256, height: 1, lon0: 0, dx: 0.5 });
  const cache = new WindDataCache(), take = vi.spyOn(cache, 'take');
  const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>(), signals = new Map<string, AbortSignal>();
  const fetcher = fakeFetch(async (path, init) => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, JSON.parse(descriptor(frame))));
    signals.set(path, init!.signal!);
    return new Response(new ReadableStream<Uint8Array>({ start(controller) { streams.set(path, controller); } }), { headers: { 'content-type': 'application/octet-stream' } });
  });
  const scheduler = createForecastRequestScheduler({ fetchImpl: fetcher });
  const request = vi.fn((spec: ForecastRequestSpec) => scheduler.request(spec));
  const first = src({ cache, request, coalesceSpans: false });
  const second = src({ cache, request, coalesceSpans: false });
  const one = first.load({ build: pinned, frame, bounds: [0, 0, 127, 1] });
  const two = second.load({ build: pinned, frame, bounds: [0, 0, 5, 1] });
  const outcomes = Promise.allSettled([one, two]);
  try {
    await waitFor(() => expect(take.mock.calls.filter(([url]) => url.endsWith('/wind/0')).length).toBe(2));
    await waitFor(() => expect([...streams.keys()].some(path => path.endsWith('/wind/11'))).toBe(true));
    const shared = [...streams.entries()].find(([path]) => path.endsWith('/wind/0'))!;
    first.setPriority('background');
    expect(signals.get(shared[0])!.aborted).toBe(false);
    shared[1].enqueue(globalWind); shared[1].close();
    await waitFor(() => expect(request.mock.calls.some(([spec]) => spec.url.endsWith('/wind/12'))).toBe(true));
    expect(request.mock.calls.find(([spec]) => spec.url.endsWith('/wind/12'))![0].priority).toBe('background');
    expect(request.mock.calls.find(([spec]) => spec.url.endsWith('/wind/0'))![0].priority).toBe('foreground');
    expect(signals.get(shared[0])!.aborted).toBe(false);
  } finally { first.dispose(); second.dispose(); scheduler.dispose(); await outcomes; cache.clear(); }
});

it('frees unissued foreground wind claims on demotion so a new selected request can start', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, MiB = 1024 * 1024;
  reshape(pinned, [0, 0, 128, 1], { width: 256, height: 1, lon0: 0, dx: 0.5 });
  const budget = createPreparationBudget(28 * MiB, { foregroundReserveBytes: 24 * MiB });
  const background = budget.reserve('background', 4 * MiB, 'background')!;
  const cache = budgetCache(budget);
  const fetcher = vi.fn<typeof fetch>((url, init) => {
    if (String(url).endsWith(`/data/${frame}`)) return Promise.resolve(jsonResponse(layoutDescriptor(pinned, JSON.parse(descriptor(frame)))));
    return new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true }));
  });
  const scheduler = createForecastRequestScheduler({ fetchImpl: fetcher, budget });
  const source = src({ cache, budget, request: spec => scheduler.request(spec), coalesceSpans: false });
  const pending = source.load({ build: pinned, frame, bounds: [0, 0, 127, 1] });
  const outcomes = Promise.allSettled([pending]);
  let selected: ReturnType<typeof scheduler.request> | undefined;
  try {
    await waitFor(() => expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/wind/'))).toHaveLength(12));
    scheduler.setForegroundPending(1, true);
    expect(cache.allocatedBytes).toBe(WIND_FRAME_LIMIT + 12 * globalWind.length);
    const before = budget.used, required = budget.limit - before;
    source.setPriority('background');
    expect(budget.used).toBe(before);
    selected = scheduler.request({ url: 'https://api.test/selected', kind: 'json', priority: 'foreground', maxResponseBytes: required });
    void selected.response.catch(() => {});
    await waitFor(() => expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/selected'))).toBe(true));
  } finally {
    selected?.cancel(); source.dispose(); scheduler.dispose(); await outcomes;
    if (selected) await selected.settled;
    cache.clear(); background.release();
  }
  expect(budget.used).toBe(0);
});

it.each(['release', 'promote', 'select'] as const)('parks unissued background lanes and resumes the same load on %s', async action => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, MiB = 1024 * 1024;
  const budget = createPreparationBudget(2 * MiB, { foregroundReserveBytes: MiB });
  const cache = budgetCache(budget);
  cache.release(seedDescriptor(cache, pinned, frame, false));
  const pressure = budget.reserve('other', MiB - WIND_FRAME_LIMIT - 1, 'background')!;
  const fetcher = vi.fn<typeof fetch>(async url => reply(String(url).includes('/wind/') ? wind : fine));
  const scheduler = createForecastRequestScheduler({ budget, fetchImpl: fetcher });
  const subscriptions = vi.spyOn(budget, 'onRelease');
  let select: () => void;
  const source = src({ cache, budget, priority: 'background', onPromote: wake => { select = wake; }, request: spec => scheduler.request(spec), coalesceSpans: false });
  const pending = source.load({ build: pinned, frame, bounds });
  const outcome = Promise.allSettled([pending]);
  try {
    await waitFor(() => expect(subscriptions).toHaveBeenCalledTimes(2));
    expect(cache.allocatedBytes).toBe(WIND_FRAME_LIMIT);
    expect(fetcher).not.toHaveBeenCalled();
    if (action === 'release') pressure.release();
    else if (action === 'select') select!();
    else source.promote();
    expect(await pending).toBe('ready');
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally { pressure.release(); source.dispose(); scheduler.dispose(); await outcome; cache.clear(); }
  expect(budget.used).toBe(0);
});

it('releases demoted wind working sets already queued behind another physical request', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, MiB = 1024 * 1024;
  const budget = createPreparationBudget(28 * MiB, { foregroundReserveBytes: 24 * MiB });
  const background = budget.reserve('other', 4 * MiB, 'background')!;
  const cache = budgetCache(budget);
  cache.release(seedDescriptor(cache, pinned, frame));
  let finishBlocker!: (response: Response) => void;
  const fetcher = vi.fn<typeof fetch>((url, init) => {
    const path = String(url);
    if (path.endsWith('/blocker')) return new Promise((resolve, reject) => { finishBlocker = resolve; init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true }); });
    if (!/\/(wind|fine|overview-\d+)\//.test(path)) return Promise.resolve(jsonResponse(descriptor(path.slice(path.lastIndexOf('/') + 1))));
    return Promise.resolve(reply(path.includes('/wind/') ? wind : fine));
  });
  const scheduler = createForecastRequestScheduler({ budget, fetchImpl: fetcher, maxActive: 1 });
  const blocker = scheduler.request({ url: 'https://api.test/blocker', kind: 'json', priority: 'foreground', maxResponseBytes: 1024 });
  void blocker.response.catch(() => {});
  const source = src({ cache, budget, request: spec => scheduler.request(spec), coalesceSpans: false });
  const pending = source.load({ build: pinned, frame, bounds });
  const outcomes = Promise.allSettled([pending]);
  try {
    await waitFor(() => expect(scheduler.stats()).toEqual({ active: 1, queued: 2 }));
    const before = budget.used;
    scheduler.setForegroundPending(1, true);
    source.setPriority('background');
    await waitFor(() => expect(budget.used).toBeLessThan(before));
    expect(cache.allocatedBytes).toBe(WIND_FRAME_LIMIT);
    expect(fetcher).toHaveBeenCalledOnce();
    background.release(); scheduler.setForegroundPending(1, false);
    finishBlocker(new Response(null)); await blocker.response; await blocker.settled;
    expect(await pending).toBe('ready');
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally { source.dispose(); blocker.cancel(); scheduler.dispose(); await outcomes; await blocker.settled; cache.clear(); background.release(); }
  expect(budget.used).toBe(0);
});

it('preserves shared foreground queued wind work through demotion and reselect', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, budget = createPreparationBudget(4 * 1024 * 1024);
  const cache = budgetCache(budget), take = vi.spyOn(cache, 'take');
  cache.release(seedDescriptor(cache, pinned, frame));
  let finishBlocker!: (response: Response) => void;
  const fetcher = vi.fn<typeof fetch>((url, init) => String(url).endsWith('/blocker')
    ? new Promise((resolve, reject) => { finishBlocker = resolve; init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true }); })
    : Promise.resolve(reply(String(url).includes('/wind/') ? wind : fine)));
  const scheduler = createForecastRequestScheduler({ budget, fetchImpl: fetcher, maxActive: 1 });
  const blocker = scheduler.request({ url: 'https://api.test/blocker', kind: 'json', priority: 'foreground', maxResponseBytes: 1024 });
  void blocker.response.catch(() => {});
  const handles: ForecastRequestHandle[] = [];
  const request = (spec: ForecastRequestSpec) => { const handle = scheduler.request(spec); handles.push(handle); return handle; };
  const first = src({ cache, budget, request, coalesceSpans: false });
  const second = src({ cache, budget, request, coalesceSpans: false });
  const one = first.load({ build: pinned, frame, bounds }), two = second.load({ build: pinned, frame, bounds });
  const outcomes = Promise.allSettled([one, two]);
  try {
    await waitFor(() => expect(take.mock.calls.filter(([url]) => url.endsWith('/wind/0'))).toHaveLength(2));
    await waitFor(() => expect(scheduler.stats().queued).toBe(2));
    const original = handles.map(handle => handle.response), before = budget.used;
    first.setPriority('background');
    expect(budget.used).toBe(before);
    expect(handles.map(handle => handle.response)).toEqual(original);
    expect(scheduler.stats().queued).toBe(2);
    second.setPriority('background');
    expect(budget.used).toBeLessThan(before);
    second.setPriority('foreground');
    finishBlocker(new Response(null)); await blocker.response; await blocker.settled;
    expect(await one).toBe('ready'); expect(await two).toBe('ready');
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally { first.dispose(); second.dispose(); blocker.cancel(); scheduler.dispose(); await outcomes; await blocker.settled; cache.clear(); }
  expect(budget.used).toBe(0);
});

it('settles concurrent scheduler waves under an exactly bounded shared budget and retries after release', async () => {
  const pinned = build(), frames = pinned.manifest.frames.slice(0, 2).map(item => item.id);
  const budget = createPreparationBudget(2 * (WIND_FRAME_LIMIT + wind.length + fine.length) + 1024);
  const cache = budgetCache(budget);
  const root = `https://api.test/v1/models/${pinned.manifest.model}/runs/${pinned.manifest.buildId}/data`;
  const descriptors = frames.map(frame => {
    const entry = cache.take(`${root}/${frame}`, WIND_FRAME_LIMIT, pinned.expiresAtMs);
    const bytes = new TextEncoder().encode(descriptor(frame)); entry.bytes.set(bytes); entry.used = bytes.length;
    return entry;
  });
  const fetcher = fakeFetch(async path => {
    if (path.endsWith('/hold')) return new Response(new ReadableStream({ cancel() {} }));
    const frame = frames.find(item => path.endsWith(`/data/${item}`));
    if (frame) return jsonResponse(descriptor(frame));
    return reply(path.includes('/wind/') ? wind : fine);
  });
  const scheduler = createForecastRequestScheduler({ budget, fetchImpl: fetcher, maxActive: 1, maxBackgroundActive: 1 });
  const hold = scheduler.request({ url: 'https://api.test/hold', kind: 'json', priority: 'foreground', maxResponseBytes: 1024 });
  await hold.response;
  const sources = frames.map(() => src({ cache, budget, request: spec => scheduler.request(spec), coalesceSpans: false }));
  const loads = sources.map((source, index) => source.load({ build: pinned, frame: frames[index]!, bounds }));
  const settled = Promise.allSettled(loads);
  try {
    await new Promise(resolve => setTimeout(resolve, 0));
    hold.cancel(); await hold.settled;
    const result = await Promise.race([settled, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('scheduler wave stalled')), 1000))]);
    expect(result.some(item => item.status === 'fulfilled' && item.value === 'ready')).toBe(true);
    for (const item of result) if (item.status === 'rejected') expect(item.reason).toBeInstanceOf(WindCapacityError);
    sources.forEach(source => source.dispose());
    descriptors.forEach(entry => cache.release(entry)); cache.clear();
    for (const frame of frames) {
      const retry = src({ cache, budget, request: spec => scheduler.request(spec), coalesceSpans: false });
      try { expect(await retry.load({ build: pinned, frame, bounds })).toBe('ready'); }
      finally { retry.dispose(); cache.clear(); }
    }
    expect(budget.used).toBe(0);
  } finally {
    hold.cancel(); sources.forEach(source => source.dispose()); scheduler.dispose();
    await settled; cache.clear();
  }
});

it('chooses an already-backed finer overview when it has the lowest remaining cost', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  reshape(pinned, [-128, 0, 127, 1], { width: 256, height: 1, lon0: -128 });
  const metadata = JSON.parse(descriptor(frame));
  metadata.levels = 77;
  metadata.overview = [2, 4].map(stubLevel);
  const layout = windOverviewLayout(pinned.manifest.surfaces[0].grid, 2);
  const root = `https://api.test/v1/models/${pinned.manifest.model}/runs/${pinned.manifest.buildId}/data/${frame}`;
  const cache = new WindDataCache();
  for (let tile = 0; tile < layout.count; tile++) {
    const entry = cache.take(`${root}/overview-2/${tile}`, layout.chunkBytes, pinned.expiresAtMs);
    entry.used = layout.chunkBytes; cache.release(entry);
  }
  const fetcher = vi.fn<typeof fetch>(async () => jsonResponse(layoutDescriptor(pinned, metadata)));
  const source = src({ fetchImpl: fetcher, cache });
  try {
    expect(await source.load({ build: pinned, frame, bounds: [-128, 0, 127, 1] })).toBe('ready');
    expect(source.isOverview).toBe(true);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(source.memoryUsage().horizonNumericRemaining).toBe(0);
  } finally { source.dispose(); cache.clear(); }
});

it('selects the finest av-wrf horizon that fits and a finer core when the domain does not', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const grid = { kind: 'lambert-conformal' as const, width: 204, height: 174, earthRadiusM: 6_370_000,
    centralMeridianDeg: 44.5, latitudeOfOriginDeg: 40.2, standardParallel1Deg: 38.5, standardParallel2Deg: 41.8,
    x0M: -304_500, y0M: -259_500, dxM: 3000, dyM: 3000, wrapLongitude: false as const };
  const domain = [-180, -85, 180, 85] as const;
  pinned.manifest.descriptors.bounds = [-180, -90, 180, 90];
  for (const surface of pinned.manifest.surfaces) surface.grid = grid;
  const metadata = JSON.parse(descriptor(frame));
  metadata.levels = 41;
  metadata.overview = [2, 4, 8].map(stubLevel);
  const overview = new Uint8Array(SCRATCH_TILE);
  const packed = encodeWindColumns(Array.from({ length: 256 }, () => ({ surface: { u: 1, v: 2 },
    levels: Array.from({ length: metadata.levels }, (_, index) => ({ height: 100 + index, wind: { u: 1, v: 2 } })) })));
  const fetcher = fakeFetch(async path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    if (path.includes('/overview-')) return overviewReply(path, pinned.manifest.surfaces[0].grid, () => overview);
    return reply(path.includes('/wind/') ? packed : fine);
  });
  const loadAt = async (bytes: number, core?: readonly [number, number, number, number]) => {
    const cache = new WindDataCache(bytes);
    const source = src({ fetchImpl: fetcher, cache, horizon: 48, overviewForHorizon: true, coalesceSpans: false });
    try {
      expect(await source.load({ build: pinned, frame, bounds: [...domain], ...(core ? { core: [...core] } : {}) })).toBe('ready');
      return { stride: source.overviewStride, admitted: source.admitted ? [...source.admitted] : null, urls: fetcher.mock.calls.map(([url]) => String(url)) };
    } finally { source.dispose(); cache.clear(); fetcher.mockClear(); }
  };
  const domainFit = await loadAt(3 * 1024 * 1024);
  expect(domainFit.stride).toBe(4);
  expect(domainFit.urls.filter(url => url.includes('/overview-'))).toEqual(expect.arrayContaining([expect.stringContaining('/overview-4/')]));
  expect(domainFit.urls.some(url => url.includes('/overview-2/'))).toBe(false);
  const coarse = await loadAt(2 * 1024 * 1024);
  expect(coarse.stride).toBe(8);
  const core = [45.05, 40.45, 45.15, 40.55] as const;
  const focused = await loadAt(2_300_000, core);
  expect(focused.stride).toBe(2);
  expect(focused.admitted).toEqual([...core]);
});

it.each(['surface', 500, 'lift'] as const)('yields during %s preparation and preserves synchronous bytes and retained ownership', async height => {
  vi.useFakeTimers();
  const pinned = build(), frame = pinned.manifest.frames[0]!.id, budget = createPreparationBudget(1024 * 1024);
  const cache = budgetCache(budget);
  const fetcher = frameFetch(frame);
  const first = src({ fetchImpl: fetcher, cache });
  const second = src({ fetchImpl: fetcher, cache });
  try {
    await Promise.all([first, second].map(source => source.load({ build: pinned, frame, bounds })));
    const expected = first.prepare(height, 32)!;
    const samples = vi.spyOn(second, 'sample'), close = vi.spyOn(MessagePort.prototype, 'close');
    const pending = second.prepareAsync(height, { size: 32 });
    expect(samples.mock.calls.length).toBeGreaterThan(0);
    expect(samples.mock.calls.length).toBeLessThanOrEqual(8 * 32);
    expect(second.hasPrepared(height, 32)).toBe(false);
    // Every row completes while the timer clock stays frozen.
    const prepared = (await pending)!;
    expect(close).toHaveBeenCalledTimes(2);
    expect(prepared.data).toEqual(expected.data);
    expect(prepared.bounds).toEqual(expected.bounds);
    expect(prepared.data.some(byte => byte !== 0)).toBe(true);
    expect(second.prepare(height, 32)).toBe(prepared);
    expect(await second.prepareAsync(height, { size: 32 })).toBe(prepared);
    const release = prepared.retain!();
    first.dispose(); second.dispose(); cache.clear();
    expect(budget.used).toBe(prepared.data.byteLength);
    release(); release();
    expect(budget.used).toBe(0);
  } finally { first.dispose(); second.dispose(); cache.clear(); }
});

it.each(['abort', 'height', 'cached height', 'load', 'dispose'] as const)('releases unfinished preparation immediately on %s and never commits its stale grid', async reason => {
  vi.useFakeTimers();
  const pinned = build(), frame = pinned.manifest.frames[0]!.id, budget = createPreparationBudget(1024 * 1024);
  const cache = budgetCache(budget);
  const fetcher = frameFetch(frame);
  const source = src({ fetchImpl: fetcher, cache });
  try {
    await source.load({ build: pinned, frame, bounds });
    const cached = reason === 'cached height' ? source.prepare(500, 16) : null;
    const controller = new AbortController(), existing = vi.fn(), close = vi.spyOn(MessagePort.prototype, 'close');
    controller.signal.onabort = existing;
    await expect(source.prepareAsync('surface', { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
    expect(close).not.toHaveBeenCalled();
    const pending = source.prepareAsync('surface', { signal: controller.signal });
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(budget.snapshot()['wind-prepared']).toBe(128 * 128 * 4 + (cached?.data.byteLength ?? 0));
    let replacement: Promise<unknown> | undefined;
    if (reason === 'abort') controller.abort();
    else if (reason === 'height' || reason === 'cached height') replacement = source.prepareAsync(500, { size: 16 });
    else if (reason === 'load') replacement = source.load({ build: pinned, frame, bounds });
    else source.dispose();
    expect(budget.snapshot()['wind-prepared'] ?? 0).toBe(reason === 'height' || reason === 'cached height' ? 16 * 16 * 4 : 0);
    await rejected; await replacement;
    expect(close).toHaveBeenCalledTimes(reason === 'height' ? 4 : 2);
    expect(controller.signal.onabort).toBe(existing);
    expect(existing).toHaveBeenCalledTimes(reason === 'abort' ? 1 : 0);
    expect(source.hasPrepared('surface')).toBe(false);
    source.dispose(); cache.clear();
    expect(budget.used).toBe(0);
  } finally { source.dispose(); cache.clear(); }
});

it('trims historical heights while retaining current fields and borrowed grid leases', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0]!.id, budget = createPreparationBudget(1024 * 1024);
  const cache = budgetCache(budget);
  const fetcher = frameFetch(frame);
  const source = src({ fetchImpl: fetcher, cache });
  try {
    await source.load({ build: pinned, frame, bounds });
    const old = source.prepare('surface', 16)!, release = old.retain!();
    source.field('surface'); source.prepare(500, 16); const current = source.field(500);
    source.prepare(1000, 16); source.field(1000);
    source.trimHeights(500);
    expect(source.hasPrepared(500, 16)).toBe(true);
    expect(source.hasPrepared('surface', 16)).toBe(false);
    expect(source.hasField('surface')).toBe(false);
    expect(source.hasField(1000)).toBe(false);
    expect(source.field(500)).toBe(current);
    expect(budget.snapshot()['wind-prepared']).toBe(2 * 16 * 16 * 4);
    expect(budget.snapshot()['wind-sampler']).toBe(8192 * 17);
    release();
    expect(budget.snapshot()['wind-prepared']).toBe(16 * 16 * 4);
    source.dispose(); cache.clear(); expect(budget.used).toBe(0);
  } finally { source.dispose(); cache.clear(); }
});

it('re-runs a demoted wind request after transient failures spent every retry', async () => {
  const cache = new WindDataCache(), url = 'https://api.test/wind/0';
  const transport = new WindTransport(cache, undefined, { retries: 2, retryMinTimeoutMs: 0 });
  // Capture the demotion reason through setPriority, the path that issues it.
  let demoted: unknown;
  const held = transport.hold(cache.take('https://api.test/held', 16, Date.now() + 60000));
  held.pending = { handles: new Set([{ started: false, cancel: (reason: unknown) => { demoted = reason; } }]), revoke: new Map(), wake: new Set(), entries: [held] } as never;
  transport.setPriority('background');
  held.pending = undefined;
  expect(demoted).toBeInstanceOf(Error);
  const outcomes: unknown[] = [new TypeError('fetch failed'), new TypeError('fetch failed'), demoted, 12];
  const readOnce = vi.spyOn(transport as never as { readOnce: () => Promise<number> }, 'readOnce').mockImplementation(async () => {
    const next = outcomes.shift();
    if (next instanceof Error) throw next;
    return next as number;
  });
  expect(await transport.read(url, 'wind', [], { controller: new AbortController() } as never)).toBe(12);
  expect(readOnce).toHaveBeenCalledTimes(4);
  expect(cache.failureRemaining(url)).toBe(0);
});

it('retries a Safari Load failed map read and ends in a transient numeric error when all attempts fail', async () => {
  const cache = new WindDataCache(), url = 'https://api.test/wind/safari';
  const transport = new WindTransport(cache, undefined, { retries: 2, retryMinTimeoutMs: 0 });
  const entry = transport.hold(cache.take(url, 16, Date.now() + 60000));
  const pending = { controller: new AbortController(), handles: new Set(), revoke: new Map(), wake: new Set<() => void>(), entries: [entry] };
  const readOnce = vi.spyOn(transport as never as { readOnce: () => Promise<number> }, 'readOnce')
    .mockRejectedValueOnce(new TypeError('Load failed'))
    .mockResolvedValueOnce(16);
  expect(await transport.read(url, 'wind', [entry], pending as never)).toBe(16);
  expect(readOnce).toHaveBeenCalledTimes(2);

  readOnce.mockReset().mockRejectedValue(new TypeError('Load failed'));
  const error = await transport.read(url, 'wind', [entry], pending as never).catch((caught: unknown) => caught);
  expect(readOnce).toHaveBeenCalledTimes(3);
  expect(isTransientNumericError(error)).toBe(true);
});

it('cools a failed URL down only for a foreground owner, and a foreground join wakes a parked background fill', async () => {
  const cache = new WindDataCache(), url = 'https://api.test/wind/1';
  const background = new WindTransport(cache, undefined, { retries: 0, retryMinTimeoutMs: 0 }, 'background');
  const foreground = new WindTransport(cache, undefined, { retries: 0, retryMinTimeoutMs: 0 });
  vi.spyOn(background as never as { readOnce: () => Promise<number> }, 'readOnce').mockRejectedValue(new TypeError('fetch failed'));
  const entry = background.hold(cache.take(url, 16, Date.now() + 60000, false));
  const pending = { controller: new AbortController(), handles: new Set(), revoke: new Map(), wake: new Set<() => void>(), entries: [entry] };
  await expect(background.read(url, 'wind', [], pending as never)).rejects.toThrow();
  expect(cache.failureRemaining(url)).toBe(0);
  foreground.hold(entry);
  await expect(background.read(url, 'wind', [], pending as never)).rejects.toThrow();
  expect(cache.failureRemaining(url)).toBeGreaterThan(0);
  const wake = vi.fn();
  pending.wake.add(wake);
  const waiting = foreground.wait({ ...pending, promise: Promise.resolve(16) } as never, new AbortController().signal);
  expect(wake).toHaveBeenCalledOnce();
  expect(await waiting).toBe(16);
});

it('keeps the grid on screen and the height just left when warm grids fill the store', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id, signal = new AbortController().signal;
  const source = src({ fetchImpl: frameFetch(frame) });
  expect(await source.load({ build: pinned, frame, bounds: [0, 0, 1, 1] })).toBe('ready');
  // The overlay retains the grid on screen; warming fills the selected hour's five slots.
  const first = source.prepare(500)!;
  let shown = first.retain!();
  for (const height of [750, 250, 'lift', 'surface'] as const) await source.warmHeight(height, signal);
  expect([500, 750, 250, 'lift', 'surface'].every(height => source.hasPrepared(height as 500))).toBe(true);
  // Switch to 750 m, then warm its neighbours: 500 m is touched again, so the oldest other grid goes.
  const next = source.prepare(750)!.retain!(); shown(); shown = next;
  source.keepHeights([1000, 500, 'lift', 'surface']);
  for (const height of [1000, 500, 'lift', 'surface'] as const) await source.warmHeight(height, signal);
  expect(source.hasPrepared(750)).toBe(true);
  expect(source.hasPrepared(1000)).toBe(true);
  // The height just left was kept, not prepared again.
  expect(source.prepare(500)!.serial).toBe(first.serial);
  expect(source.hasPrepared(250)).toBe(false);
  // A background hour keeps four.
  source.setPriority('background');
  await source.warmHeight(2000, signal);
  expect([750, 500, 1000, 'lift', 'surface', 2000].filter(height => source.hasPrepared(height as 500))).toHaveLength(4);
  expect(source.hasPrepared(750)).toBe(true);
  shown();
});

it('feathers core-box detail smoothly into cached overview for map rendering without altering numeric sample()', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const grid = { kind: 'regular-latlon' as const, width: 144, height: 128, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
  for (const surface of pinned.manifest.surfaces) surface.grid = grid;
  pinned.manifest.descriptors.bounds = [0, 0, 143, 80];
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = overviewLevels(grid, [2, 4, 8]);
  const detailColumn = { surface: { u: 10, v: 4 }, levels: [{ height: 100, wind: { u: 12, v: 6 } }, { height: 1000, wind: { u: 14, v: 8 } }] };
  const detailWind = encodeWindColumns(Array.from({ length: 256 }, () => detailColumn));
  const detailFine = fineTile(100, 550);
  const overviewTile = scratchTile(() => [2, -4, STATUS_VALID]);
  const fetcher = fakeFetch(path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    if (path.includes('/overview-')) return overviewReply(path, grid, () => overviewTile);
    return reply(path.includes('/wind/') ? detailWind : detailFine);
  });
  const cache = new WindDataCache();
  // Seed the shared cache via an overview load first (as when zooming in or upgrading from overview).
  const overviewSource = src({ fetchImpl: fetcher, cache });
  expect(await overviewSource.load({ build: pinned, frame, bounds: [-180, -10, 180, 80], overview: true })).toBe('ready');
  expect(overviewSource.isOverview).toBe(true);
  overviewSource.dispose();
  fetcher.mockClear();

  // Load a view whose padded bounds exceed detail budget while the core box fits in detail.
  const core: [number, number, number, number] = [10, 10, 20, 20];
  const source = src({ fetchImpl: fetcher, cache });
  expect(await source.load({ build: pinned, frame, bounds: [-180, -10, 180, 80], core })).toBe('ready');
  expect(source.isOverview).toBe(false);
  expect(source.admitted).toEqual(core);
  // Zero extra overview network requests are issued when core detail is admitted.
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('/overview-'))).toBe(false);

  const field = source.field('surface');
  const peeks = vi.spyOn(cache, 'peekReady');
  // Core interior (beyond the 10% feather band) stays pure detail for both field() and sample().
  expect(field.sample(15, 15)).toEqual({ status: STATUS_VALID, u: 10, v: 4 });
  expect(source.sample(15, 15, 'surface')).toEqual({ status: 'valid', u: 10, v: 4 });

  expect(peeks).not.toHaveBeenCalled();

  // Traverse across the east core seam from interior (lon 18.5) through feather band (19..20) into overview (20.5).
  const eastLons = [18.5, 19.0, 19.25, 19.5, 19.75, 20.0, 20.25, 20.5];
  const eastU = eastLons.map(lon => field.sample(15, lon).u!);
  const eastV = eastLons.map(lon => field.sample(15, lon).v!);
  expect(peeks).toHaveBeenCalled();
  peeks.mockRestore();
  expect(eastU[0]).toBeCloseTo(10, 4);
  expect(eastU[1]).toBeCloseTo(10, 4);
  expect(eastU[3]).toBeCloseTo(6, 4); // midpoint of smoothstep feather: 0.5 * 10 + 0.5 * 2
  expect(eastV[3]).toBeCloseTo(0, 4); // 0.5 * 4 + 0.5 * (-4)
  expect(eastU[5]).toBeCloseTo(2, 4); // exact match with overview right on the core edge
  expect(eastU[6]).toBeCloseTo(2, 4); // seamless overview outside core
  expect(eastU[7]).toBeCloseTo(2, 4);
  // Strictly non-increasing across the seam with zero step discontinuity across the boundary (19.75 -> 20.0 -> 20.25).
  for (let i = 1; i < eastU.length; i++) {
    expect(eastU[i]).toBeLessThanOrEqual(eastU[i - 1]! + 1e-6);
    expect(eastV[i]).toBeLessThanOrEqual(eastV[i - 1]! + 1e-6);
  }
  expect(Math.abs(eastU[5]! - eastU[4]!)).toBeLessThan(2);
  expect(Math.abs(eastU[6]! - eastU[5]!)).toBeLessThan(1e-5);

  // Verify the other three seams (west, south, north) also feather smoothly to overview at the core edges.
  expect(field.sample(15, 10.5).u!).toBeCloseTo(6, 4);
  expect(field.sample(15, 10.0).u!).toBeCloseTo(2, 4);
  expect(field.sample(15, 9.5).u!).toBeCloseTo(2, 4);
  expect(field.sample(10.5, 15).u!).toBeCloseTo(6, 4);
  expect(field.sample(10.0, 15).u!).toBeCloseTo(2, 4);
  expect(field.sample(19.5, 15).u!).toBeCloseTo(6, 4);
  expect(field.sample(20.0, 15).u!).toBeCloseTo(2, 4);

  // Guardrail: numeric point/launch/route sampling via sample() is NEVER altered inside the feather band or at the edge.
  for (const [lat, lon] of [[15, 19.25], [15, 19.5], [15, 19.75], [15, 20.0], [15, 10.5], [10.5, 15], [19.5, 15]] as const) {
    expect(source.sample(lat, lon, 'surface')).toEqual({ status: 'valid', u: 10, v: 4 });
  }
  expect(source.sample(15, 20.5, 'surface')).toEqual({ status: 'outside', u: null, v: null });

  // Prepared particle grid (sync and async) carries the same smooth feathering at edges and pure detail in the interior.
  const prepared = source.prepare('surface', 64)!;
  const decodeU = (row: number, col: number) => (prepared.data[(row * 64 + col) * 4]! - 128) / 127 * 100;
  const centerU = decodeU(32, 32);
  const midFeatherU = decodeU(32, 60);
  const edgeU = decodeU(32, 63);
  expect(centerU).toBeCloseTo(10, 0);
  expect(midFeatherU).toBeGreaterThan(edgeU);
  expect(midFeatherU).toBeLessThan(centerU);
  expect(edgeU).toBeCloseTo(2, 0);
  // Adjacent texels across the feather band never jump by a full step (8 m/s).
  for (let col = 55; col < 63; col++) {
    expect(decodeU(32, col + 1)).toBeLessThanOrEqual(decodeU(32, col) + 0.01);
    expect(decodeU(32, col) - decodeU(32, col + 1)).toBeLessThan(2.5);
  }
  // Uncached overview height (e.g. non-overview AGL 450 m) falls back cleanly to pure detail in both field() and sample().
  expect(source.field(450).sample(15, 19.5)).toEqual({ status: STATUS_VALID, u: 13, v: 7 });
  expect(source.sample(15, 19.5, 450)).toEqual({ status: 'valid', u: 13, v: 7 });
});

it('feathers top of lift with surface wind where neither detail nor cached overview has lift', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const grid = { kind: 'regular-latlon' as const, width: 144, height: 128, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
  for (const surface of pinned.manifest.surfaces) surface.grid = grid;
  pinned.manifest.descriptors.bounds = [0, 0, 143, 80];
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = overviewLevels(grid, [2, 4, 8]);
  const detailWind = encodeWindColumns(Array.from({ length: 256 }, () => ({ surface: { u: 10, v: 4 }, levels: [{ height: 100, wind: { u: 12, v: 6 } }, { height: 1000, wind: { u: 14, v: 8 } }] })));
  const detailFine = new Uint8Array(64 * 64 * WIND_FINE_CELL_BYTES), cells = new DataView(detailFine.buffer);
  for (let i = 0; i < 64 * 64; i++) setFine(cells, i * WIND_FINE_CELL_BYTES, 100, 100, 16, STATUS_NO_LIFT);
  const overviewTile = scratchTile(mode => mode === WIND_LIFT_MODE ? [0, 0, STATUS_NO_LIFT] : [2, -4]);
  const fetcher = fakeFetch(path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    if (path.includes('/overview-')) return overviewReply(path, grid, () => overviewTile);
    return reply(path.includes('/wind/') ? detailWind : planes(detailFine));
  });
  const cache = new WindDataCache(), overviewSource = src({ fetchImpl: fetcher, cache });
  expect(await overviewSource.load({ build: pinned, frame, bounds: [-180, -10, 180, 80], overview: true, height: 'lift' })).toBe('ready');
  overviewSource.dispose();
  const source = src({ fetchImpl: fetcher, cache });
  try {
    expect(await source.load({ build: pinned, frame, bounds: [-180, -10, 180, 80], core: [10, 10, 20, 20], height: 'lift' })).toBe('ready');
    expect(source.isOverview).toBe(false);
    const field = source.field('lift');
    // Detail inside the core, overview surface outside it, and no blend between them.
    expect(source.sample(15, 15, 'lift')).toEqual({ status: 'valid', u: 10, v: 4, surface: true });
    expect(field.sample(15, 19.5)).toEqual({ status: STATUS_VALID, u: 10, v: 4 });
    expect(field.sample(15, 25)).toEqual({ status: STATUS_VALID, u: 2, v: -4 });
  } finally { source.dispose(); cache.clear(); }
});

it('feathers an antimeridian-crossing core box smoothly without altering numeric sample()', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const grid = { kind: 'regular-latlon' as const, width: 360, height: 128, lon0: -180, lat0: -64, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: true };
  for (const surface of pinned.manifest.surfaces) surface.grid = grid;
  pinned.manifest.descriptors.bounds = [-180, -64, 180, 63];
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = overviewLevels(grid, [2, 4, 8]);
  const detailWind = encodeWindColumns(Array.from({ length: 256 }, () => ({ surface: { u: 12, v: 0 }, levels: [{ height: 100, wind: { u: 12, v: 0 } }, { height: 1000, wind: { u: 12, v: 0 } }] })));
  const detailFine = fineTile(100, 550);
  const overviewTile = scratchTile(() => [4, 0, STATUS_VALID]);
  const fetcher = fakeFetch(path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    if (path.includes('/overview-')) return overviewReply(path, grid, () => overviewTile);
    return reply(path.includes('/wind/') ? detailWind : detailFine);
  });
  const cache = new WindDataCache();
  const overviewSource = src({ fetchImpl: fetcher, cache });
  expect(await overviewSource.load({ build: pinned, frame, bounds: [-180, -20, 180, 20], overview: true })).toBe('ready');
  overviewSource.dispose();

  const core: [number, number, number, number] = [175, -5, -175, 5];
  const source = src({ fetchImpl: fetcher, cache });
  expect(await source.load({ build: pinned, frame, bounds: [-180, -20, 180, 20], core })).toBe('ready');
  expect(source.admitted).toEqual(core);
  const field = source.field('surface');
  // Center right on the antimeridian (180°) is pure interior detail (12).
  expect(field.sample(0, 179.9).u!).toBeCloseTo(12, 4);
  expect(field.sample(0, -179.9).u!).toBeCloseTo(12, 4);
  // Feather band near east edge (-175°) and west edge (175°) blends smoothly to overview (4).
  expect(field.sample(0, -175.5).u!).toBeCloseTo(8, 4);
  expect(field.sample(0, -175.0).u!).toBeCloseTo(4, 4);
  expect(field.sample(0, -174.5).u!).toBeCloseTo(4, 4);
  expect(field.sample(0, 175.5).u!).toBeCloseTo(8, 4);
  expect(field.sample(0, 175.0).u!).toBeCloseTo(4, 4);
  // Numeric sample() remains pure detail in the feather band and outside beyond core.
  expect(source.sample(0, -175.5, 'surface')).toEqual({ status: 'valid', u: 12, v: 0 });
  expect(source.sample(0, 175.5, 'surface')).toEqual({ status: 'valid', u: 12, v: 0 });
  expect(source.sample(0, -174.5, 'surface')).toEqual({ status: 'outside', u: null, v: null });
});

it('does not retain or serve evicted/cleared seam overview chunks and picks up later-cached heights', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const grid = { kind: 'regular-latlon' as const, width: 144, height: 128, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
  for (const surface of pinned.manifest.surfaces) surface.grid = grid;
  pinned.manifest.descriptors.bounds = [0, 0, 143, 80];
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = overviewLevels(grid, [2, 4, 8]);
  const detailColumn = { surface: { u: 10, v: 4 }, levels: [{ height: 100, wind: { u: 12, v: 6 } }, { height: 1000, wind: { u: 14, v: 8 } }] };
  const detailWind = encodeWindColumns(Array.from({ length: 256 }, () => detailColumn));
  const detailFine = fineTile(100, 550);
  const overviewTile = scratchTile(() => [2, -4, STATUS_VALID]);
  const fetcher = fakeFetch(path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    if (path.includes('/overview-')) return overviewReply(path, grid, () => overviewTile);
    return reply(path.includes('/wind/') ? detailWind : detailFine);
  });
  const cache = new WindDataCache();
  const core: [number, number, number, number] = [10, 10, 20, 20];
  // Load core detail BEFORE any overview is cached: field() serves pure detail and records no permanent null miss.
  const source = src({ fetchImpl: fetcher, cache });
  expect(await source.load({ build: pinned, frame, bounds: [-180, -10, 180, 80], core })).toBe('ready');
  const detailBytes = cache.allocatedBytes;
  const surfaceField = source.field('surface');
  expect(surfaceField.sample(15, 19.5)).toEqual({ status: STATUS_VALID, u: 10, v: 4 });
  expect(surfaceField.sample(15, 20.5).status).toBe(STATUS_OUTSIDE);

  // Later caching overview chunks is immediately picked up by the existing field() sampler and prepare().
  const lateOverview = src({ fetchImpl: fetcher, cache });
  expect(await lateOverview.load({ build: pinned, frame, bounds: [-180, -10, 180, 80], overview: true })).toBe('ready');
  lateOverview.dispose();
  expect(cache.allocatedBytes).toBeGreaterThan(detailBytes);
  expect(surfaceField.sample(15, 19.5).u!).toBeCloseTo(6, 4);
  expect(surfaceField.sample(15, 20.5).u!).toBeCloseTo(2, 4);

  // Evicting unreferenced overview entries frees all overview bytes and immediately stops serving them.
  const freed = cache.evictUnreferenced();
  expect(freed).toBeGreaterThan(0);
  expect(cache.allocatedBytes).toBe(detailBytes);
  expect(surfaceField.sample(15, 19.5)).toEqual({ status: STATUS_VALID, u: 10, v: 4 });
  expect(surfaceField.sample(15, 20.5).status).toBe(STATUS_OUTSIDE);
  const preparedAfterEvict = source.prepare('surface', 32)!;
  const edgeU = (preparedAfterEvict.data[(16 * 32 + 31) * 4]! - 128) / 127 * 100;
  expect(edgeU).toBeCloseTo(10, 0);

  // Re-seeding overview and calling cache.clear() also stops serving cleared overview entries immediately.
  const secondOverview = src({ fetchImpl: fetcher, cache });
  expect(await secondOverview.load({ build: pinned, frame, bounds: [-180, -10, 180, 80], overview: true })).toBe('ready');
  secondOverview.dispose();
  expect(surfaceField.sample(15, 19.5).u!).toBeCloseTo(6, 4);
  cache.clear();
  expect(surfaceField.sample(15, 19.5)).toEqual({ status: STATUS_VALID, u: 10, v: 4 });
  expect(surfaceField.sample(15, 20.5).status).toBe(STATUS_OUTSIDE);
});

it('samples constant-MSL detail wind, masks below-DEM terrain as no-lift, exposes groundAt, and isolates agl/msl slots', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  // Terrain is 400 m MSL; column has surface (10 m AGL -> 410 m MSL) u=2, 500 m MSL u=5, 1400 m MSL u=14.
  const mslCol = { surface: { u: 2, v: 0 }, levels: [{ height: 500, wind: { u: 5, v: 0 } }, { height: 1400, wind: { u: 14, v: 0 } }] };
  const detailWind = encodeWindColumns(Array.from({ length: 256 }, (_, idx) => idx % 16 < 2 && Math.floor(idx / 16) < 2 ? mslCol : null));
  const rawFine = new Uint8Array(64 * 64 * WIND_FINE_CELL_BYTES), fView = new DataView(rawFine.buffer);
  for (let i = 0; i < 64 * 64; i++) {
    const inside = i % 64 < 2 && Math.floor(i / 64) < 2;
    if (inside) setFine(fView, i * WIND_FINE_CELL_BYTES, 400, 1400);
    else setFine(fView, i * WIND_FINE_CELL_BYTES, 0, 0, STATUS_OUTSIDE, STATUS_OUTSIDE);
  }
  const detailFine = planes(rawFine);
  const meta = JSON.stringify({
    version: 6, frame, levels: 2, tileSize: 16, fineTileSize: 64,
    wind: [{ sha256: 'a'.repeat(64), bytes: detailWind.length, indexSha256: 'b'.repeat(64), count: 1 }],
    fine: [{ sha256: 'c'.repeat(64), bytes: detailFine.length, indexSha256: 'd'.repeat(64), count: 1 }],
    lift: liftLevels({ width: 2, height: 2 })
  });
  const source = src({ fetchImpl: fakeFetch(url => url.endsWith(`/data/${frame}`) ? jsonResponse(meta) : reply(url.includes('/wind/') ? detailWind : detailFine)) });
  expect(await source.load({ build: pinned, frame, bounds: [...bounds], height: 1000, reference: 'msl' })).toBe('ready');
  expect(source.groundAt(0.5, 0.5)).toBeCloseTo(400, 3);

  // Below or equal to 400 m DEM terrain -> 'no-lift' (below terrain).
  expect(source.sample(0.5, 0.5, 250, 'msl')).toEqual({ status: 'no-lift', u: null, v: null });
  expect(source.sample(0.5, 0.5, 400, 'msl')).toEqual({ status: 'no-lift', u: null, v: null });
  // Coarse-model valley / sub-anchor gap (450 m > 400 m fine DEM, below 500 m first NWP level): MSL reports 'no-lift'
  // (matching v6 overview "Below terrain"), while 50 m AGL (450 m target) keeps 'unavailable'.
  expect(source.sample(0.5, 0.5, 450, 'msl')).toEqual({ status: 'no-lift', u: null, v: null });
  expect(source.sample(0.5, 0.5, 50, 'agl')).toEqual({ status: 'unavailable', u: null, v: null });

  // 1000 m MSL samples constant 1000 m MSL directly (linear between 500->5 and 1400->14: 10 m/s),
  // whereas 1000 m AGL samples 400 + 1000 = 1400 m MSL (u = 14 m/s).
  expect(source.sample(0.5, 0.5, 1000, 'msl').u!).toBeCloseTo(10, 4);
  expect(source.sample(0.5, 0.5, 1000, 'agl').u!).toBeCloseTo(14, 4);

  // `prepare` and `field` keep `'agl:1000'` and `'msl:1000'` in distinct slots without colliding.
  const prepMsl = source.prepare(1000, 8, 'msl')!;
  const prepAgl = source.prepare(1000, 8, 'agl')!;
  expect(prepMsl.height).toBe(1000);
  expect(prepAgl.height).toBe(1000);
  expect(prepMsl.key).not.toBe(prepAgl.key);
  expect(source.hasPrepared(1000, 8, 'msl')).toBe(true);
  expect(source.hasPrepared(1000, 8, 'agl')).toBe(true);
  expect(source.field(1000, 'msl').sample(0.5, 0.5).u!).toBeCloseTo(10, 4);
  expect(source.field(1000, 'agl').sample(0.5, 0.5).u!).toBeCloseTo(14, 4);

  // `trimHeights(1000, undefined, 'msl')` trims `'agl:1000'` while retaining `'msl:1000'`.
  source.trimHeights(1000, undefined, 'msl');
  expect(source.hasPrepared(1000, 8, 'msl')).toBe(true);
  expect(source.hasPrepared(1000, 8, 'agl')).toBe(false);
});

it.each(['shared', 'device', 'per-frame', 'missing', 'other-build'])('uses only compatible overview terrain across hours (%s)', async scope => {
  const pinned = build(), [first, next] = pinned.manifest.frames, cache = new WindDataCache();
  pinned.manifest.mapData = { sha256: 'c'.repeat(64), bytes: 1024 };
  const grid = pinned.manifest.surfaces[0].grid;
  const metadata = JSON.parse(descriptor(first.id));
  metadata.overview = overviewLevels(grid, [2]);
  metadata.fields = [{
    layer: OVERVIEW_TERRAIN_FIELD, scale: 1, offset: OVERVIEW_TERRAIN_ENCODING.offset,
    levels: [{ stride: 1 }], shards: [{ ...shard, count: 1, bytes: FIELD_CHUNK_BYTES }]
  }];
  const paths: string[] = [];
  const fetchImpl = fakeFetch(path => {
    if (path.endsWith('/data-layout')) return scope === 'per-frame'
      ? new Response(null, { status: 404 }) : jsonResponse(JSON.stringify(windFrameLayout(metadata)));
    const initial = path.includes('/data/' + first.id + '/');
    if (path.includes('/overview-')) return overviewReply(path, grid, () => scratchTile(() => [initial ? 1 : 2, 0]));
    if (!path.includes(OVERVIEW_TERRAIN_FIELD)) return jsonResponse({ ...metadata, frame: path.split('/').at(-1) });
    paths.push(path);
    if (scope === 'missing' && initial) return new Response(null, { status: 404 });
    const data = new Uint8Array(FIELD_CHUNK_BYTES), view = new DataView(data.buffer);
    for (let i = 0; i < data.length; i += FIELD_CELL_BYTES) view.setUint16(i, OVERVIEW_TERRAIN_ENCODING.offset + (initial ? 100 : 200), true);
    return reply(toBytePlanes(data, FIELD_CELL_BYTES));
  });
  for (const { id } of [first, next]) {
    if (scope === 'other-build' && id === next.id) pinned.manifest.buildId += '-next';
    const source = src({ cache, priority: 'background', fetchImpl, coalesceSpans: true, packRows: true });
    expect(await source.load({ build: { ...pinned, fromDevice: scope === 'device' }, frame: id, bounds, overview: true })).toBe('ready');
    expect(source.sample(0, 0, 'surface')).toMatchObject({ u: id === first.id ? 1 : 2 });
    if (scope === 'missing' && id === first.id) await expect(source.warmTerrain()).rejects.toThrow('Numeric chunk missing');
    else {
      await source.warmTerrain();
      expect(source.groundAt(0, 0)).toBe(id === first.id || scope === 'shared' ? 100 : 200);
    }
    source.dispose();
  }
  const requested = scope === 'shared' ? [first] : [first, next];
  expect(paths.map(path => new URL(path).pathname.split('/').at(-3))).toEqual(requested.map(frame => frame.id));
});

it('loads and prepares 24-mode MSL overview wind directly, warms overview terrain, and releases its lease on trim', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  (pinned.manifest as unknown as { mapData: { bytes: number; sha256: string } }).mapData = { bytes: 128, sha256: 'a'.repeat(64) };
  const grid = { kind: 'regular-latlon' as const, width: 32, height: 32, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
  for (const surface of pinned.manifest.surfaces) surface.grid = grid;
  pinned.manifest.descriptors.bounds = [0, 0, 31, 31];

  const strides = fieldStrides(grid);
  const terrainField = {
    layer: OVERVIEW_TERRAIN_FIELD,
    scale: OVERVIEW_TERRAIN_ENCODING.scale,
    offset: OVERVIEW_TERRAIN_ENCODING.offset,
    levels: strides.map(stride => ({ stride })),
    shards: [{ ...shard, count: strides.length, bytes: strides.length * FIELD_CHUNK_BYTES }]
  };
  const terrainCells = new Uint8Array(FIELD_CHUNK_BYTES), tView = new DataView(terrainCells.buffer);
  const stored1000 = Math.round(1000 * OVERVIEW_TERRAIN_ENCODING.scale) + OVERVIEW_TERRAIN_ENCODING.offset;
  for (let i = 0; i < FIELD_TILE_SIZE ** 2; i++) {
    tView.setUint16(i * FIELD_CELL_BYTES, stored1000, true);
    tView.setUint8(i * FIELD_CELL_BYTES + 2, STATUS_VALID);
  }
  const terrainChunk = toBytePlanes(terrainCells, FIELD_CELL_BYTES);

  // Modes 12..23 carry WIND_MSL_HEIGHTS directly (`u = mode`), and `warmTerrain()` enables `groundAt`.
  const v6Meta = JSON.parse(descriptor(frame));
  v6Meta.overview = [stubLevel(2)];
  v6Meta.fields = [terrainField];
  const v6Chunk = (mode: number) => {
    const u = new Float32Array(1024).fill(mode), v = new Float32Array(1024).fill(0), st = new Uint8Array(1024).fill(STATUS_VALID);
    return encodeOverviewMode(u, v, st);
  };
  const v6Fetch = fakeFetch(path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, v6Meta));
    const ov = /\/overview-(\d+)\/(\d+)(?:-(\d+))?$/.exec(path);
    if (ov) {
      const tiles = windOverviewLayout(grid, Number(ov[1])).tiles;
      const lo = Number(ov[2]), hi = Number(ov[3] ?? ov[2]);
      const out = new Uint8Array((hi - lo + 1) * WIND_OVERVIEW_CHUNK_BYTES);
      for (let id = lo; id <= hi; id++) out.set(v6Chunk(Math.floor(id / tiles)), (id - lo) * WIND_OVERVIEW_CHUNK_BYTES);
      return reply(out);
    }
    const tf = new RegExp(`/field-${OVERVIEW_TERRAIN_FIELD}/(\\d+)(?:-(\\d+))?$`).exec(path);
    if (tf) {
      const lo = Number(tf[1]), hi = Number(tf[2] ?? tf[1]);
      const out = new Uint8Array((hi - lo + 1) * terrainChunk.length);
      for (let i = 0; i <= hi - lo; i++) out.set(terrainChunk, i * terrainChunk.length);
      return reply(out);
    }
    return new Response(null, { status: 404 });
  });
  const budget = createPreparationBudget(32 * 1024 * 1024);
  const v6Cache = budgetCache(budget);
  const v6Source = src({ fetchImpl: v6Fetch, cache: v6Cache, budget });
  expect(WIND_MSL_HEIGHTS.at(-1)).toBe(5500);
  expect(WIND_OVERVIEW_MODES).toBe(24);
  expect(await v6Source.load({ build: pinned, frame, bounds: [0, 0, 30, 30], overview: true, height: 5500, reference: 'msl' })).toBe('ready');
  expect(v6Source.isOverview).toBe(true);
  expect(v6Source.groundAt(10, 10)).toBeNull();
  await v6Source.warmTerrain();
  expect(v6Source.groundAt(10, 10)).toBeCloseTo(1000, 1);
  expect(v6Source.hasHeight(5500, 'msl')).toBe(true);
  expect(v6Source.sample(10, 10, 5500, 'msl')).toEqual({ status: 'valid', u: 23, v: 0 });
  const v6Grid = await v6Source.prepareAsync(3500, { reference: 'msl', size: 16 });
  expect(v6Grid?.height).toBe(3500);
  expect(v6Source.sample(10, 10, 3500, 'msl')).toEqual({ status: 'valid', u: 21, v: 0 });

  // Retain 750 m AGL alongside 3500 m MSL when trimming overview modes, and drop overview terrain when keepTerrain = false!
  await v6Source.loadHeight(750, undefined, false, 'agl');
  expect(v6Source.hasHeight(750, 'agl')).toBe(true);
  v6Source.trimHeights(3500, 750, 'msl', 'agl');
  expect(v6Source.hasHeight(3500, 'msl')).toBe(true);
  expect(v6Source.hasHeight(750, 'agl')).toBe(true);
  expect(v6Source.hasHeight(5500, 'msl')).toBe(false);
  expect(v6Source.groundAt(10, 10)).toBeNull();

  v6Source.dispose();
  v6Cache.evictUnreferenced();
  expect(v6Cache.allocatedBytes).toBe(0);
  expect(budget.used).toBe(0);
});

it('preserves fine-DEM below-terrain masks in the core-narrowed feather band instead of bleeding coarse overview wind through ridges', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const grid = { kind: 'regular-latlon' as const, width: 144, height: 128, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
  for (const surface of pinned.manifest.surfaces) surface.grid = grid;
  pinned.manifest.descriptors.bounds = [0, 0, 143, 80];
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = [stubLevel(2), stubLevel(4), stubLevel(8)];
  const detailWind = encodeWindColumns(Array.from({ length: 256 }, () => ({ surface: { u: 8, v: 0 }, levels: [{ height: 2300, wind: { u: 10, v: 0 } }, { height: 3000, wind: { u: 15, v: 0 } }] })));
  // Fine DEM ridge at 2,200 m MSL, while coarse overview cell has open-air valid wind u = 12 m/s at 1,500 m MSL (mode 16).
  const detailFine = fineTile(2200, 3000);
  const v6Chunk = () => encodeOverviewMode(new Float32Array(1024).fill(12), new Float32Array(1024).fill(0), new Uint8Array(1024).fill(STATUS_VALID));
  const fetcher = fakeFetch(path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    const ov = /\/overview-(\d+)\/(\d+)(?:-(\d+))?$/.exec(path);
    if (ov) {
      const lo = Number(ov[2]), hi = Number(ov[3] ?? ov[2]);
      const out = new Uint8Array((hi - lo + 1) * WIND_OVERVIEW_CHUNK_BYTES);
      for (let id = lo; id <= hi; id++) out.set(v6Chunk(), (id - lo) * WIND_OVERVIEW_CHUNK_BYTES);
      return reply(out);
    }
    return reply(path.includes('/wind/') ? detailWind : detailFine);
  });
  const cache = new WindDataCache();
  const seed = src({ fetchImpl: fetcher, cache });
  expect(await seed.load({ build: pinned, frame, bounds: [0, 0, 140, 80], overview: true, height: 1500, reference: 'msl' })).toBe('ready');
  seed.dispose();

  const source = src({ fetchImpl: fetcher, cache });
  expect(await source.load({ build: pinned, frame, bounds: [0, 0, 140, 80], core: [10, 10, 20, 20], height: 1500, reference: 'msl' })).toBe('ready');
  // Point (15, 19.5) is inside the outer 10% feather band (`0 < weight < 1`), and (15, 20) is at `weight = 0`:
  // both are inside the 2,200 m fine-DEM ridge at 1,500 m MSL, so `field(1500, 'msl')` MUST return STATUS_NO_LIFT!
  const mslField = source.field(1500, 'msl');
  expect(mslField.sample(15, 19.5)).toEqual({ status: STATUS_NO_LIFT, u: null, v: null });
  expect(mslField.sample(15, 20)).toEqual({ status: STATUS_NO_LIFT, u: null, v: null });
  // Above the ridge at 2,500 m MSL, feathering blends smoothly as usual once overview is cached.
  const seedHigh = src({ fetchImpl: fetcher, cache });
  expect(await seedHigh.load({ build: pinned, frame, bounds: [0, 0, 140, 80], overview: true, height: 2500, reference: 'msl' })).toBe('ready');
  seedHigh.dispose();
  expect(source.field(2500, 'msl').sample(15, 19.5).status).toBe(STATUS_VALID);
});

it('time-slices projected foreground overview preparation and matches sample() byte-for-byte', async () => {
  const pinned = build(), frame = pinned.manifest.frames[0].id;
  const grid = { kind: 'lambert-conformal' as const, width: 64, height: 64, earthRadiusM: 6_370_000,
    centralMeridianDeg: 44.5, latitudeOfOriginDeg: 40.2, standardParallel1Deg: 38.5, standardParallel2Deg: 41.8,
    x0M: -96_000, y0M: -96_000, dxM: 3000, dyM: 3000, wrapLongitude: false as const };
  pinned.manifest.descriptors.bounds = [42.5, 38.8, 46.5, 41.6];
  for (const surface of pinned.manifest.surfaces) surface.grid = grid;
  const metadata = JSON.parse(descriptor(frame));
  metadata.overview = [stubLevel(2)];
  const uVals = Float32Array.from({ length: 1024 }, (_, i) => -10 + (i % 32) * 0.7);
  const vVals = Float32Array.from({ length: 1024 }, (_, i) => -8 + Math.floor(i / 32) * 0.6);
  const stVals = Uint8Array.from({ length: 1024 }, (_, i) => i % 17 === 0 ? STATUS_NO_LIFT : STATUS_VALID);
  const ovChunk = encodeOverviewMode(uVals, vVals, stVals);
  const fetcher = fakeFetch(path => {
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(layoutDescriptor(pinned, metadata));
    if (path.includes('/overview-')) return reply(ovChunk);
    return reply(fine);
  });
  const cache = new WindDataCache();
  const source = src({ fetchImpl: fetcher, cache, priority: 'foreground' });
  try {
    expect(await source.load({ build: pinned, frame, bounds: [43.2, 39.4, 45.8, 41.0], overview: true })).toBe('ready');
    const pending = source.prepareAsync('surface', { size: 32 });
    // Foreground projected overview yields between row batches rather than blocking synchronously.
    expect(source.hasPrepared('surface', 32)).toBe(false);
    const prepared = (await pending)!;
    expect(prepared.data.some(b => b !== 0)).toBe(true);
    // Every pixel matches direct sample() byte-for-byte.
    const [west, south, east, north] = prepared.bounds;
    const expected = new Uint8Array(32 * 32 * 4);
    for (let y = 0; y < 32; y++) {
      const lat = south + (north - south) * (y + 0.5) / 32;
      for (let x = 0; x < 32; x++) {
        const s = source.sample(lat, west + (east - west) * (x + 0.5) / 32, 'surface');
        if (s.status !== 'valid' || s.u === null || s.v === null) continue;
        const off = (y * 32 + x) * 4;
        expected[off] = encodeWindByte(s.u); expected[off + 1] = encodeWindByte(s.v); expected[off + 3] = 255;
      }
    }
    expect(prepared.data).toEqual(expected);
  } finally { source.dispose(); cache.clear(); }
});
