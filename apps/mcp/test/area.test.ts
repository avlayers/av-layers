import { afterEach, expect, it, vi } from 'vitest';
import type { PinnedBuild } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import { STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { encodeTileMask, FIELD_CELL_BYTES, FIELD_CHUNK_BYTES, FIELD_TILE_SIZE, WIND_INDEX_ENTRIES, WIND_PACK_MAX_BYTES, WIND_PACK_MAX_SPANS, WIND_SPAN_MAX_TILES, fieldLayout, fieldLevelOffsets, fieldStrides, toBytePlanes } from '@av/contracts/wind-data';
import { transposeSeriesWindow } from '@av/contracts/wind-series';
import { fixtureBuild } from '~tests/forecast-fixture';
import { NORTHERN_LAMBERT } from '~tests/lambert-fixtures';
import { AreaBusyError, areaForecast, circleBox, slot } from '../src/area.ts';
import { framePackSpans, readFields } from '../src/fields.ts';
import { LaunchClient, type Meter } from '../src/upstream.ts';

/** Central Switzerland on 0.01° cells (1.11 km north-south, 0.76 km east-west at 46.5°N): 4×2 native tiles. */
const native: Grid = { kind: 'regular-latlon', width: 256, height: 128, lon0: 7, lat0: 47, dx: 0.01, dy: -0.01, earthRadiusM: 6371000, wrapLongitude: false };
const place = { lat: 46.5, lon: 8 }, date = '2026-07-01';
const HOUR = 3_600_000, start = Date.parse(`${date}T00:00:00Z`);
const signal = new AbortController().signal;

/** A cell's rain (mm/h) and flags at native (x, y) and hour `h` (UTC): what the fake API serves, before any level joins cells. */
interface Weather {
  rain?: (x: number, y: number, h: number) => { mmh: number; status?: number; bolt?: number };
  lift?: (x: number, y: number, h: number) => { mps: number; status?: number };
  convergence?: (x: number, y: number, h: number) => { mps: number; status?: number };
}

/** A run of `frames` hourly frames from `first` UTC on the day, or frames at the listed UTC hours. */
function build(grid: Grid = native, frames: number | number[] = 24, first = 0): PinnedBuild {
  const utc = typeof frames === 'number' ? Array.from({ length: frames }, (_, i) => i + first) : frames;
  const pinned = fixtureBuild({ model: 'gfs', frames: utc.map(h => ({ id: `h${String(h).padStart(3, '0')}`,
    validTime: new Date(start + h * HOUR).toISOString(), intervalStart: new Date(start + (h - 1) * HOUR).toISOString(), intervalEnd: new Date(start + h * HOUR).toISOString() })) });
  for (const surface of pinned.manifest.surfaces) if (surface.kind === 'native') surface.grid = grid;
  pinned.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 512 };
  return pinned;
}

const FIELDS = { 'thermal-velocity': { scale: 100, offset: 1000 }, 'precip-rate': { scale: 100, offset: 0 }, 'bl-convergence': { scale: 1000, offset: 32768 } } as const;

/**
 * The forecast API's map fields over `pinned`, from `weather`: a frame layout, a series copy (unless `series` is false) and both pack
 * routes. A coarse node reads the native cell at its centre. `failSeries` answers series packs with that status; `hold` delays every answer.
 */
function api(pinned: PinnedBuild, weather: Weather, { series = true, failSeries, hold, masked = [], meter = { units: 0, closed: false } }: { series?: boolean; failSeries?: number; hold?: Promise<void>; masked?: number[]; meter?: Meter } = {}) {
  const grid = pinned.manifest.surfaces.find(surface => surface.kind === 'native')!.grid, native = fieldLayout(grid, 1).total;
  // `masked` native tiles are not stored: the level-1 mask leaves them out and the stored tiles' slots close up.
  const stored = Array.from({ length: native }, (_, tile) => tile).filter(tile => !masked.includes(tile)), present = new Uint8Array(Math.ceil(native / 8));
  for (const tile of stored) present[tile >> 3]! |= 1 << (tile & 7);
  const levels = fieldStrides(grid).map(stride => ({ stride, ...stride === 1 && masked.length ? { mask: encodeTileMask(present, native)! } : {} }));
  const offsets = fieldLevelOffsets(grid, levels), ids = pinned.manifest.frames.map(frame => frame.id);
  const chunk = (layer: keyof typeof FIELDS, id: number, h: number) => {
    const level = offsets.findIndex((first, i) => id >= first && id < offsets[i + 1]!), stride = levels[level]!.stride, slot = level === 0 ? stored[id]! : id - offsets[level]!;
    const { columns } = fieldLayout(grid, stride), cells = new Uint8Array(FIELD_CHUNK_BYTES), view = new DataView(cells.buffer), { scale, offset } = FIELDS[layer];
    for (let i = 0; i < FIELD_TILE_SIZE * FIELD_TILE_SIZE; i++) {
      const x = ((slot % columns) * FIELD_TILE_SIZE + i % FIELD_TILE_SIZE) * stride + (stride >> 1), y = (Math.floor(slot / columns) * FIELD_TILE_SIZE + Math.floor(i / FIELD_TILE_SIZE)) * stride + (stride >> 1), pos = i * FIELD_CELL_BYTES;
      if (x >= grid.width || y >= grid.height) { view.setUint8(pos + 2, STATUS_OUTSIDE); continue; }
      if (layer === 'precip-rate') {
        const cell = weather.rain?.(x, y, h) ?? { mmh: 0 };
        view.setUint16(pos, Math.round(cell.mmh * scale) + offset, true); view.setUint8(pos + 2, (cell.status ?? STATUS_VALID) | ((cell.bolt ?? 0) << 2));
      } else {
        const cell = (layer === 'thermal-velocity' ? weather.lift : weather.convergence)?.(x, y, h) ?? { mps: 0 };
        view.setUint16(pos, Math.round(cell.mps * scale) + offset, true); view.setUint8(pos + 2, cell.status ?? STATUS_VALID);
      }
    }
    return toBytePlanes(cells, FIELD_CELL_BYTES);
  };
  const hourOf = (frame: string) => Number(frame.slice(1));
  const layerOf = (kind: string) => kind.replace(/^field-/, '') as keyof typeof FIELDS;
  const calls: string[] = [];
  const binary = (body: Uint8Array) => new Response(body as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'application/octet-stream' } });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl: typeof fetch = async input => {
    meter.units++;
    await hold;
    const url = new URL(String(input)), path = url.pathname;
    calls.push(`${path}${url.search}`);
    const shard = (count: number) => Array.from({ length: Math.ceil(count / WIND_INDEX_ENTRIES) }, (_, page) => {
      const n = Math.min(WIND_INDEX_ENTRIES, count - page * WIND_INDEX_ENTRIES);
      return { bytes: n * FIELD_CHUNK_BYTES, count: n };
    });
    if (path.endsWith('/data-layout')) return json({ version: 6, levels: 1, tileSize: 16, fineTileSize: 64, wind: [{ bytes: 1, count: 1 }], fine: [{ bytes: 1, count: 1 }],
      lift: [{ stride: 2, shards: [{ bytes: 1, count: 1 }] }], fields: Object.entries(FIELDS).map(([layer, encoding]) => ({ layer, ...encoding, levels, shards: shard(offsets.at(-1)!) })) });
    if (path.endsWith('/series')) return series ? json({ frames: ids, kinds: Object.keys(FIELDS).map(layer => ({ kind: `field-${layer}`, chunkBytes: FIELD_CHUNK_BYTES, window: 12, chunks: offsets.at(-1)! })) }) : json({ title: 'not-found' }, 404);
    if (path.endsWith('/series/pack')) {
      if (failSeries) return json({ title: 'failed' }, failSeries);
      const named = url.searchParams.get('runs')!, runs = named.split(',').map(run => run.split(':'));
      // The API's limits (apps/api/src/index.ts): a pack past them is a 400.
      if (named.length > 2048 || runs.length > WIND_PACK_MAX_SPANS || runs.length * 12 * FIELD_CHUNK_BYTES > WIND_PACK_MAX_BYTES) return json({ title: 'invalid-parameter' }, 400);
      return binary(concat(runs.map(([kind, window, id]) => {
        const frames = ids.slice(Number(window) * 12, Number(window) * 12 + 12);
        return transposeSeriesWindow(concat(frames.map(frame => chunk(layerOf(kind!), Number(id), hourOf(frame)))), frames.length, FIELD_CELL_BYTES);
      })));
    }
    const frame = /\/data\/([^/]+)\/pack$/.exec(path);
    if (frame) {
      const named = url.searchParams.get('spans')!, spans = named.split(',');
      const parsed = spans.map(span => {
        const [kind, range] = span.split(':') as [string, string], [start, end = start] = range.split('-').map(Number) as [number, number | undefined];
        return { kind, start, end };
      });
      // Enforce chunkSpan() limits (apps/api/src/index.ts): same 512-tile index page and at most WIND_SPAN_MAX_TILES tiles.
      const invalidSpan = parsed.some(({ start, end }) => start < 0 || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start
        || end - start >= WIND_SPAN_MAX_TILES || Math.floor(start / WIND_INDEX_ENTRIES) !== Math.floor(end / WIND_INDEX_ENTRIES));
      const tiles = parsed.reduce((sum, { start, end }) => sum + end - start + 1, 0);
      if (named.length > 2048 || spans.length > WIND_PACK_MAX_SPANS || invalidSpan || tiles * FIELD_CHUNK_BYTES > WIND_PACK_MAX_BYTES) return json({ title: 'invalid-parameter' }, 400);
      return binary(concat(parsed.flatMap(({ kind, start, end }) => Array.from({ length: end - start + 1 }, (_, i) => chunk(layerOf(kind), start + i, hourOf(frame[1]!))))));
    }
    return json({ title: 'not-found' }, 404);
  };
  const client = new LaunchClient({ baseUrl: 'https://api.test', fetchImpl, retryDelayMs: 1 }, meter);
  vi.spyOn(client, 'latest').mockResolvedValue(pinned);
  return { client, calls, meter };
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

/** Native cell of (lat, lon) on `native`. */
const cellOf = (lat: number, lon: number) => ({ x: Math.round((lon - native.lon0) / native.dx), y: Math.round((lat - native.lat0) / native.dy) });
const options = (now = start) => ({ appOrigin: 'https://windmark.app', now: () => now, signal });
const ask = (request: Record<string, unknown> = {}) => ({ ...place, date, model: 'gfs' as const, ...request });

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('keeps adjacent tiles across an index page in separate spans of one fallback request', async () => {
  // At 33 tiles per row, tile columns 16 and 17 on row 15 are slots 511 and 512.
  const pinned = build({ ...native, width: 33 * 64, height: 16 * 64 }, 1);
  const { client, calls } = api(pinned, {}, { series: false });
  const [rain] = await readFields(client, pinned, [{
    layer: 'precip-rate', frames: ['h000'], bounds: [17.8, 37, 17.96, 37.16], native: true, maxCells: 60
  }], 40, signal);
  expect(calls.filter(url => url.includes('/pack?')).map(url => new URL(url, 'https://api.test').searchParams.get('spans')))
    .toEqual(['field-precip-rate:511-511,field-precip-rate:512-512']);
  expect(rain && 'frames' in rain && rain.frames.has('h000')).toBe(true);
});

it('reads both fields from three tile-windows a pack and decodes what the API stored', async () => {
  const pinned = build(), { client, calls } = api(pinned, { rain: x => ({ mmh: x / 100 }) });
  const [rain] = await readFields(client, pinned, [{ layer: 'precip-rate', bounds: [7.9, 46.4, 8.35, 46.6], frames: ['h010', 'h011', 'h013'], maxCells: 60 }], 40, signal);
  if (!rain || !('frames' in rain)) throw new Error('not read');
  // 0.45° east-west is 45 native cells plus padding: native cells, two tiles (x 64-127 and 128-191) over the two windows.
  expect(rain.stride).toBe(1);
  expect([...rain.frames.keys()].sort()).toEqual(['h010', 'h011', 'h013']);
  const { mosaic, read } = rain.frames.get('h013')!, here = cellOf(place.lat, place.lon), texel = (here.y - mosaic.originY) * mosaic.width + here.x - mosaic.originX;
  expect(read[texel]).toBe(1);
  expect((mosaic.values[texel]! - mosaic.offset) / mosaic.scale).toBeCloseTo(here.x / 100, 5);
  const packs = calls.filter(call => call.includes('/series/pack'));
  expect(packs.length).toBeGreaterThan(0);
  // Two tiles over two windows: four tile-windows, three in the first pack.
  expect(packs.map(pack => new URLSearchParams(pack.split('?')[1]).get('runs')!.split(',').length)).toEqual([3, 1]);
  expect(calls.some(call => /\/data\/[^/]+\/pack/.test(call))).toBe(false);
});

it('reads a short final window and falls back on duplicate kinds or reordered frames', async () => {
  const pinned = build(native, 14), bounds = [7.95, 46.45, 8.05, 46.55] as const;
  const asks = [{ layer: 'precip-rate' as const, bounds, frames: ['h013'], maxCells: 60 }];
  for (const mismatch of ['none', 'kinds', 'frames']) {
    const { client, calls } = api(pinned, { rain: (_x, _y, h) => ({ mmh: h }) });
    const load = client.seriesLayout.bind(client);
    client.seriesLayout = async (...args) => {
      const layout = (await load(...args))!;
      if (mismatch === 'kinds') layout.kinds.push(layout.kinds[0]!);
      if (mismatch === 'frames') layout.frames.reverse();
      return layout;
    };
    const [rain] = await readFields(client, pinned, asks, 40, signal);
    if (!rain || !('frames' in rain)) throw new Error('not read');
    expect(rain.frames.get('h013')!.mosaic.values).toContain(1300);
    expect(calls.at(-1)).toContain(mismatch === 'none' ? '/series/pack?runs=field-precip-rate%3A1%3A1&order=plane' : '/data/h013/pack?spans=');
    expect(calls).toHaveLength(3);
  }
});

it('picks the finest level whose padded box fits, a coarser one for a wider circle', async () => {
  const pinned = build(), { client } = api(pinned, {});
  const [wide] = await readFields(client, pinned, [{ layer: 'precip-rate', bounds: [7.3, 46.1, 8.7, 46.9], frames: ['h010'], maxCells: 60 }], 40, signal);
  // 140 cells east-west: stride 4 gives 35 + 1 + 4.
  expect(wide).toMatchObject({ stride: 4 });
  const [lines] = await readFields(client, pinned, [{ layer: 'bl-convergence', bounds: [7.3, 46.1, 8.7, 46.9], frames: ['h010'], maxCells: 120, native: true }], 40, signal);
  expect(lines).toEqual({ layer: 'bl-convergence', missing: 'too-large' });
});

it('preserves ordered, escaped frame spans, including explicit singletons', async () => {
  const pinned = build(), { client, calls } = api(pinned, {}, { series: false });
  const bounds = [7.95, 46.45, 8.05, 46.55] as const;
  await readFields(client, pinned, [
    { layer: 'precip-rate', bounds, frames: ['h010', 'h011'], maxCells: 60 },
    { layer: 'bl-convergence', bounds, frames: ['h010'], maxCells: 60 }
  ], 40, signal);
  const root = `/v1/models/gfs/runs/${pinned.manifest.buildId}`;
  expect(calls).toEqual([
    `${root}/data-layout`, `${root}/series`,
    `${root}/data/h010/pack?spans=field-precip-rate%3A1-1%2Cfield-bl-convergence%3A1-1`,
    `${root}/data/h011/pack?spans=field-precip-rate%3A1-1`
  ]);
});

it('falls back to one frame pack an hour where the series copy is missing, and only on 404 or 400', async () => {
  const pinned = build(), frames = ['h010', 'h011'], bounds = [7.95, 46.45, 8.05, 46.55] as const;
  const missing = api(pinned, {}, { series: false });
  const [read] = await readFields(missing.client, pinned, [{ layer: 'precip-rate', bounds, frames, maxCells: 60 }], 40, signal);
  expect(read && 'frames' in read && [...read.frames.keys()].sort()).toEqual(frames);
  expect(missing.calls.filter(call => /\/data\/[^/]+\/pack/.test(call))).toHaveLength(2);
  for (const status of [404, 400]) {
    const gone = api(pinned, {}, { failSeries: status });
    const [again] = await readFields(gone.client, pinned, [{ layer: 'precip-rate', bounds, frames, maxCells: 60 }], 40, signal);
    expect(again && 'frames' in again && again.frames.size).toBe(2);
  }
  // A 503 (retried once) leaves the hours unread: no frame packs behind it.
  const busy = api(pinned, {}, { failSeries: 503 });
  const [unread] = await readFields(busy.client, pinned, [{ layer: 'precip-rate', bounds, frames, maxCells: 60 }], 40, signal);
  expect(unread && 'frames' in unread && unread.frames.size).toBe(0);
  expect(busy.calls.filter(call => /\/data\/[^/]+\/pack/.test(call))).toHaveLength(0);
});

it('spends the remaining budget on the earliest requested hours when series packs fail in reverse order', async () => {
  const pinned = build(), frames = ['h002', 'h005', 'h012', 'h013'];
  const { client, calls, meter } = api(pinned, {}, { failSeries: 404 }), pack = client.seriesPack.bind(client);
  vi.spyOn(client, 'seriesPack').mockImplementationOnce(async (...args) => {
    try { return await pack(...args); }
    finally { await new Promise<void>(resolve => setImmediate(resolve)); }
  });
  const [rain] = await readFields(client, pinned, [{ layer: 'precip-rate', bounds: [7.55, 46.6, 8.45, 46.8], frames, maxCells: 120, native: true }], 10, signal);
  expect(meter.units).toBe(6);
  expect(calls.slice(4).map(path => path.split('/').at(-2))).toEqual(frames.slice(0, 2));
  expect(rain && 'frames' in rain && [...rain.frames.keys()].sort()).toEqual(frames.slice(0, 2));
});

it('stops at the request limit and names what it left unread', async () => {
  const pinned = build(), { client, meter } = api(pinned, {}, { series: false });
  const [read] = await readFields(client, pinned, [{ layer: 'precip-rate', bounds: [7.95, 46.45, 8.05, 46.55], frames: pinned.manifest.frames.map(frame => frame.id), maxCells: 60 }], 6, signal);
  expect(meter.units).toBeLessThanOrEqual(6);
  expect(read && 'frames' in read && read.frames.size).toBeLessThan(24);
  const answer = await areaForecast(api(pinned, {}, { series: false }).client, ask({ include_night: true }), options());
  expect(answer.kind).toBe('ok');
  if (answer.kind !== 'ok') return;
  // 24 frame packs fit under 40 requests: every hour of a night read is read.
  expect(answer.basis.hours_unread).toBe('none');
});

it('settles the four started frame reads on cancellation and spends no more units', async () => {
  const pinned = build(), frames = pinned.manifest.frames.map(frame => frame.id), stop = new AbortController();
  const { client, calls, meter } = api(pinned, {}, { series: false }), read = client.framePack.bind(client);
  let active = 0, peak = 0;
  const started = vi.spyOn(client, 'framePack').mockImplementation(async (...args) => {
    peak = Math.max(peak, ++active);
    try {
      const reading = read(...args);
      if (active === 4) stop.abort();
      return await reading;
    } finally { active--; }
  });
  await readFields(client, pinned, [{ layer: 'precip-rate', bounds: [7.95, 46.45, 8.05, 46.55], frames, maxCells: 60 }], 200, stop.signal);
  meter.closed = true;
  expect([peak, active]).toEqual([4, 0]);
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(started).toHaveBeenCalledTimes(4);
  expect(meter.units).toBe(6);
  expect(calls.slice(2).map(path => path.split('/').at(-2))).toEqual(frames.slice(0, 4));
});

it('prioritizes the earliest frames when the fields have different window widths', async () => {
  const pinned = build(), frames = pinned.manifest.frames.map(frame => frame.id), { client, meter } = api(pinned, {});
  const load = client.seriesLayout.bind(client);
  client.seriesLayout = async (...args) => {
    const layout = (await load(...args))!;
    layout.kinds.find(kind => kind.kind === 'field-precip-rate')!.window = 6;
    return layout;
  };
  const packs = vi.spyOn(client, 'seriesPack').mockImplementation(async (_build, { bytes }) => {
    meter.units++;
    await new Promise<void>(resolve => setImmediate(resolve));
    return new Uint8Array(bytes);
  });
  const area = { bounds: [7.55, 46.6, 8.45, 46.8] as const, frames, maxCells: 120, native: true };
  const reads = await readFields(client, pinned, [{ ...area, layer: 'precip-rate' }, { ...area, layer: 'bl-convergence' }], 10, signal);
  expect(meter.units).toBe(5);
  expect(packs.mock.calls.map(([, { runs }]) => runs.split(',')[0])).toEqual(['field-bl-convergence:0:0', 'field-precip-rate:0:0', 'field-precip-rate:1:0']);
  for (const read of reads) expect(read && 'frames' in read && [...read.frames.keys()].sort()).toEqual(frames.slice(0, 12));
});

it('keeps every pack within the API limits, and a cut read loses the late hours of both fields', async () => {
  const pinned = build(), frames = pinned.manifest.frames.map(frame => frame.id), bounds = [7.55, 46.25, 8.45, 46.75] as const;
  const asks = [{ layer: 'precip-rate' as const, bounds, frames, maxCells: 120, native: true }, { layer: 'bl-convergence' as const, bounds, frames, maxCells: 120, native: true }];
  for (const series of [true, false]) {
    const { client, calls } = api(pinned, {}, { series });
    const reads = await readFields(client, pinned, asks, 200, signal);
    for (const read of reads) expect(read && 'frames' in read && read.frames.size).toBe(24);
    // A series pack past the limits would 400 and fall back to frame packs.
    if (series) expect(calls.some(call => /\/data\/[^/]+\/pack/.test(call))).toBe(false);
  }
  // Packs go window by window; a limit that admits only the first window's packs reads its hours of both fields.
  const full = api(pinned, {});
  await readFields(full.client, pinned, asks, 200, signal);
  const windows = full.calls.filter(call => call.includes('/series/pack')).map(call => new URLSearchParams(call.split('?')[1]).get('runs')!.split(',').map(run => Number(run.split(':')[1])));
  expect(windows.flat()).toEqual([...windows.flat()].sort((a, b) => a - b));
  const first = windows.filter(pack => pack.every(window => window === 0)).length;
  const { client, calls, meter } = api(pinned, {});
  const cut = await readFields(client, pinned, asks, (2 + first) * 2, signal);
  expect(meter.units).toBe(5);
  expect(calls).toEqual(full.calls.slice(0, 5));
  for (const read of cut) expect(read && 'frames' in read && [...read.frames.keys()].sort()).toEqual(frames.slice(0, 12));
});

it('splits framePackSpans at 512-tile shard page boundaries and at WIND_SPAN_MAX_TILES', () => {
  const nativePlan = { first: 0 }, coarsePlan = { first: 493 };
  // Native slots straddling 511..512 split into two spans on page 0 and page 1.
  expect(framePackSpans([[nativePlan, [513, 511, 512, 510]]])).toEqual([
    { plan: nativePlan, slots: [510, 511] },
    { plan: nativePlan, slots: [512, 513] }
  ]);
  // Offset level (like RRFS stride-2 starting at 493): global ids 510..513 split at 511..512.
  expect(framePackSpans([[coarsePlan, [17, 18, 19, 20]]])).toEqual([
    { plan: coarsePlan, slots: [17, 18] },
    { plan: coarsePlan, slots: [19, 20] }
  ]);
  // Exact WIND_SPAN_MAX_TILES stays one span; longer runs split at WIND_SPAN_MAX_TILES.
  const exact = Array.from({ length: WIND_SPAN_MAX_TILES }, (_, i) => i);
  expect(framePackSpans([[nativePlan, exact]])).toEqual([{ plan: nativePlan, slots: exact }]);
  const longRun = Array.from({ length: WIND_SPAN_MAX_TILES * 2 + 2 }, (_, i) => i);
  const split = framePackSpans([[nativePlan, longRun]]);
  expect(split.map(span => [span.slots[0], span.slots.at(-1), span.slots.length])).toEqual([
    [0, WIND_SPAN_MAX_TILES - 1, WIND_SPAN_MAX_TILES],
    [WIND_SPAN_MAX_TILES, WIND_SPAN_MAX_TILES * 2 - 1, WIND_SPAN_MAX_TILES],
    [WIND_SPAN_MAX_TILES * 2, WIND_SPAN_MAX_TILES * 2 + 1, 2]
  ]);
});

it('reads and unpacks framePack spans straddling the 511..512 shard boundary without HTTP 400', async () => {
  // 40×14 native tiles (560 total): row 12 holds tiles 510 (col 30), 511 (col 31), 512 (col 32) and 513 (col 33).
  const wideGrid: Grid = { kind: 'regular-latlon', width: 2560, height: 896, lon0: 0, lat0: 50, dx: 0.01, dy: -0.01, earthRadiusM: 6371000, wrapLongitude: false };
  const pinned = build(wideGrid);
  // Encode each tile's column index into its rain rate so any byte-order mismatch between split spans fails.
  const weather: Weather = { rain: (x, y, h) => ({ mmh: Math.floor(x / FIELD_TILE_SIZE) / 10, bolt: x === 2052 && y === 800 && h === 14 ? 2 : 0 }) };
  const { client, calls } = api(pinned, weather, { series: false });
  const [rain] = await readFields(client, pinned, [{ layer: 'precip-rate', bounds: [19.8, 41.95, 21.15, 42.05], frames: ['h010', 'h014'], maxCells: 160, native: true }], 40, signal);
  if (!rain || !('frames' in rain)) throw new Error('not read');
  expect(rain.stride).toBe(1);
  expect([...rain.frames.keys()].sort()).toEqual(['h010', 'h014']);
  const packs = calls.filter(call => /\/data\/[^/]+\/pack/.test(call));
  expect(packs).toHaveLength(2);
  for (const pack of packs) {
    expect(new URLSearchParams(pack.split('?')[1]).get('spans')).toBe('field-precip-rate:510-511,field-precip-rate:512-513');
  }
  const { mosaic, read } = rain.frames.get('h014')!;
  for (const [col, x] of [[30, 1980], [31, 2000], [32, 2060], [33, 2115]] as const) {
    const texel = (800 - mosaic.originY) * mosaic.width + x - mosaic.originX;
    expect(read[texel]).toBe(1);
    expect((mosaic.values[texel]! - mosaic.offset) / mosaic.scale).toBeCloseTo(col / 10, 5);
  }
  // The fake handler enforces chunkSpan()'s 512-tile page and WIND_SPAN_MAX_TILES bounds with HTTP 400.
  await expect(client.framePack(pinned, 'h010', ['field-precip-rate:511-512'], 2 * FIELD_CHUNK_BYTES, signal)).rejects.toMatchObject({ status: 400 });
  await expect(client.framePack(pinned, 'h010', [`field-precip-rate:0-${WIND_SPAN_MAX_TILES}`], (WIND_SPAN_MAX_TILES + 1) * FIELD_CHUNK_BYTES, signal)).rejects.toMatchObject({ status: 400 });
  // End-to-end areaForecast centered on the 511|512 seam (x = 2048, y = 800) reads every hour and detects the bolt on tile 512.
  const answer = await areaForecast(api(pinned, weather, { series: false }).client, ask({ lat: 42, lon: 20.48, radius_km: 15, parts: ['storms'] }), options());
  if (answer.kind !== 'ok') throw new Error(answer.kind);
  expect(answer.basis.hours_unread).toBe('none');
  expect(answer.storms).toMatchObject({ storm_bolts: 'some', levels_seen: ['thunderstorm'] });
});

it('finds a storm bolt by ring, distance and direction, and says none only for a fully read day', async () => {
  // A 5×5-cell bolt 20 km east of the place at 14 and 16 UTC (16:00 and 18:00 local); 30 km reads 2×2-cell nodes.
  const east = cellOf(place.lat, place.lon + 20 / (111.195 * Math.cos(place.lat * Math.PI / 180)));
  const pinned = build(), weather: Weather = { rain: (x, y, h) => Math.abs(x - east.x) <= 2 && Math.abs(y - east.y) <= 2 && (h === 14 || h === 16) ? { mmh: 5, bolt: 2 } : { mmh: 0 } };
  const answer = await areaForecast(api(pinned, weather).client, ask({ radius_km: 30, detail: 'hours' }), options());
  if (answer.kind !== 'ok') throw new Error(answer.kind);
  expect(answer.basis.cell_km).toBe(2.2);
  expect(answer.storms).toMatchObject({ storm_bolts: 'some', levels_seen: ['thunderstorm'], rings_km: [10, 25],
    first_storm_hour_within_km: { 10: 'none', 25: '16:00' }, bolt_hours: ['16:00', '18:00'], closest: { hour: '16:00', km: 15, direction_from_place: 'E' } });
  const dry = await areaForecast(api(pinned, {}).client, ask({ radius_km: 30 }), options());
  if (dry.kind !== 'ok') throw new Error(dry.kind);
  expect(dry.storms).toMatchObject({ storm_bolts: 'none' });
  // An unavailable cell still carries its bolt; a cell outside the model in the circle leaves the answer open.
  const unavailable = await areaForecast(api(pinned, { rain: (x, y, h) => ({ mmh: 0, status: STATUS_UNAVAILABLE, bolt: Math.abs(x - east.x) <= 2 && Math.abs(y - east.y) <= 2 && h === 14 ? 1 : 0 }) }).client, ask({ radius_km: 30 }), options());
  if (unavailable.kind !== 'ok') throw new Error(unavailable.kind);
  expect(unavailable.storms).toMatchObject({ storm_bolts: 'some', levels_seen: ['dry_lightning'] });
  // Rain data missing with no bolt marked: a bolt there is not known.
  const missing = await areaForecast(api(pinned, { rain: (x, y) => ({ mmh: 0, status: Math.abs(x - east.x) <= 2 && Math.abs(y - east.y) <= 2 ? STATUS_UNAVAILABLE : STATUS_VALID }) }).client, ask({ radius_km: 30 }), options());
  if (missing.kind !== 'ok') throw new Error(missing.kind);
  expect(missing.storms).toMatchObject({ storm_bolts: 'not_known', closest: 'not_known' });
  // The closest bolt keeps its own level: dry lightning at 20 km, a thunderstorm 25 km further out.
  const far = cellOf(place.lat, place.lon + 45 / (111.195 * Math.cos(place.lat * Math.PI / 180)));
  const mixed = await areaForecast(api(pinned, { rain: (x, y, h) => h !== 14 ? { mmh: 0 } : Math.abs(x - east.x) <= 2 && Math.abs(y - east.y) <= 2 ? { mmh: 0, bolt: 1 }
    : Math.abs(x - far.x) <= 2 && Math.abs(y - far.y) <= 2 ? { mmh: 5, bolt: 2 } : { mmh: 0 } }).client, ask({ radius_km: 50 }), options());
  if (mixed.kind !== 'ok') throw new Error(mixed.kind);
  expect(mixed.storms).toMatchObject({ levels_seen: ['dry_lightning', 'thunderstorm'], closest: { km: 15, level: 'dry_lightning' } });
  const holed = await areaForecast(api(pinned, { rain: (x, y) => ({ mmh: 0, status: Math.abs(x - east.x) <= 2 && Math.abs(y - east.y) <= 2 ? STATUS_OUTSIDE : STATUS_VALID }) }).client, ask({ radius_km: 30 }), options());
  if (holed.kind !== 'ok') throw new Error(holed.kind);
  expect(holed.storms).toMatchObject({ storm_bolts: 'not_known', first_storm_hour_within_km: { 10: 'none', 25: 'not_known' } });
});

it('waits for a first storm hour where an earlier hour went unread, and counts the circle past the grid edge as unknown', async () => {
  const pinned = build(), here = cellOf(place.lat, place.lon);
  const weather: Weather = { rain: (x, y, h) => h === 12 ? { mmh: 0, status: STATUS_OUTSIDE } : Math.abs(x - here.x) <= 2 && Math.abs(y - here.y) <= 2 && h === 14 ? { mmh: 5, bolt: 2 } : { mmh: 0 } };
  const answer = await areaForecast(api(pinned, weather).client, ask({ radius_km: 20 }), options());
  if (answer.kind !== 'ok') throw new Error(answer.kind);
  expect(answer.storms).toMatchObject({ storm_bolts: 'some', first_storm_hour_within_km: { 10: 'not_known' }, closest: { km: 0, direction_from_place: 'here' } });
  // 4 km from the grid's west edge, about 45 % of a 20 km circle lies off the grid.
  const edge = await areaForecast(api(pinned, {}).client, ask({ lon: 7.05, radius_km: 20 }), options());
  if (edge.kind !== 'ok') throw new Error(edge.kind);
  expect(edge.basis.coverage_share).toBeGreaterThan(0.4);
  expect(edge.basis.coverage_share).toBeLessThan(0.7);
  expect(edge.storms).toMatchObject({ storm_bolts: 'not_known' });
  expect(edge.rain).toMatchObject({ wet_hours: 'not_known', wettest_hour: 'not_known', last_wet_hour_by_sector: { E: 'dry', W: 'not_known' } });
});

it('counts tiles the model does not store as outside it', async () => {
  // Tile 1 (x 64-127, y 0-63) holds most of the circle: masked, only its southern sliver (y 64 on) is in the model, and every hour is read.
  const answer = await areaForecast(api(build(), {}, { masked: [1] }).client, ask({ radius_km: 20 }), options());
  if (answer.kind !== 'ok') throw new Error(answer.kind);
  expect(answer.basis.coverage_share).toBeGreaterThan(0.03);
  expect(answer.basis.coverage_share).toBeLessThan(0.15);
  expect(answer.basis.hours_unread).toBe('none');
  expect(answer.storms).toMatchObject({ storm_bolts: 'not_known' });
});

const world: Grid = { kind: 'regular-latlon', width: 1440, height: 721, lon0: -180, lat0: 90, dx: 0.25, dy: -0.25, earthRadiusM: 6371000, wrapLongitude: true };

it('answers every rain sector on a coarse grid with a small circle', async () => {
  const answer = await areaForecast(api(build(world), {}).client, ask({ lat: 30, lon: 10, radius_km: 10, parts: ['rain'] }), options());
  if (answer.kind !== 'ok') throw new Error(answer.kind);
  expect(answer.rain).toMatchObject({ ring_resolution_km: 28, first_wet_hour_by_sector: Object.fromEntries(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'].map(name => [name, 'dry'])) });
});

it('reads a circle across the antimeridian on a global grid', async () => {
  const answer = await areaForecast(api(build(world), {}).client, ask({ lat: 60, lon: 179.9, radius_km: 100, parts: ['storms'] }), options());
  if (answer.kind !== 'ok') throw new Error(answer.kind);
  expect(answer.basis.coverage_share).toBe(1);
  expect(answer.storms).toMatchObject({ storm_bolts: 'none' });
});

it.each([-180, -90, 0])('keeps the same storm and rain geometry across the seam with origin %i°', async lon0 => {
  // Two wet columns at ±179.75°. The closer centre is 24.5 km away, less a 19.2 km half-diagonal.
  const grid = { ...world, lon0 }, centre = ((180 - lon0) / grid.dx) % grid.width;
  const { client, calls } = api(build(grid, [1]), { rain: x => {
    const wet = x === centre + 1 || x === (centre + grid.width - 1) % grid.width;
    return { mmh: wet ? 2 : 0, bolt: wet ? 2 : 0 };
  } });
  const answer = await areaForecast(client, ask({ lat: -17, lon: 179.98, radius_km: 45, parts: ['rain', 'storms'], detail: 'hours', include_night: true }), options());
  expect(answer).toMatchObject({
    basis: { coverage_share: 1, cell_km: 27.8, hours_unread: 'none' },
    storms: { hours: [{ nearest_km: 5, direction_from_place: 'W', flagged_share: 0.54, read_share: 1 }] },
    rain: { hours: [{ nearest_heavy_km: 5, direction_from_place: 'W', share_wet: 0.54, read_share: 1 }] }
  });
  expect(calls.length).toBeLessThanOrEqual(4);
});

it('reports a coarse storm cell covering the launch as here in both summaries', async () => {
  const { client } = api(build(world, [1]), { rain: () => ({ mmh: 2, bolt: 2 }) });
  const answer = await areaForecast(client, ask({ lat: -17, lon: 179.98, radius_km: 45, parts: ['rain', 'storms'], detail: 'hours', include_night: true }), options());
  expect(answer).toMatchObject({
    storms: { closest: { km: 0, direction_from_place: 'here' } },
    rain: { hours: [{ nearest_heavy_km: 0, direction_from_place: 'here' }] }
  });
});

it('uses native kilometres on projected and rotated fields', async () => {
  const rotated: Grid = { ...native, kind: 'rotated-latlon', lon0: -1, lat0: -0.5, dy: 0.01, southPoleLatDeg: -43.5, southPoleLonDeg: 8, wrapLongitude: false };
  for (const [grid, centre, km] of [[NORTHERN_LAMBERT, { lat: 40.2, lon: 44.5 }, 3], [rotated, place, 1.1]] as const) {
    const answer = await areaForecast(api(build(grid, [12]), {}).client, ask({ ...centre, radius_km: 10, parts: ['rain'] }), options());
    expect(answer).toMatchObject({ kind: 'ok', basis: { cell_km: km, coverage_share: 1 } });
  }
});

it('lists three convergence lines an hour, one per ridge, and counts the ones it leaves out', async () => {
  // Three parallel ridges of thin-line strength around the place at 14:00; the middle one has a bold core along it. The tracer draws
  // a line along each side of a ridge the box cuts, and the core's two sides lie along the thin ones: each ridge is still one line.
  // Further out, a patch with a bold core: the core is told on the patch, not counted apart.
  const { x: centre, y: middle } = cellOf(place.lat, place.lon), across = [-12, 0, 12].map(dx => centre + dx);
  const patch = (x: number, y: number, half: number) => Math.abs(x - centre - 24) <= half && Math.abs(y - middle) <= half;
  const at = async (mps: number) => {
    const answer = await areaForecast(api(build(), { convergence: (x, y, h) => ({ mps: h !== 12 ? 0 : patch(x, y, 2) || x === centre ? 2 * mps : across.some(ridge => Math.abs(x - ridge) <= 1) || patch(x, y, 8) ? mps : 0 }) }).client,
      ask({ radius_km: 40, parts: ['convergence'], detail: 'hours' }), options());
    if (answer.kind !== 'ok') throw new Error(answer.kind);
    return answer.convergence as { levels_mps: { thin: number; bold: number }; hours: { local_time: string; lines: unknown; more_lines?: number }[] };
  };
  const { levels_mps: { thin, bold } } = await at(0), { hours } = await at((thin + bold) / 2);
  expect(hours.find(row => row.local_time === '14:00')).toMatchObject({
    lines: [{ bold: false, axis: 'N-S', bold_core_km: expect.any(Number) }, { bold: false, axis: 'N-S' }, { bold: false, axis: 'N-S' }], more_lines: 1 });
  expect((hours.find(row => row.local_time === '14:00')!.lines as object[]).slice(1).every(line => !('bold_core_km' in line))).toBe(true);
  // An hour with no more lines than it lists has no count.
  expect(hours.filter(row => 'more_lines' in row)).toHaveLength(1);
});

it('keeps two ridges one cell apart as two lines', async () => {
  // Ridges three cells wide with one calm column between: the sides that face each other bound different ridges.
  const { x: centre } = cellOf(place.lat, place.lon);
  const answer = await areaForecast(api(build(), { convergence: (x, _y, h) => ({ mps: h === 12 && (Math.abs(x - centre) <= 1 || Math.abs(x - centre - 4) <= 1) ? 3 : 0 }) }).client,
    ask({ radius_km: 30, parts: ['convergence'], detail: 'hours' }), options());
  if (answer.kind !== 'ok') throw new Error(answer.kind);
  const row = (answer.convergence as { hours: { local_time: string; lines: unknown[]; more_lines?: number }[] }).hours.find(item => item.local_time === '14:00')!;
  expect(row.lines).toHaveLength(2);
  expect(row).not.toHaveProperty('more_lines');
});

it('keeps a diagonal ridge one cell wide as one line where the tracer joins its corners', async () => {
  // Cells touch only at corners: the tracer's saddle joins them when the cell's mean reaches the level, and so must the count.
  const { x: centre, y: middle } = cellOf(place.lat, place.lon), row = async (mps: number) => {
    const answer = await areaForecast(api(build(), { convergence: (x, y, h) => ({ mps: h === 12 && x - centre === y - middle ? mps : 0 }) }).client,
      ask({ radius_km: 30, parts: ['convergence'], detail: 'hours' }), options());
    if (answer.kind !== 'ok') throw new Error(answer.kind);
    return (answer.convergence as { levels_mps: { thin: number }; hours: { local_time: string; lines: unknown }[] });
  };
  const { levels_mps: { thin } } = await row(0), { hours } = await row(4.2 * thin);
  expect(hours.find(item => item.local_time === '14:00')!.lines).toEqual([expect.objectContaining({ axis: 'SE-NW' })]);
});

it('names a ridge that ends inside the box by the way it runs, its ends at its two tips', async () => {
  // A N-S ridge from beyond the box's north edge to the place: the tracer draws one U-shaped outline whose two ends sit side by side
  // on the north edge. A cross of two ridges is one line: its axis follows the longer arm.
  const { x: centre, y: middle } = cellOf(place.lat, place.lon), read = async (on: (x: number, y: number) => boolean) => {
    const answer = await areaForecast(api(build(), { convergence: (x, y, h) => ({ mps: h === 12 && on(x, y) ? 3 : 0 }) }).client,
      ask({ radius_km: 30, parts: ['convergence'], detail: 'hours' }), options());
    if (answer.kind !== 'ok') throw new Error(answer.kind);
    return (answer.convergence as { hours: { local_time: string; lines: { axis: string; ends: number[][] }[] }[] }).hours.find(item => item.local_time === '14:00')!.lines;
  };
  const [ridge, ...rest] = await read((x, y) => Math.abs(x - centre) <= 1 && y <= middle);
  expect(rest).toEqual([]);
  expect(ridge).toMatchObject({ axis: 'N-S' });
  const [north, south] = [...ridge!.ends].sort((a, b) => b[0]! - a[0]!);
  expect(north![0]! - south![0]!).toBeGreaterThan(0.25);
  expect(south![0]).toBeCloseTo(place.lat, 1);
  for (const end of ridge!.ends) expect(end[1]).toBeCloseTo(place.lon, 1);
  const cross = await read((x, y) => (Math.abs(x - centre) <= 1 && Math.abs(y - middle) <= 60) || (Math.abs(y - middle) <= 1 && Math.abs(x - centre - 6) <= 12));
  expect(cross).toEqual([expect.objectContaining({ axis: 'N-S' })]);
});

it('reads a long ridge wholly inside the box as a line, and a blob or a ring as a patch', async () => {
  // Every outline closes inside the box.
  const { x: centre, y: middle } = cellOf(place.lat, place.lon), read = async (on: (dx: number, dy: number) => boolean) => {
    const answer = await areaForecast(api(build(), { convergence: (x, y, h) => ({ mps: h === 12 && on(x - centre, y - middle) ? 3 : 0 }) }).client,
      ask({ radius_km: 30, parts: ['convergence'], detail: 'hours' }), options());
    if (answer.kind !== 'ok') throw new Error(answer.kind);
    return (answer.convergence as { hours: { local_time: string; lines: { axis: string; ends?: number[][]; centre?: number[] }[] }[] }).hours.find(item => item.local_time === '14:00')!.lines;
  };
  const km = (dx: number, dy: number) => Math.hypot(dx * 0.76, dy * 1.11);
  const [ridge, ...rest] = await read((dx, dy) => Math.abs(dx) <= 1 && Math.abs(dy) <= 20);
  expect(rest).toEqual([]);
  expect(ridge).toMatchObject({ axis: 'N-S' });
  expect(ridge).not.toHaveProperty('centre');
  const [north, south] = [...ridge!.ends!].sort((a, b) => b[0]! - a[0]!);
  expect(north![0]).toBeCloseTo(place.lat + 0.2, 1);
  expect(south![0]).toBeCloseTo(place.lat - 0.2, 1);
  // An L from 20 km north of the place down to it, then 20 km east: its ends are the two tips.
  const [bend] = await read((dx, dy) => (Math.abs(dx) <= 1 && dy >= -18 && dy <= 1) || (Math.abs(dy) <= 1 && dx >= -1 && dx <= 26));
  const tips = [...bend!.ends!].sort((a, b) => b[0]! - a[0]!);
  expect(tips[0]![0]).toBeCloseTo(place.lat + 0.18, 1);
  expect(tips[1]![1]).toBeCloseTo(place.lon + 0.26, 1);
  // A calm hole in a long ridge leaves it a line.
  const [holed] = await read((dx, dy) => Math.abs(dx) <= 4 && Math.abs(dy) <= 20 && !(Math.abs(dx) <= 1 && Math.abs(dy) <= 6));
  expect(holed).toMatchObject({ axis: 'N-S' });
  // Either side of the rule: an ellipse three times as long as wide is a line, one twice as long a patch.
  const ellipse = (a: number, b: number) => (dx: number, dy: number) => (dx * 0.76 / a) ** 2 + (dy * 1.11 / b) ** 2 <= 1;
  expect((await read(ellipse(4, 12)))[0]).toMatchObject({ axis: 'N-S' });
  // A disc, a lobed blob 20 km across, a 5 by 10 km ellipse and a ring.
  const lobed = (dx: number, dy: number) => km(dx, dy) <= 10 + 2 * Math.cos(6 * Math.atan2(dy * 1.11, dx * 0.76));
  for (const shape of [(dx: number, dy: number) => km(dx, dy) <= 8, lobed, ellipse(5, 10), (dx: number, dy: number) => km(dx, dy) >= 6 && km(dx, dy) <= 10]) {
    const [blob, ...others] = await read(shape);
    expect(others).toEqual([]);
    expect(blob).toMatchObject({ axis: 'patch', centre: [expect.closeTo(place.lat, 1), expect.closeTo(place.lon, 1)] });
  }
});

it('traces a convergence line through the circle and reads no-lift cells as not evaluated', async () => {
  const line = cellOf(place.lat, place.lon + 0.1);
  const weather: Weather = { convergence: (x, y, h) => Math.abs(x - line.x) <= 1 && h === 12 ? { mps: 3 } : { mps: 0, status: x < line.x - 20 ? STATUS_NO_LIFT : STATUS_VALID } };
  const answer = await areaForecast(api(build(), weather).client, ask({ radius_km: 30, parts: ['convergence'], detail: 'hours' }), options());
  if (answer.kind !== 'ok') throw new Error(answer.kind);
  expect(answer.convergence).toMatchObject({ available: true, line_hours: ['14:00'], not_known_hours: 'none' });
  expect(answer.convergence).toMatchObject({ longest_bold: { hour: '14:00', axis: 'N-S', direction_from_place: 'E' } });
  // Stable or showery air everywhere: the lines are not evaluated.
  const stable = await areaForecast(api(build(), { convergence: () => ({ mps: 0, status: STATUS_NO_LIFT }) }).client, ask({ radius_km: 30, parts: ['convergence'] }), options());
  if (stable.kind !== 'ok') throw new Error(stable.kind);
  expect(stable.convergence).toMatchObject({ line_hours: 'not_evaluated', not_evaluated_hours: [expect.stringMatching(/^0[56]:00-2[01]:00$/)], not_known_hours: 'none' });
  // A grid coarser than 12 km draws no lines.
  const coarse = await areaForecast(api(build({ ...native, width: 64, height: 32, dx: 0.25, dy: -0.25 }), {}).client, ask({ parts: ['convergence'] }), options());
  if (coarse.kind !== 'ok') throw new Error(coarse.kind);
  expect(coarse.convergence).toMatchObject({ available: false });
});

it('joins only consecutive steps on a day where the run turns 3-hourly, and sees no end of the run there', async () => {
  // Hourly to 12 UTC, then 15, 18, 21: bolts at 10 and 13 local are two separate hours.
  const bolt: Weather = { rain: (_x, _y, h) => h === 8 || h === 11 ? { mmh: 5, bolt: 2 } : { mmh: 0 } };
  const answer = await areaForecast(api(build(native, [...Array.from({ length: 13 }, (_, h) => h), 15, 18, 21, 24]), bolt).client, ask({ parts: ['storms'] }), options());
  if (answer.kind !== 'ok') throw new Error(answer.kind);
  expect(answer.basis).toMatchObject({ step_h: 3, after_run: 'none', before_run: 'none', hours_to: '23:00' });
  expect(answer.storms).toMatchObject({ bolt_hours: ['10:00', '13:00'] });
});

it('tells rain already falling from rain starting, within the radius asked', async () => {
  const answer = await areaForecast(api(build(), { rain: (_x, _y, h) => ({ mmh: h <= 3 ? 2 : 0 }) }).client, ask({ radius_km: 15, parts: ['rain'] }), options(start + 2.5 * HOUR));
  if (answer.kind !== 'ok') throw new Error(answer.kind);
  expect(answer.rain).toMatchObject({ wet_hours: ['05:00'], heavy_within_km: { km: 15, hours: ['05:00'] }, first_wet_hour_by_sector: { N: 'wet_at_start' }, last_wet_hour_by_sector: { N: '05:00' } });
});

it('names hours before and after the run, past hours, and days it cannot answer', async () => {
  // Frames 00-11 UTC only: the afternoon is after the run.
  const early = await areaForecast(api(build(native, 12), {}).client, ask({ parts: ['storms'] }), options());
  if (early.kind !== 'ok') throw new Error(early.kind);
  expect(early.basis).toMatchObject({ hours_from: '05:00', hours_to: '22:00', before_run: 'none', after_run: ['14:00-22:00'] });
  expect(early.storms).toMatchObject({ storm_bolts: 'not_known' });
  // Frames from 06 UTC: 05:00-07:00 local come before the run and are ahead, so a dry day is not known; once they are past it is.
  const late = await areaForecast(api(build(native, 18, 6), {}).client, ask({ parts: ['storms', 'rain'] }), options());
  if (late.kind !== 'ok') throw new Error(late.kind);
  expect(late.basis).toMatchObject({ hours_from: '05:00', before_run: ['05:00-07:00'], after_run: 'none' });
  expect(late).toMatchObject({ storms: { storm_bolts: 'not_known', bolt_hours: 'not_known' }, rain: { first_wet_hour_by_sector: { N: 'not_known' }, last_wet_hour_by_sector: { N: 'not_known' } } });
  const later = await areaForecast(api(build(native, 18, 6), {}).client, ask({ parts: ['storms', 'rain'] }), options(start + 6 * HOUR));
  if (later.kind !== 'ok') throw new Error(later.kind);
  expect(later.basis).toMatchObject({ past_hours: ['05:00-08:00'], before_run: 'none' });
  expect(later).toMatchObject({ storms: { storm_bolts: 'none' }, rain: { wet_hours: 'none', first_wet_hour_by_sector: { N: 'dry' }, last_wet_hour_by_sector: { N: 'dry' } } });
  // A run ending 13:00 local with rain at 10:00 local: the afternoon is after the run, so no sector is called dry after 10:00.
  const shower = await areaForecast(api(build(native, 12), { rain: (_x, _y, h) => ({ mmh: h === 8 ? 2 : 0 }) }).client, ask({ parts: ['rain'] }), options());
  if (shower.kind !== 'ok') throw new Error(shower.kind);
  expect(shower.rain).toMatchObject({ wet_hours: ['10:00'], first_wet_hour_by_sector: { N: '10:00' }, last_wet_hour_by_sector: { N: 'not_known' } });
  // At 12:30 UTC the bolt at 10 UTC is past; at 21:00 UTC (23:00 local) no hour is left.
  const bolt: Weather = { rain: (_x, _y, h) => h === 10 ? { mmh: 5, bolt: 2 } : { mmh: 0 } };
  const noon = await areaForecast(api(build(), bolt).client, ask({ parts: ['storms'] }), options(start + 12.5 * HOUR));
  if (noon.kind !== 'ok') throw new Error(noon.kind);
  expect(noon.basis.past_hours).toEqual(['05:00-14:00']);
  expect(noon.storms).toMatchObject({ storm_bolts: 'none' });
  const night = await areaForecast(api(build(), bolt).client, ask(), options(start + 21 * HOUR));
  if (night.kind !== 'ok') throw new Error(night.kind);
  expect(night).toMatchObject({ storms: { storm_bolts: 'no_hours_left' }, rain: { wet_hours: 'no_hours_left' }, convergence: { line_hours: 'no_hours_left' } });
  // At 13:30 UTC a run ending 11 UTC has no frame ahead, but its after-run steps are: not known, never no_hours_left.
  const ended = await areaForecast(api(build(native, 12), {}).client, ask(), options(start + 13.5 * HOUR));
  if (ended.kind !== 'ok') throw new Error(ended.kind);
  expect(ended).toMatchObject({ storms: { storm_bolts: 'not_known' }, rain: { wet_hours: 'not_known' }, convergence: { line_hours: 'not_known' } });
  expect(await areaForecast(api(build(), {}).client, ask({ date: '2026-06-30' }), options())).toMatchObject({ kind: 'past' });
  expect(await areaForecast(api(build(), {}).client, ask({ date: '2026-07-03' }), options())).toMatchObject({ kind: 'not_mapped', last_mapped_utc: '2026-07-01T23:00:00.000Z' });
});

it('lets four calls read at once and gives the fifth the first slot freed', async () => {
  const pinned = build();
  let free = () => {};
  const held = new Promise<void>(resolve => { free = resolve; });
  const busy = Array.from({ length: 4 }, () => areaForecast(api(pinned, {}, { hold: held }).client, ask({ radius_km: 10, parts: ['rain'] }), options()));
  await new Promise(resolve => setTimeout(resolve, 20));
  const fifth = areaForecast(api(pinned, {}).client, ask({ radius_km: 10, parts: ['rain'] }), options());
  free();
  for (const answer of await Promise.all([...busy, fifth])) expect(answer).toMatchObject({ kind: 'ok' });
  // The slots are free again.
  expect(await areaForecast(api(pinned, {}).client, ask({ radius_km: 10, parts: ['rain'] }), options())).toMatchObject({ kind: 'ok' });
});

it('recovers concurrency leases after TTL expiry and on signal abort without pinning AREA_CALLS', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const pinned = build();
  // Four abandoned calls whose `finally` never runs pin all four slots until their lease TTL elapses.
  let releaseAbandoned = () => {};
  const abandonedHold = new Promise<never>((_resolve, reject) => { releaseAbandoned = () => reject(new Error('done')); });
  let abandonedSettled = 0;
  const abandoned = Array.from({ length: 4 }, () => {
    const { client } = api(pinned, {});
    vi.spyOn(client, 'dataLayout').mockReturnValue(abandonedHold);
    return areaForecast(client, ask({ radius_km: 10, parts: ['rain'] }), options()).catch(() => {}).finally(() => { abandonedSettled++; });
  });
  try {
    await vi.advanceTimersByTimeAsync(20);
    const blocked = areaForecast(api(pinned, {}).client, ask({ radius_km: 10, parts: ['rain'] }), options()).catch(error => error);
    await vi.advanceTimersByTimeAsync(2_100);
    expect(await blocked).toBeInstanceOf(AreaBusyError);
    // Wall-clock advancement past AREA_MS + 1000 prunes the four expired leases even while all four abandoned calls remain unsettled.
    await vi.advanceTimersByTimeAsync(21_000);
    expect(await areaForecast(api(pinned, {}).client, ask({ radius_km: 10, parts: ['rain'] }), options())).toMatchObject({ kind: 'ok' });
    expect(abandonedSettled).toBe(0);
  } finally {
    releaseAbandoned();
    await Promise.all(abandoned);
  }

  // Aborting a caller's signal frees its lease immediately even if its work never settles.
  let releaseAborted = () => {};
  const abortedHold = new Promise<never>((_resolve, reject) => { releaseAborted = () => reject(new Error('done')); });
  let stuckSettled = 0;
  const controllers = Array.from({ length: 4 }, () => new AbortController());
  const stuck = controllers.map(controller => {
    const { client } = api(pinned, {});
    vi.spyOn(client, 'dataLayout').mockReturnValue(abortedHold);
    return areaForecast(client, ask({ radius_km: 10, parts: ['rain'] }), { ...options(), signal: controller.signal }).catch(() => {}).finally(() => { stuckSettled++; });
  });
  try {
    await vi.advanceTimersByTimeAsync(20);
    controllers[0]!.abort(new Error('client gone'));
    expect(await areaForecast(api(pinned, {}).client, ask({ radius_km: 10, parts: ['rain'] }), options())).toMatchObject({ kind: 'ok' });
    expect(stuckSettled).toBe(0);
  } finally {
    releaseAborted();
    await Promise.all(stuck);
  }
});

it('rejects a waiting caller immediately with signal.reason when aborted in pollWait', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const pinned = build();
  let releaseHeld = () => {};
  const held = new Promise<never>((_resolve, reject) => { releaseHeld = () => reject(new Error('done')); });
  const active = Array.from({ length: 4 }, () => {
    const { client } = api(pinned, {});
    vi.spyOn(client, 'dataLayout').mockReturnValue(held);
    return areaForecast(client, ask({ radius_km: 10, parts: ['rain'] }), options()).catch(() => {});
  });
  try {
    await vi.advanceTimersByTimeAsync(20);
    const waitController = new AbortController();
    const reason = new Error('caller cancelled while waiting');
    const waiting = areaForecast(api(pinned, {}).client, ask({ radius_km: 10, parts: ['rain'] }), { ...options(), signal: waitController.signal }).catch(error => error);
    await vi.advanceTimersByTimeAsync(50);
    waitController.abort(reason);
    const caught = await waiting;
    expect(caught).toBe(reason);
    expect(caught).not.toBeInstanceOf(AreaBusyError);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    releaseHeld();
    await Promise.all(active);
  }
  expect(await areaForecast(api(pinned, {}).client, ask({ radius_km: 10, parts: ['rain'] }), options())).toMatchObject({ kind: 'ok' });
});

it('preserves share() non-zero and non-one bounds on rain.wettest_hour.share_wet', async () => {
  const pinned = build(), here = cellOf(place.lat, place.lon);
  // One wet cell out of > 2,000 lattice points (< 0.004, finer than 1/250): must stay 0.01, never double-round to 0.
  const sparse = await areaForecast(api(pinned, { rain: (x, y, h) => ({ mmh: h === 12 && x === here.x && y === here.y ? 2 : 0 }) }).client, ask({ radius_km: 10, parts: ['rain'], detail: 'hours' }), options());
  if (sparse.kind !== 'ok') throw new Error(sparse.kind);
  expect(sparse.rain).toMatchObject({ wet_hours: ['14:00'], wettest_hour: { hour: '14:00', share_wet: 0.01 } });
  const sparseRow = (sparse.rain as { hours?: Array<{ local_time: string; share_wet: unknown }> }).hours?.find(row => row.local_time === '14:00');
  expect(sparseRow?.share_wet).toBe(0.01);

  // All cells wet except one (< 0.004 dry, > 249/250 wet): must stay 0.99, never double-round to 1.
  const nearlyAll = await areaForecast(api(pinned, { rain: (x, y, h) => ({ mmh: h === 12 && !(x === here.x && y === here.y) ? 2 : 0 }) }).client, ask({ radius_km: 10, parts: ['rain'], detail: 'hours' }), options());
  if (nearlyAll.kind !== 'ok') throw new Error(nearlyAll.kind);
  expect(nearlyAll.rain).toMatchObject({ wet_hours: ['14:00'], wettest_hour: { hour: '14:00', share_wet: 0.99 } });
  const nearlyAllRow = (nearlyAll.rain as { hours?: Array<{ local_time: string; share_wet: unknown }> }).hours?.find(row => row.local_time === '14:00');
  expect(nearlyAllRow?.share_wet).toBe(0.99);
});

it('clamps polar circleBox to [-90, 90] and [-180, 180] and reads near the pole via auto', async () => {
  const northCap = circleBox({ lat: 89.5, lon: 10 }, 150);
  expect(northCap[0]).toBe(-180);
  expect(northCap[2]).toBe(180);
  expect(northCap[3]).toBe(90);
  expect(northCap[1]).toBeGreaterThanOrEqual(-90);
  expect(northCap[1]).toBeLessThan(89.5);

  // High-latitude box that stays south of 90° but wraps ≥ 180° in longitude still spans [-180, 180] instead of collapsing.
  const highLatWrap = circleBox({ lat: 89.5, lon: 45 }, 50);
  expect(highLatWrap[0]).toBe(-180);
  expect(highLatWrap[2]).toBe(180);
  expect(highLatWrap[1]).toBeGreaterThanOrEqual(-90);
  expect(highLatWrap[3]).toBeLessThanOrEqual(90);

  const southCap = circleBox({ lat: -89.5, lon: -120 }, 150);
  expect(southCap[0]).toBe(-180);
  expect(southCap[1]).toBe(-90);
  expect(southCap[2]).toBe(180);
  expect(southCap[3]).toBeGreaterThan(-89.5);
  expect(southCap[3]).toBeLessThanOrEqual(90);

  const global: Grid = { kind: 'regular-latlon', width: 1440, height: 721, lon0: -180, lat0: 90, dx: 0.25, dy: -0.25, earthRadiusM: 6371000, wrapLongitude: true };
  for (const lat of [89.5, -89.999, -90]) {
    const { client } = api(build(global), {});
    vi.spyOn(client, 'catalog').mockResolvedValue([]);
    const answer = await areaForecast(client, { lat, lon: 10, date, radius_km: 150, model: 'auto', parts: ['storms', 'rain'] }, options());
    if (answer.kind !== 'ok') throw new Error(answer.kind);
    expect(answer.basis.coverage_share).toBe(1);
    expect(answer.storms).toMatchObject({ storm_bolts: 'none' });
    expect(answer.rain).toMatchObject({ available: true, wet_hours: 'none' });
  }
});

it('reads thermal velocity only on request, by compass sector and daylight hour, within the area budget', async () => {
  const pinned = build(), here = cellOf(place.lat, place.lon);
  const { client, calls } = api(pinned, { lift: (x, y, h) => {
    if (h === 13 || (h === 14 && y < here.y)) return { mps: 3, status: STATUS_UNAVAILABLE };
    if (x < here.x) return { mps: 0 };
    return { mps: 1.23 };
  } });
  const defaults = await areaForecast(client, ask({ radius_km: 20 }), options());
  expect(defaults).not.toHaveProperty('lift');
  expect(calls.some(path => path.includes('thermal-velocity'))).toBe(false);
  calls.length = 0;
  const result = await areaForecast(client, ask({ parts: ['lift'], radius_km: 20, include_night: true }), options(start + HOUR * 11));
  expect(calls.length).toBeLessThanOrEqual(40);
  expect(calls.some(path => path.includes('thermal-velocity'))).toBe(true);
  expect(calls.some(path => path.includes('precip-rate') || path.includes('bl-convergence'))).toBe(false);
  if (result.kind !== 'ok' || !result.lift?.available || !Array.isArray(result.lift.bands)) throw new Error('lift missing');
  expect(result.lift).toMatchObject({ sectors: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'], cell_km: 1.1, not_known_hours: ['15:00'] });
  const bands = result.lift.bands;
  expect(bands[0]!.local_time).toBe('14:00');
  expect(bands[0]!.median_w_star_mps[2]).toBe(1.2);
  expect(bands[0]!.median_w_star_mps[6]).toBe(0);
  expect(bands[1]!.median_w_star_mps).toEqual(Array(8).fill('not_known'));
  expect(bands[1]!.read_share).toEqual(Array(8).fill(0));
  expect(bands[2]!.read_share[2]).toBeGreaterThan(0);
  expect(bands[2]!.read_share[2]).toBeLessThan(1);
  expect(bands.at(-1)!.local_time).toBe('21:00');
});

it('reports missing lift fields and unread daylight without substituting a zero', async () => {
  const pinned = build(), req = ask({ parts: ['lift'], radius_km: 20 });
  const failed = await areaForecast(api(pinned, {}, { failSeries: 503 }).client, req, options());
  expect(failed).toMatchObject({ kind: 'ok', lift: { available: false, reason: 'unread' } });
  delete pinned.manifest.mapData;
  const absent = await areaForecast(api(pinned, {}).client, req, options());
  expect(absent).toMatchObject({ kind: 'ok', lift: { available: false, reason: 'no_map_data' } });
});

it('prevents a stream of single-lease calls from starving a waiting two-lease call and honours longer waits', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const releases: Array<() => void> = [];
  const hold = () => new Promise<void>(resolve => { releases.push(resolve); });
  const order: string[] = [];

  // Hold 3 single-lease slots.
  const active = Array.from({ length: 3 }, () => slot(signal, hold));
  // Queue a 2-lease caller with a 20 s wait (cannot fit in 1 free lease).
  const route = slot(signal, async () => { order.push('route'); }, { leases: 2, waitMs: 20_000 });
  // First 1-lease caller may backfill the idle 4th lease once; the next must queue behind `route`.
  const backfill = slot(signal, async () => { order.push('backfill'); await hold(); });
  const queued = slot(signal, async () => { order.push('queued'); });

  // While 4 leases are held, `queued` stays behind `route`.
  await vi.advanceTimersByTimeAsync(1_000);
  expect(order).toEqual(['backfill']);
  // Free only the backfill slot (3 leases held, 1 idle): `queued` must NOT bypass `route` a second time.
  releases[3]!();
  await vi.advanceTimersByTimeAsync(50);
  expect(order).toEqual(['backfill']);
  // Free one of the first 3 so 2 leases are free: `route` starts ahead of `queued`, then `queued` follows once `route` completes.
  releases[0]!();
  await vi.advanceTimersByTimeAsync(50);
  expect(order).toEqual(['backfill', 'route', 'queued']);
  for (const free of releases.slice(1, 3)) free();
  await Promise.all([...active, route, backfill, queued]);

  // A 2-lease caller with a 20 s wait survives past AREA_WAIT_MS (2 s) while all 4 leases are held.
  const fullReleases: Array<() => void> = [];
  const full = Array.from({ length: 4 }, () => slot(signal, () => new Promise<void>(resolve => { fullReleases.push(resolve); })));
  let started = false;
  const patient = slot(signal, async () => { started = true; }, { leases: 2, waitMs: 20_000 });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(started).toBe(false);
  fullReleases[0]!();
  fullReleases[1]!();
  await vi.advanceTimersByTimeAsync(50);
  expect(started).toBe(true);
  fullReleases[2]!();
  fullReleases[3]!();
  await Promise.all([...full, patient]);
});
