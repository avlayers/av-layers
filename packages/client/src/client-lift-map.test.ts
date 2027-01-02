import { waitFor } from '~tests/wait-for.js';
import { expect, it, vi } from 'vitest';
import type { Grid } from '@av/contracts/geometry';
import { STATUS_OUTSIDE, STATUS_VALID } from '@av/contracts/layers';
import { FINE_CELL, LIFT_OVERVIEW_CELL_BYTES, WIND_FINE_CELL_BYTES, decodeLift, decodeTileMask, encodeLift, encodeTileMask, liftOverviewLayout, liftOverviewStrides, toBytePlanes, windFrameLayout, windLayout, type WindFrame } from '@av/contracts/wind-data';
import { seriesPlaneBytes, transposeSeriesWindow } from '@av/contracts/wind-series';
import { encodeWindColumns } from '@av/records/wind';
import { fixtureBuild } from '~tests/forecast-fixture.ts';
import { LiftMapSource } from './client-lift-map.ts';
import { MOSAIC_VIEW_MAX_BYTES as LIFT_VIEW_MAX_BYTES, fineCellMetres, selectLiftStride } from './client-numeric-mosaic.ts';
import { createPreparationBudget } from './client-preparation-budget.ts';
import { prefetchWindFrame } from './client-wind-descriptor.ts';
import { WindCapacityError, WindDataCache, WindDataSource } from './client-wind.ts';
import { resetSeriesWarmCache, warmSeriesWindow } from './client-wind-series.ts';
import { bytesResponse, deferred, jsonResponse } from '~tests/client-fetch.ts';


const regional: Grid = { kind: 'regular-latlon', width: 512, height: 256, lon0: 0, lat0: 0, dx: 0.25, dy: 0.25, earthRadiusM: 6371000, wrapLongitude: false };
const global: Grid = { kind: 'regular-latlon', width: 512, height: 256, lon0: -180, lat0: 90, dx: 360 / 512, dy: -180 / 256, earthRadiusM: 6371000, wrapLongitude: true };

/** Fine cell (x, y): MSL 100 + x, AGL 50 + y. Level node (X, Y) of stride s: MSL 1000 s + X, AGL 1000 s + Y. */
function mapData(fine: Grid, options: { fineTiles?: number[]; version?: number; halo?: number } = {}) {
  const pinned = fixtureBuild();
  pinned.expiresAtMs = Date.now() + 60_000; pinned.manifest.expiresAt = new Date(pinned.expiresAtMs).toISOString();
  const native = { ...fine, width: fine.width / 4, height: fine.height / 4, dx: (fine as { dx: number }).dx * 4, dy: (fine as { dy: number }).dy * 4 } as Grid;
  for (const surface of pinned.manifest.surfaces) surface.grid = surface.kind === 'native' ? native : fine;
  pinned.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 512 };
  const frame = pinned.manifest.frames[0]!.id, columns = Math.ceil(fine.width / 64), total = columns * Math.ceil(fine.height / 64);
  const present = new Uint8Array(Math.ceil(total / 8));
  for (const tile of options.fineTiles ?? Array.from({ length: total }, (_, i) => i)) present[tile >> 3] |= 1 << (tile & 7);
  const fineMask = encodeTileMask(present, total), fineSlots = decodeTileMask(fineMask, total);
  // Higher levels store every tile over a stored fine tile, as the batch writer does.
  const liftMasks = new Map(liftOverviewStrides(fine).filter(stride => stride > 2).map(stride => {
    const layout = liftOverviewLayout(fine, stride), bits = new Uint8Array(Math.ceil(layout.total / 8));
    for (let tile = 0; tile < total; tile++) if (present[tile >> 3]! & (1 << (tile & 7))) {
      const t = Math.floor(Math.floor(tile / columns) / (stride / 2)) * layout.columns + Math.floor((tile % columns) / (stride / 2));
      bits[t >> 3] |= 1 << (t & 7);
    }
    return [stride, encodeTileMask(bits, layout.total)] as const;
  }));
  const logicalOf = (mask: string | undefined, count: number, slot: number) => { const decoded = decodeTileMask(mask, count); if (!decoded) return slot; for (let t = 0; t < count; t++) if (decoded.slot(t) === slot) return t; return -1; };
  const fineLogical = (slot: number) => logicalOf(fineMask, total, slot);
  const shards = (count: number, bytes: number) => Array.from({ length: Math.ceil(count / 512) }, (_, page) => {
    const n = Math.min(512, count - page * 512);
    return { sha256: 'b'.repeat(64), indexSha256: 'c'.repeat(64), count: n, bytes: n * bytes };
  });
  const wind = windLayout(native.width, native.height, 16, 1), fineCount = fineSlots?.count ?? total;
  const descriptor = { version: options.version ?? 6, frame, levels: 1, tileSize: 16, fineTileSize: 64, ...(fineMask ? { fineMask } : {}),
    wind: shards(wind.count, wind.chunkBytes), fine: shards(fineCount, 64 * 64 * WIND_FINE_CELL_BYTES),
    lift: liftOverviewStrides(fine).map(stride => {
      const mask = liftMasks.get(stride), layout = liftOverviewLayout(fine, stride);
      return { stride, ...(mask ? { mask } : {}), shards: shards(stride === 2 ? fineCount : decodeTileMask(mask, layout.total)?.count ?? layout.total, 6144) };
    }) };
  const fineChunk = (slot: number) => {
    const logical = fineLogical(slot), tx = logical % columns, ty = Math.floor(logical / columns);
    const bytes = new Uint8Array(64 * 64 * WIND_FINE_CELL_BYTES), view = new DataView(bytes.buffer);
    for (let i = 0; i < 64 * 64; i++) {
      const pos = i * WIND_FINE_CELL_BYTES, x = tx * 64 + i % 64, y = ty * 64 + Math.floor(i / 64);
      view.setUint16(pos + FINE_CELL.liftMsl, encodeLift(100 + x), true); view.setUint16(pos + FINE_CELL.liftAgl, encodeLift(50 + y), true);
      view.setUint8(pos + FINE_CELL.packed, (logical === options.halo && i % 64 < 32 ? 0 : 16) | STATUS_VALID);
    }
    return bytes;
  };
  const liftChunk = (stride: number, slot: number) => {
    const layout = liftOverviewLayout(fine, stride), logical = stride === 2 ? fineLogical(slot) : logicalOf(liftMasks.get(stride), layout.total, slot);
    const tx = logical % layout.columns, ty = Math.floor(logical / layout.columns), bytes = new Uint8Array(6144), view = new DataView(bytes.buffer);
    for (let i = 0; i < 32 * 32; i++) {
      const pos = i * LIFT_OVERVIEW_CELL_BYTES, x = tx * 32 + i % 32, y = ty * 32 + Math.floor(i / 32);
      view.setUint16(pos, encodeLift(1000 * stride + x), true); view.setUint16(pos + 2, encodeLift(1000 * stride + y), true);
    }
    return bytes;
  };
  const windChunk = encodeWindColumns(Array.from({ length: 256 }, () => ({ surface: { u: 1, v: 2 }, levels: [{ height: 100, wind: { u: 2, v: 4 } }] })));
  const requests: string[] = [];
  const fetchImpl = vi.fn<typeof fetch>(async input => {
    const url = String(input), path = new URL(url).pathname;
    requests.push(path);
    if (path.endsWith(`/data/${frame}`)) return jsonResponse(descriptor);
    if (path.endsWith('/data-layout')) return jsonResponse(windFrameLayout(descriptor as WindFrame));
    const [kind, tile] = path.split('/').slice(-2) as [string, string];
    const cells = kind === 'wind' ? windChunk : kind === 'fine' ? fineChunk(Number(tile)) : liftChunk(Number(kind.slice(5)), Number(tile));
    // Fine and lift chunks are stored as byte planes.
    const bytes = kind === 'wind' ? cells : toBytePlanes(cells, kind === 'fine' ? WIND_FINE_CELL_BYTES : LIFT_OVERVIEW_CELL_BYTES);
    return bytesResponse(bytes);
  });
  return { pinned, frame, fetchImpl, requests, chunkRequests: () => requests.filter(path => !path.endsWith(`/data/${frame}`) && !path.endsWith('/data-layout')) };
}

const view = (fixture: ReturnType<typeof mapData>, bounds: readonly [number, number, number, number], metresPerPixel: number) =>
  ({ build: fixture.pinned, frame: fixture.frame, bounds, metresPerPixel, priority: 'foreground' as const, signal: new AbortController().signal });
type Mosaic = Exclude<Awaited<ReturnType<LiftMapSource['load']>>, 'unavailable'>;
const liftSource = (fetchImpl: typeof fetch, options: Partial<ConstructorParameters<typeof LiftMapSource>[0]> = {}) =>
  new LiftMapSource({ baseUrl: 'https://api.test', cache: new WindDataCache(), fetchImpl, ...options });
async function loaded(pending: ReturnType<LiftMapSource['load']>): Promise<Mosaic> {
  const result = await pending;
  if (result === 'unavailable') throw new Error('unavailable');
  return result;
}
const texel = (mosaic: Mosaic, x: number, y: number) => {
  const i = (y - mosaic.originY) * mosaic.width + (x - mosaic.originX);
  return { msl: decodeLift(mosaic.msl[i]!), agl: decodeLift(mosaic.agl[i]!), mslFlags: mosaic.mslFlags[i], aglFlags: mosaic.aglFlags[i] };
};

it('picks the coarsest level of at most two pixels a cell and holds a level through small zoom changes', () => {
  const strides = [1, 2, 4, 8, 16], fine = fineCellMetres(regional);
  expect(fine).toBeCloseTo(27_830);
  expect(fineCellMetres({ kind: 'lambert-conformal', dxM: 3000 } as Grid)).toBe(3000);
  expect(selectLiftStride(strides, fine, 20_000)).toBe(1);
  expect(selectLiftStride(strides, fine, 60_000)).toBe(4);
  expect(selectLiftStride(strides, fine, 1e7)).toBe(16);
  // At 50 km a pixel the ideal level is 2, but level 4 (2.2 px a cell) is kept.
  expect(selectLiftStride(strides, fine, 50_000)).toBe(2);
  expect(selectLiftStride(strides, fine, 50_000, 4)).toBe(4);
  expect(selectLiftStride(strides, fine, 40_000, 4)).toBe(2);
  expect(selectLiftStride(strides, fine, 200_000, 2)).toBe(8);
});

it('keeps top-only and complete cells separate and falls back once on an older API', async () => {
  for (const supported of [true, false]) {
    const fixture = mapData(regional, { halo: 1 });
    let reads = 0;
    const source = liftSource(async input => {
      if (!String(input).includes('/fine-top/')) return fixture.fetchImpl(input);
      reads++;
      if (!supported) return new Response(null, { status: 400 });
      const full = await fixture.fetchImpl(String(input).replace('/fine-top/', '/fine/'));
      const raw = new Uint8Array(await full.arrayBuffer()), n = 64 ** 2;
      return bytesResponse(Uint8Array.from({ length: 3 * n }, (_, i) => i < n * 2 ? raw[2 * n + i]!
        : raw[6 * n + i] ? raw[4 * n + i]! : STATUS_OUTSIDE));
    });
    const request = view(fixture, [20, 5, 30, 10], 20_000);
    const projected = await loaded(source.load({ ...request, topOnly: true }));
    const full = await loaded(source.load(request));
    expect(projected.msl).toEqual(full.msl);
    expect(projected.mslFlags).toEqual(full.mslFlags);
    expect(texel(full, 100, 40).agl).toBe(90);
    const repeated = await loaded(source.load({ ...request, topOnly: true }));
    expect(repeated.mslFlags).toEqual(full.mslFlags);
    expect(reads).toBe(1);
    for (const mosaic of [projected, full, repeated]) mosaic.release();
    source.dispose();
  }
});

it('falls back from a projected span without disabling regular span reads', async () => {
  const fixture = mapData(regional), cache = new WindDataCache();
  const spans: string[] = [];
  const source = liftSource(async input => {
    const url = String(input);
    if (url.includes('/fine-top/')) {
      spans.push(url);
      return new Response(null, { status: 400 });
    }
    const range = url.match(/\/fine\/(\d+)-(\d+)$/);
    if (!range) return fixture.fetchImpl(input);
    const bytes = [];
    for (let t = Number(range[1]); t <= Number(range[2]); t++) {
      const tile = await fixture.fetchImpl(url.slice(0, url.lastIndexOf('/') + 1) + t);
      bytes.push(...new Uint8Array(await tile.arrayBuffer()));
    }
    return bytesResponse(Uint8Array.from(bytes));
  }, { cache, coalesceSpans: true });
  const map = await loaded(source.load({ ...view(fixture, [20, 5, 46, 12], 20_000), topOnly: true }));
  expect(spans.some(url => /fine-top\/\d+-\d+$/.test(url))).toBe(true);
  expect(cache.spansUnsupported).toBe(false);
  expect(texel(map, 100, 40)).toMatchObject({ msl: 200, agl: 90 });
  map.release();
  source.dispose();
});

it('builds a fine mosaic equal to the source cells and a coarse mosaic from the pyramid', async () => {
  const fixture = mapData(regional), source = liftSource(fixture.fetchImpl);
  const fine = await loaded(source.load(view(fixture, [20, 5, 30, 10], 20_000)));
  expect(fine).toMatchObject({ stride: 1, buildId: fixture.pinned.manifest.buildId, frame: fixture.frame });
  expect(fine.bytes).toBe(fine.width * fine.height * 6);
  for (const [x, y] of [[80, 20], [100, 40], [fine.originX, fine.originY], [fine.originX + fine.width - 1, fine.originY + fine.height - 1]] as const) {
    expect(texel(fine, x, y)).toEqual({ msl: 100 + x, agl: 50 + y, mslFlags: STATUS_VALID, aglFlags: STATUS_VALID });
  }
  const coarse = await loaded(source.load(view(fixture, [0, 0, 120, 60], 1e7)));
  // The 32 × 16 level fills one tile; the mosaic keeps only the level's own nodes.
  expect(coarse).toMatchObject({ stride: 16, originX: 0, originY: 0, width: 32, height: 16 });
  expect(texel(coarse, 5, 3)).toMatchObject({ msl: 16_005, agl: 16_003 });
  expect(fixture.chunkRequests().filter(path => path.includes('/lift-16/'))).toHaveLength(1);
  fine.release(); coarse.release();
});

it('moves to a coarser level when a view exceeds the 1 MiB cap', async () => {
  const fixture = mapData(regional), source = liftSource(fixture.fetchImpl);
  // The whole grid needs 32 fine tiles (1.25 MiB) but 32 level-2 tiles (192 KiB).
  expect(32 * 64 * 64 * WIND_FINE_CELL_BYTES).toBeGreaterThan(LIFT_VIEW_MAX_BYTES);
  const mosaic = await loaded(source.load(view(fixture, [0, 0, 128, 64], 1)));
  expect(mosaic).toMatchObject({ stride: 2, width: 256, height: 128 });
  expect(fixture.chunkRequests().every(path => path.includes('/lift-2/'))).toBe(true);
  mosaic.release();
});

it('leaves tiles the mask omits outside and reads stored tiles by slot', async () => {
  const fixture = mapData(regional, { fineTiles: [0, 2, 8, 9, 10] }), source = liftSource(fixture.fetchImpl);
  // Fine x 0..191, y 0..127: tiles 0, 1, 2 and 8, 9, 10; tile 1 is not stored.
  const mosaic = await loaded(source.load(view(fixture, [1, 1, 47, 31], 5000)));
  expect(mosaic).toMatchObject({ stride: 1, originX: 0, originY: 0, width: 192, height: 128 });
  expect(texel(mosaic, 100, 10)).toMatchObject({ mslFlags: STATUS_OUTSIDE, aglFlags: STATUS_OUTSIDE });
  expect([mosaic.msl[10 * mosaic.width + 100], mosaic.agl[10 * mosaic.width + 100]]).toEqual([0, 0]);
  expect(texel(mosaic, 150, 10)).toMatchObject({ msl: 250, agl: 60, mslFlags: STATUS_VALID });
  expect(texel(mosaic, 100, 100)).toMatchObject({ msl: 200, agl: 150, mslFlags: STATUS_VALID });
  expect(fixture.chunkRequests().map(path => path.split('/').slice(-2).join('/')).sort()).toEqual(['fine/0', 'fine/1', 'fine/2', 'fine/3', 'fine/4']);
  mosaic.release();
});

it('keeps a wrapped view across the antimeridian in one contiguous box', async () => {
  const fixture = mapData(global), source = liftSource(fixture.fetchImpl);
  const mosaic = await loaded(source.load(view(fixture, [170, -10, -170, 10], 20_000)));
  expect(mosaic).toMatchObject({ stride: 1, originX: 448, width: 128 });
  expect(texel(mosaic, 500, 128)).toMatchObject({ msl: 600 });
  // Texel column 64 of the box is fine column 0 of the grid, past the seam.
  expect(texel(mosaic, 512, 128)).toMatchObject({ msl: 100 });
  mosaic.release();
});

it('remembers a build whose map-data this client cannot read', async () => {
  const fixture = mapData(regional, { version: 3 }), source = liftSource(fixture.fetchImpl);
  expect(await source.load(view(fixture, [20, 5, 30, 10], 20_000))).toBe('unavailable');
  expect(source.unsupported(fixture.pinned.manifest.buildId)).toBe(true);
  const calls = fixture.fetchImpl.mock.calls.length;
  expect(await source.load(view(fixture, [20, 5, 30, 10], 20_000))).toBe('unavailable');
  expect(fixture.fetchImpl.mock.calls.length).toBe(calls);
});

it('fails only the frame whose own descriptor is corrupt or mismatched, never the whole build', async () => {
  const fixture = mapData(regional), onUnsupported = vi.fn();
  let broken: 'mismatch' | 'json' | null = 'mismatch';
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (broken && path.endsWith(`/data/${fixture.frame}`)) {
      if (broken === 'json') return new Response('{', { headers: { 'content-type': 'application/json' } });
      const good = await (await fixture.fetchImpl(input, init)).json() as Record<string, unknown>;
      return jsonResponse({ ...good, frame: 'another-frame' });
    }
    return fixture.fetchImpl(input, init);
  });
  for (const fault of ['mismatch', 'json'] as const) {
    broken = fault;
    const source = liftSource(fetchImpl, { onUnsupported });
    expect(await source.load(view(fixture, [20, 5, 30, 10], 20_000))).toBe('unavailable');
    expect(source.unsupported(fixture.pinned.manifest.buildId)).toBe(false);
    broken = null;
    // The same build still draws once its frame reads.
    (await loaded(source.load(view(fixture, [20, 5, 30, 10], 20_000)))).release();
  }
  expect(onUnsupported).not.toHaveBeenCalled();
  // An unknown version is the whole build's.
  const v9 = mapData(regional, { version: 9 }), source = liftSource(v9.fetchImpl, { onUnsupported });
  expect(await source.load(view(v9, [20, 5, 30, 10], 20_000))).toBe('unavailable');
  expect(onUnsupported).toHaveBeenCalledExactlyOnceWith(v9.pinned.manifest.buildId);
});

it('shares chunks through the cache: warmed and previously loaded tiles are not fetched again', async () => {
  const fixture = mapData(regional), cache = new WindDataCache();
  const first = liftSource(fixture.fetchImpl, { cache });
  await first.warm(view(fixture, [20, 5, 30, 10], 20_000));
  const warmed = fixture.chunkRequests().length;
  expect(warmed).toBeGreaterThan(0);
  const second = liftSource(fixture.fetchImpl, { cache });
  const mosaic = await loaded(second.load(view(fixture, [20, 5, 30, 10], 20_000)));
  expect(fixture.chunkRequests().length).toBe(warmed);
  // Fine chunks use the same cache keys as the wind source's fine companion chunks.
  expect(fixture.chunkRequests().every(path => /\/data\/[^/]+\/fine\/\d+$/.test(path))).toBe(true);
  mosaic.release();
});

it('reserves mosaic bytes in the preparation budget and releases them once', async () => {
  const fixture = mapData(regional), budget = createPreparationBudget(64 * 1024 * 1024);
  const source = new LiftMapSource({ baseUrl: 'https://api.test', cache: new WindDataCache(undefined, undefined, budget), budget, fetchImpl: fixture.fetchImpl });
  const mosaic = await loaded(source.load(view(fixture, [20, 5, 30, 10], 20_000)));
  expect(budget.snapshot()['lift-mosaic']).toBe(mosaic.bytes);
  mosaic.release(); mosaic.release();
  expect(budget.snapshot()['lift-mosaic'] ?? 0).toBe(0);
  const tight = createPreparationBudget(2 * 1024 * 1024);
  const limited = new LiftMapSource({ baseUrl: 'https://api.test', cache: new WindDataCache(undefined, undefined, tight), budget: tight, fetchImpl: fixture.fetchImpl });
  // Bytes already cached: only the mosaic allocation is left to refuse.
  await limited.warm(view(fixture, [20, 5, 30, 10], 20_000));
  const held = tight.reserve('other', tight.limit - tight.used - 10 * 1024)!;
  expect(held).not.toBeNull();
  await expect(limited.load(view(fixture, [20, 5, 30, 10], 20_000))).rejects.toBeInstanceOf(WindCapacityError);
  held.release();
});

const wrapped = (width: number): Grid => ({ ...global, width, dx: 360 / width });
const references = (cache: WindDataCache) => [...(cache as unknown as { entries: Map<string, { references: number }> }).entries.values()].reduce((sum, entry) => sum + entry.references, 0);

it('wraps grids whose level width is not a whole number of tiles at the level width', async () => {
  // 480 fine columns: 7.5 fine tiles; level 4 has 120 nodes, 3.75 tiles.
  const fixture = mapData(wrapped(480)), source = liftSource(fixture.fetchImpl);
  const fine = await loaded(source.load(view(fixture, [170, -10, -170, 10], 20_000)));
  expect(fine).toMatchObject({ stride: 1, originX: 448, width: 96 });
  expect(texel(fine, 479, 128)).toMatchObject({ msl: 579 });
  // Node 480 is grid column 0, straight after column 479.
  expect(texel(fine, 480, 128)).toMatchObject({ msl: 100, mslFlags: STATUS_VALID });
  const coarse = await loaded(source.load(view(fixture, [-180, -80, 180, 80], 250_000)));
  // The whole world at level 4: 120 nodes, every column present, so nothing moves.
  expect(coarse).toMatchObject({ stride: 4, originX: 0, width: 120, height: 64 });
  fine.release(); coarse.release();
});

it('does not shift tiles on a wrapped grid when the view does not cross the seam', async () => {
  const fixture = mapData(wrapped(480)), source = liftSource(fixture.fetchImpl);
  // Fine x 13 … 240: tiles 0 … 3 of 7.5, more than half of the tile columns but not across the seam.
  const mosaic = await loaded(source.load(view(fixture, [-170, -10, 0, 10], 20_000)));
  expect(mosaic).toMatchObject({ originX: 0, width: 256 });
  mosaic.release();
});

it('holds a level through small zoom changes across loads, and warming does not move it', async () => {
  const fixture = mapData(regional), source = liftSource(fixture.fetchImpl);
  const stride = async (metresPerPixel: number) => { const mosaic = await loaded(source.load(view(fixture, [20, 5, 30, 10], metresPerPixel))); mosaic.release(); return mosaic.stride; };
  expect(await stride(60_000)).toBe(4);
  expect(await stride(50_000)).toBe(4);
  await source.warm({ ...view(fixture, [20, 5, 30, 10], 1e7) });
  expect(await stride(50_000)).toBe(4);
  expect(await stride(40_000)).toBe(2);
});

it('treats halo fine cells as outside and reads masked pyramid levels by slot', async () => {
  const fixture = mapData(regional, { fineTiles: [2, 3, 10], halo: 3 }), source = liftSource(fixture.fetchImpl);
  const fine = await loaded(source.load(view(fixture, [33, 1, 63, 31], 10_000)));
  expect(fine.originX).toBe(128);
  expect(texel(fine, 200, 10)).toMatchObject({ mslFlags: STATUS_OUTSIDE });
  expect(texel(fine, 230, 10)).toMatchObject({ msl: 330, mslFlags: STATUS_VALID });
  fine.release();
  // Level 4 stores only logical tile 1 (over fine tiles 2, 3 and 10), in slot 0.
  const coarse = await loaded(source.load(view(fixture, [33, 1, 63, 31], 100_000)));
  expect(coarse).toMatchObject({ stride: 4, originX: 32, originY: 0, width: 32, height: 32 });
  expect(texel(coarse, 40, 10)).toMatchObject({ msl: 4040, agl: 4010 });
  expect(texel(coarse, 40, 20)).toMatchObject({ msl: 4040, agl: 4020 });
  expect(fixture.chunkRequests().filter(path => path.includes('/lift-4/')).map(path => path.split('/').at(-1))).toEqual(['0']);
  coarse.release();
});

it('returns an empty mosaic for a view over no stored tile and releases every cache hold', async () => {
  const cache = new WindDataCache(), fixture = mapData(regional, { fineTiles: [0] }), source = liftSource(fixture.fetchImpl, { cache });
  const empty = await loaded(source.load(view(fixture, [100, 40, 120, 60], 20_000)));
  expect([empty.width, empty.height, empty.bytes]).toEqual([0, 0, 0]);
  expect(references(cache)).toBe(0);
  const controller = new AbortController();
  const aborted = source.load({ ...view(fixture, [1, 1, 10, 10], 20_000), signal: controller.signal });
  controller.abort();
  await expect(aborted).rejects.toBeDefined();
  expect(references(cache)).toBe(0);
});

it('reuses the fine chunks a wind source already fetched', async () => {
  const fixture = mapData(regional), cache = new WindDataCache();
  const wind = new WindDataSource('https://api.test', { cache, fetchImpl: fixture.fetchImpl });
  expect(await wind.load({ build: fixture.pinned, frame: fixture.frame, bounds: [20, 5, 30, 10] })).toBe('ready');
  const windFine = fixture.chunkRequests().filter(path => path.includes('/fine/'));
  expect(windFine.length).toBeGreaterThan(0);
  const before = fixture.requests.length;
  const source = liftSource(fixture.fetchImpl, { cache });
  const mosaic = await loaded(source.load(view(fixture, [20, 5, 30, 10], 20_000)));
  expect(fixture.requests.slice(before).filter(path => path.includes('/fine/'))).toEqual([]);
  expect(texel(mosaic, 100, 30)).toMatchObject({ msl: 200 });
  mosaic.release(); wind.dispose();
});

it('does not remember a transient descriptor failure as unsupported', async () => {
  const fixture = mapData(regional);
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response('x', { status: 503 }));
  const source = new LiftMapSource({ baseUrl: 'https://api.test', cache: new WindDataCache(), fetchImpl, retries: 0 } as never);
  await source.load(view(fixture, [20, 5, 30, 10], 20_000)).catch(() => undefined);
  expect(source.unsupported(fixture.pinned.manifest.buildId)).toBe(false);
});

it('stops a load disposed while its descriptor is pending, fetching no chunks and remembering nothing', async () => {
  for (const version of [6, 3]) {
    const fixture = mapData(regional, version === 3 ? { version: 3 } : undefined);
    const gate = deferred();
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => { await gate.promise; return fixture.fetchImpl(input, init); });
    const source = liftSource(fetchImpl);
    const pending = source.load(view(fixture, [20, 5, 30, 10], 20_000));
    await new Promise(resolve => setTimeout(resolve, 5));
    source.dispose(); gate.resolve();
    expect(await pending).toBe('unavailable');
    expect(fixture.chunkRequests()).toHaveLength(0);
    expect(source.unsupported(fixture.pinned.manifest.buildId)).toBe(false);
  }
});

it('joins an early descriptor request in flight or landed, and a failed one leaves the load its own read', async () => {
  const fixture = mapData(regional), cache = new WindDataCache(), gate = deferred();
  const descriptors = () => fixture.requests.filter(path => path.endsWith(`/data/${fixture.frame}`)).length;
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => { await gate.promise; return fixture.fetchImpl(input, init); });
  const early = prefetchWindFrame({ baseUrl: 'https://api.test', cache, fetchImpl }, fixture.pinned, fixture.frame, new AbortController().signal);
  const pending = liftSource(fetchImpl, { cache }).load(view(fixture, [20, 5, 30, 10], 20_000));
  gate.resolve();
  (await loaded(pending)).release(); await early;
  expect(descriptors()).toBe(1);
  // Landed before the load asks.
  const landed = mapData(regional), warm = new WindDataCache();
  await prefetchWindFrame({ baseUrl: 'https://api.test', cache: warm, fetchImpl: landed.fetchImpl }, landed.pinned, landed.frame, new AbortController().signal);
  (await loaded(liftSource(landed.fetchImpl, { cache: warm }).load(view(landed, [20, 5, 30, 10], 20_000)))).release();
  expect(landed.requests.filter(path => path.endsWith(`/data/${landed.frame}`))).toHaveLength(1);
  // A failed early read starts no cooldown.
  const failing = mapData(regional), cold = new WindDataCache();
  const once = vi.fn<typeof fetch>(async () => new Response(null, { status: 503 }));
  await prefetchWindFrame({ baseUrl: 'https://api.test', cache: cold, fetchImpl: once, retries: 0 }, failing.pinned, failing.frame, new AbortController().signal);
  expect(once).toHaveBeenCalledTimes(1);
  (await loaded(liftSource(failing.fetchImpl, { cache: cold }).load(view(failing, [20, 5, 30, 10], 20_000)))).release();
});

it('keeps a wrapped lift level contiguous across the seam with a partial last tile', async () => {
  const fixture = mapData(wrapped(480)), source = liftSource(fixture.fetchImpl);
  const mosaic = await loaded(source.load(view(fixture, [150, -10, -150, 10], 200_000)));
  expect(mosaic.stride).toBeGreaterThan(1);
  const across = Math.ceil(480 / mosaic.stride);
  // Fixture lift is 1000 × stride plus the node column, so the seam steps from across − 1 back to 0.
  expect(mosaic.originX).toBeLessThan(across);
  expect(mosaic.originX + mosaic.width).toBeGreaterThan(across);
  expect(texel(mosaic, across - 1, 30).msl).toBe(1000 * mosaic.stride + across - 1);
  expect(texel(mosaic, across, 30).msl).toBe(1000 * mosaic.stride);
  expect(texel(mosaic, across + 1, 30).msl).toBe(1000 * mosaic.stride + 1);
});

it('keeps the hysteresis of the latest foreground view when an older load finishes last', async () => {
  const fixture = mapData(regional);
  let open!: () => void, gated = true;
  const gate = new Promise<void>(resolve => { open = resolve; });
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => { if (gated && String(input instanceof Request ? input.url : input).includes('/lift-')) { gated = false; await gate; } return fixture.fetchImpl(input, init); });
  const source = liftSource(fetchImpl);
  const older = source.load(view(fixture, [20, 5, 30, 10], 400_000));
  await waitFor(() => expect(gated).toBe(false));
  const newer = await source.load(view(fixture, [20, 5, 30, 10], 1_000));
  open();
  const old = await older;
  if (old === 'unavailable' || newer === 'unavailable') throw new Error('Expected mosaics');
  expect(old.stride).not.toBe(newer.stride);
  expect((source as unknown as { previousStride: Map<string, number> }).previousStride.get(fixture.pinned.manifest.buildId)).toBe(newer.stride);
});

it('coarsens a request by at least the factor asked, capped at the coarsest level, without moving the held level', async () => {
  const fixture = mapData(regional), source = liftSource(fixture.fetchImpl);
  const stride = async (metresPerPixel: number, coarsen?: number) => {
    const mosaic = await loaded(source.load({ ...view(fixture, [20, 5, 30, 10], metresPerPixel), ...(coarsen ? { coarsen } : {}) }));
    mosaic.release(); return mosaic.stride;
  };
  expect(await stride(60_000)).toBe(4);
  expect(await stride(60_000, 4)).toBe(16);
  expect(await stride(20_000, 4)).toBe(4);
  expect(await stride(1e7, 4)).toBe(16);
  // The held level survives the coarse loads: 50 km still draws from level 4, not 2.
  expect(await stride(50_000)).toBe(4);
});

it('reads byte-plane fine and lift chunks back into cells', async () => {
  const fixture = mapData(regional), source = liftSource(fixture.fetchImpl);
  const fine = await loaded(source.load(view(fixture, [20, 5, 30, 10], 20_000))), coarse = await loaded(source.load(view(fixture, [0, 0, 120, 60], 1e7)));
  fine.release(); coarse.release();
  expect(texel(fine, 100, 40)).toEqual({ msl: 200, agl: 90, mslFlags: STATUS_VALID, aglFlags: STATUS_VALID });
  expect(texel(coarse, 5, 3)).toMatchObject({ msl: 16_005, agl: 16_003 });
});

it('draws the chunks it has when some are missing, and fails when all are', async () => {
  const fixture = mapData(regional), missing = new Set(['2']);
  const fetchImpl: typeof fetch = async input => {
    const [kind, tile] = new URL(String(input)).pathname.split('/').slice(-2) as [string, string];
    return kind === 'fine' && missing.has(tile) ? new Response(null, { status: 404 }) : fixture.fetchImpl(input);
  };
  const source = liftSource(fetchImpl), request = () => view(fixture, [20, 5, 40, 10], 20_000);
  const mosaic = await loaded(source.load(request()));
  expect(texel(mosaic, 100, 30)).toMatchObject({ msl: 200, mslFlags: STATUS_VALID });
  expect(texel(mosaic, 150, 30).mslFlags).toBe(STATUS_OUTSIDE);
  // The chunk is asked for again on the next load.
  missing.clear();
  expect(texel(await loaded(source.load(request())), 150, 30)).toMatchObject({ msl: 250, mslFlags: STATUS_VALID });
  missing.add('1').add('2');
  await expect(liftSource(fetchImpl).load(request())).rejects.toThrow('Numeric chunk missing');
});

it('keeps the foreground hour on single-frame reads and serves a warmed hour from the series window', async () => {
  resetSeriesWarmCache();
  const fixture = mapData(regional), frame = fixture.frame, frame2 = fixture.pinned.manifest.frames[1]!.id;
  fixture.pinned.manifest.mapFrameCount = 2;
  const bounds = [20, 5, 30, 10] as const, metresPerPixel = 20_000, stored = new Map<string, Uint8Array>(), requests: string[] = [];
  const painted = encodeLift(4000);
  const retint = (bytes: Uint8Array, kind: string) => {
    const planes = seriesPlaneBytes(kind), copy = bytes.slice(), cells = copy.length / planes;
    copy.fill(painted & 255, 2 * cells, 3 * cells);
    copy.fill(painted >> 8, 3 * cells, 4 * cells);
    return copy;
  };
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input), path = new URL(url).pathname;
    requests.push(path);
    if (path.endsWith('/series')) {
      const kinds = new Map<string, number>();
      for (const [key, bytes] of stored) kinds.set(key.slice(0, key.lastIndexOf('/')), bytes.length);
      return jsonResponse({ frames: [frame, frame2], kinds: [...kinds].map(([kind, chunkBytes]) => ({ kind, chunkBytes, window: 2, chunks: 64 })) });
    }
    if (path.endsWith('/series/pack')) {
      const parts: Uint8Array[] = [];
      for (const run of new URL(url).searchParams.get('runs')!.split(',')) {
        const match = /^(fine|lift-[0-9]+):(\d+):(\d+)(?:-(\d+))?$/.exec(run);
        if (!match) return new Response(null, { status: 400 });
        const kind = match[1]!, start = Number(match[3]), end = Number(match[4] ?? match[3]);
        for (let tile = start; tile <= end; tile++) {
          const first = stored.get(`${kind}/${tile}`);
          if (!first) return new Response(null, { status: 404 });
          const second = retint(first, kind), window = new Uint8Array(first.length * 2);
          window.set(first, 0); window.set(second, first.length);
          parts.push(transposeSeriesWindow(window, 2, seriesPlaneBytes(kind)));
        }
      }
      const body = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
      let at = 0;
      for (const part of parts) { body.set(part, at); at += part.length; }
      return bytesResponse(body);
    }
    if (path.endsWith(`/data/${frame2}`)) {
      const descriptor = await (await fixture.fetchImpl(url.replace(`/data/${frame2}`, `/data/${frame}`), init)).json() as { frame: string };
      descriptor.frame = frame2;
      return jsonResponse(descriptor);
    }
    const response = await fixture.fetchImpl(input, init);
    if (path.includes(`/data/${frame}/`)) {
      const [kind, tile] = path.split('/').slice(-2) as [string, string];
      stored.set(`${kind}/${tile}`, new Uint8Array(await response.clone().arrayBuffer()));
    }
    return response;
  });
  const source = liftSource(fetchImpl);
  const first = await loaded(source.load(view(fixture, bounds, metresPerPixel)));
  expect(requests.some(path => path.includes('/series'))).toBe(false);
  expect(texel(first, 80, 20).msl).toBe(180);
  const mark = requests.length;
  await warmSeriesWindow({ source, build: fixture.pinned, frames: [frame2, frame], bounds, metresPerPixel });
  const warmed = requests.slice(mark);
  expect(warmed.some(path => path.endsWith('/series'))).toBe(true);
  expect(warmed.some(path => path.endsWith('/series/pack'))).toBe(true);
  const after = requests.length;
  const second = await loaded(source.load({ ...view(fixture, bounds, metresPerPixel), frame: frame2, priority: 'background' }));
  expect(requests.slice(after).some(path => /\/(?:fine|lift-[0-9]+)\//.test(path))).toBe(false);
  expect(texel(second, 80, 20).msl).toBe(4000);
  first.release(); second.release();
});
