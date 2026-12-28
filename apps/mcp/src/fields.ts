import { ApiError, copyFieldChunk, placeTiles, tileCellsForBounds, validateFieldChunk, type FieldMosaic, type PinnedBuild } from '@av/client';
import { seriesMatchesBuild } from '@av/client/series';
import { prepareGridGeometry, type GeographicBounds, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { STATUS_OUTSIDE, type LayerId } from '@av/contracts/layers';
import { decodeTileMask, FIELD_CELL_BYTES, FIELD_CHUNK_BYTES, FIELD_TILE_SIZE, WIND_INDEX_ENTRIES, WIND_SPAN_MAX_TILES, fieldKind, fieldLayout, fieldLevelOffsets, type FrameLayout } from '@av/contracts/wind-data';
import { untransposeSeriesWindow, type WindSeriesLayout } from '@av/contracts/wind-series';
import type { LaunchClient } from './upstream.ts';

/** One field to read over a box for some frames: at the finest level whose padded box fits `maxCells` a side, or native cells only. */
interface FieldAsk {
  readonly layer: LayerId;
  readonly bounds: GeographicBounds;
  readonly frames: readonly string[];
  readonly maxCells: number;
  readonly native?: boolean;
}

/** A frame's mosaic and which of its texels arrived: a texel never read is unknown. */
interface FieldFrame { readonly mosaic: FieldMosaic; readonly read: Uint8Array }

/** One field as read: its level and box, the box texels a stored tile covers (the rest lie outside the model), and the frames that arrived in part or whole. */
export interface FieldRead {
  readonly layer: LayerId;
  readonly stride: number;
  readonly box: { readonly originX: number; readonly originY: number; readonly width: number; readonly height: number; readonly stride: number };
  readonly covered: Uint8Array;
  readonly frames: ReadonlyMap<string, FieldFrame>;
}

/** Why a field could not be read at all: the run has no map fields, an older run lacks this one, the box fits no level, or time or requests ran out. */
export type FieldMissing = { readonly layer: LayerId; readonly missing: 'no-map-data' | 'no-field' | 'too-large' | 'outside' | 'unread' };

/** Tile-windows (one tile of one field over one series window) a pack holds: three fill 442 KiB of the 512 KiB a pack allows. */
const RUNS_PER_PACK = 3;
/** Packs in flight at once: four cold reads took 1.3 s together, one alone 0.7-0.9 s (Dec 27). */
const PARALLEL = 4;

interface Plan {
  readonly ask: FieldAsk;
  readonly kind: string;
  readonly first: number;
  readonly stride: number;
  readonly scale: number;
  readonly offset: number;
  readonly slots: readonly number[];
  readonly placements: ReturnType<typeof placeTiles>['placements'];
  readonly box: ReturnType<typeof placeTiles>['box'];
  readonly covered: Uint8Array;
  readonly out: Map<string, FieldFrame>;
}

/**
 * The cells of `bounds` on `grid` at `stride`, padded by two cells a side as the tile search pads them, or null where the
 * box leaves the grid's projection. Longitudes are unwrapped around the box's middle so a wrapped grid's seam does not widen it.
 */
export function boxCells(grid: Grid, geometry: GridGeometry, bounds: GeographicBounds, stride: number): { width: number; height: number } | null {
  const [west, south, east, north] = bounds, span = west <= east ? east - west : east + 360 - west;
  const xs: number[] = [], ys: number[] = [];
  for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
    const point = geometry.geographicToGrid(south + (north - south) * i / 8, ((west + span * j / 8 + 540) % 360) - 180);
    if (!point) return null;
    xs.push(point.x); ys.push(point.y);
  }
  if (grid.wrapLongitude) {
    const middle = xs[40]!;
    for (let i = 0; i < xs.length; i++) xs[i] = xs[i]! - grid.width * Math.round((xs[i]! - middle) / grid.width);
  }
  const cells = (values: number[]) => Math.ceil((Math.max(...values) - Math.min(...values)) / stride) + 1 + 4;
  return { width: cells(xs), height: cells(ys) };
}

/** The level and tiles `ask` reads, or why none fits. */
function plan(ask: FieldAsk, layout: FrameLayout, grid: Grid, geometry: GridGeometry): Plan | FieldMissing {
  const field = layout.fields?.find(item => item.layer === ask.layer);
  if (!field) return { layer: ask.layer, missing: 'no-field' };
  const offsets = fieldLevelOffsets(grid, field.levels);
  for (const [index, level] of field.levels.entries()) {
    if (ask.native && level.stride !== 1) break;
    const box = boxCells(grid, geometry, ask.bounds, level.stride);
    if (!box) return { layer: ask.layer, missing: 'outside' };
    if (box.width > ask.maxCells || box.height > ask.maxCells) continue;
    const mask = decodeTileMask(level.mask, fieldLayout(grid, level.stride).total) ?? undefined;
    const cells = tileCellsForBounds(grid, ask.bounds, FIELD_TILE_SIZE * level.stride, 2 * level.stride, mask, 16);
    if (!cells) continue;
    if (!cells.length) return { layer: ask.layer, missing: 'outside' };
    const placed = placeTiles(cells, FIELD_TILE_SIZE, Math.ceil(grid.width / level.stride), Math.ceil(grid.height / level.stride), grid.wrapLongitude);
    const covered = new Uint8Array(placed.box.width * placed.box.height);
    for (const tile of placed.placements) for (let row = 0; row < tile.rows; row++) covered.fill(1, (tile.y - placed.box.y + row) * placed.box.width + tile.x - placed.box.x, (tile.y - placed.box.y + row) * placed.box.width + tile.x - placed.box.x + tile.columns);
    return { ask, kind: fieldKind(field.layer), first: offsets[index]!, stride: level.stride, scale: field.scale, offset: field.offset,
      slots: cells.map(cell => cell.slot), ...placed, covered, out: new Map() };
  }
  return { layer: ask.layer, missing: 'too-large' };
}

/** Copies one verified chunk into `plan`'s mosaic of `frame` at tile `slot`, as `FieldMapSource` assembles a mosaic. */
function place(plan: Plan, build: PinnedBuild, frame: string, slot: number, view: DataView): void {
  const { box } = plan, at = plan.slots.indexOf(slot), tile = plan.placements[at];
  if (!tile) return;
  let entry = plan.out.get(frame);
  if (!entry) {
    const texels = box.width * box.height;
    const mosaic: FieldMosaic = { buildId: build.manifest.buildId, frame, layer: plan.ask.layer, stride: plan.stride, originX: box.x, originY: box.y,
      width: box.width, height: box.height, scale: plan.scale, offset: plan.offset, values: new Uint16Array(texels),
      flags: new Uint8Array(texels).fill(STATUS_OUTSIDE), bytes: texels * FIELD_CELL_BYTES, release() {} };
    plan.out.set(frame, entry = { mosaic, read: new Uint8Array(texels) });
  }
  copyFieldChunk(entry.mosaic, tile, view, entry.read);
}

/** Runs `decode`; a malformed chunk leaves its texels unread. */
function decoded(decode: () => void): void {
  try { decode(); } catch { /* unread */ }
}

/** Runs `tasks` `PARALLEL` at a time. */
async function pool(tasks: ReadonlyArray<() => Promise<void>>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, tasks.length) }, async () => { while (next < tasks.length) await tasks[next++]!(); }));
}

/**
 * Groups each item's tile `slots` into contiguous `framePack` spans that stay inside one `WIND_INDEX_ENTRIES`-tile
 * shard page and at most `WIND_SPAN_MAX_TILES` tiles each. @internal
 */
export function framePackSpans<T extends { readonly first: number }>(items: Iterable<readonly [T, Iterable<number>]>): Array<{ plan: T; slots: number[] }> {
  const spans: Array<{ plan: T; slots: number[] }> = [];
  for (const [item, wanted] of items) {
    const sorted = [...wanted].sort((a, b) => a - b);
    for (const slot of sorted) {
      const last = spans.at(-1);
      if (last && last.plan === item && last.slots.at(-1) === slot - 1
        && Math.floor((item.first + slot) / WIND_INDEX_ENTRIES) === Math.floor((item.first + last.slots[0]!) / WIND_INDEX_ENTRIES)
        && last.slots.length < WIND_SPAN_MAX_TILES) last.slots.push(slot);
      else spans.push({ plan: item, slots: [slot] });
    }
  }
  return spans;
}

/** 404 or 400: this copy or this API lacks the pack, so the frame packs may still hold it. Anything else leaves the hours unread. */
const absent = (error: unknown) => error instanceof ApiError && (error.status === 404 || error.status === 400);

/**
 * Reads `asks` from the run's map fields: the series copy's packs (a tile over 12 frames each), `RUNS_PER_PACK` to a request,
 * `PARALLEL` at a time, each decoded as it arrives; a window the copy lacks (404 or 400) by one frame pack an hour. A read
 * that fails otherwise, is cut off by `signal`, or would pass `limit` requests of `api`'s meter is left unread.
 */
export async function readFields(api: LaunchClient, build: PinnedBuild, asks: readonly FieldAsk[], limit: number, signal: AbortSignal): Promise<Array<FieldRead | FieldMissing>> {
  const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid;
  const none = (missing: FieldMissing['missing']) => asks.map(ask => ({ layer: ask.layer, missing }));
  if (!build.manifest.mapData || !grid) return none('no-map-data');
  // Each request may retry once, so it holds two units until it settles: the meter (or, unmetered, two a request) never passes `limit`.
  const start = api.meter?.units ?? 0;
  let held = 0, sent = 0;
  const metered = async <T>(request: () => Promise<T>): Promise<T | null> => {
    const used = api.meter ? api.meter.units - start : sent - held;
    if (signal.aborted || used + held + 2 > limit) return null;
    held += 2; sent += 2;
    try { return await request(); } finally { held -= 2; }
  };
  let layout: FrameLayout | null;
  try { layout = await metered(() => api.dataLayout(build, signal)); }
  catch (error) {
    // 404 where the run's frames differ in layout, 409 without map data.
    if (error instanceof ApiError && (error.status === 404 || error.status === 409)) return none('no-map-data');
    throw error;
  }
  if (!layout) return none('unread');
  const geometry = prepareGridGeometry(grid), plans = asks.map(ask => plan(ask, layout, grid, geometry));
  const live = plans.filter((item): item is Plan => 'out' in item);
  let series: WindSeriesLayout | null = null, seriesFailed = false;
  if (live.length) {
    try { series = await metered(() => api.seriesLayout(build, signal)); }
    catch { seriesFailed = true; }
  }
  if (series && !seriesMatchesBuild(series, build)) series = null;

  // Frame → plan → tile slots to read from that frame's pack.
  const fallback = new Map<string, Map<Plan, Set<number>>>();
  const fallBack = (item: Plan, frames: Iterable<string>, slots: readonly number[]) => {
    for (const frame of frames) {
      const plans = fallback.get(frame) ?? new Map<Plan, Set<number>>(), set = plans.get(item) ?? new Set<number>();
      for (const slot of slots) set.add(slot);
      plans.set(item, set); fallback.set(frame, plans);
    }
  };
  type Run = { plan: Plan; window: number; slot: number; frames: readonly string[] };
  const runs: Run[] = [];
  for (const item of live) {
    const spec = series?.kinds.find(kind => kind.kind === item.kind && kind.chunkBytes === FIELD_CHUNK_BYTES);
    if (!series || !spec) { if (!seriesFailed) fallBack(item, item.ask.frames, item.slots); continue; }
    const windows = new Set(item.ask.frames.map(frame => Math.floor(series!.frames.indexOf(frame) / spec.window)).filter(window => window >= 0));
    for (const window of windows) for (const slot of item.slots) runs.push({ plan: item, window, slot, frames: series.frames.slice(window * spec.window, (window + 1) * spec.window) });
  }
  // A fixed order, so the same ask names the same packs and the API's cache serves the second caller; windows first, so a
  // read cut by `limit` loses the late hours of every field together.
  runs.sort((a, b) => a.window - b.window || a.plan.kind.localeCompare(b.plan.kind) || a.slot - b.slot);
  const packs: Run[][] = [];
  for (const run of runs) {
    const last = packs.at(-1);
    if (last && last.length < RUNS_PER_PACK) last.push(run);
    else packs.push([run]);
  }
  await pool(packs.map(pack => async () => {
    const bytes = pack.reduce((sum, run) => sum + run.frames.length * FIELD_CHUNK_BYTES, 0);
    let body: Uint8Array | null;
    try { body = await metered(() => api.seriesPack(build, pack.map(run => `${run.plan.kind}:${run.window}:${run.plan.first + run.slot}`).join(','), bytes, signal)); }
    catch (error) {
      if (absent(error)) for (const run of pack) fallBack(run.plan, run.frames.filter(frame => run.plan.ask.frames.includes(frame)), [run.slot]);
      return;
    }
    if (!body) return;
    let offset = 0;
    for (const run of pack) {
      const size = run.frames.length * FIELD_CHUNK_BYTES, window = body.subarray(offset, offset + size);
      offset += size;
      decoded(() => {
        const major = untransposeSeriesWindow(window, run.frames.length, FIELD_CELL_BYTES);
        run.frames.forEach((frame, index) => {
          if (run.plan.ask.frames.includes(frame)) place(run.plan, build, frame, run.slot, validateFieldChunk(major.subarray(index * FIELD_CHUNK_BYTES, (index + 1) * FIELD_CHUNK_BYTES)));
        });
      });
    }
  }));
  await pool([...fallback].map(([frame, items]) => async () => {
    const spans = framePackSpans(items);
    const tiles = spans.reduce((sum, span) => sum + span.slots.length, 0);
    let body: Uint8Array | null;
    try {
      body = await metered(() => api.framePack(build, frame, spans.map(({ plan: item, slots }) => `${item.kind}:${item.first + slots[0]!}-${item.first + slots.at(-1)!}`).join(','), tiles * FIELD_CHUNK_BYTES, signal));
    } catch { return; }
    if (!body) return;
    let at = 0;
    for (const { plan: item, slots } of spans) for (const slot of slots) {
      const chunk = body.subarray(at, at + FIELD_CHUNK_BYTES);
      at += FIELD_CHUNK_BYTES;
      decoded(() => place(item, build, frame, slot, validateFieldChunk(chunk)));
    }
  }));
  return plans.map(item => 'out' in item
    ? { layer: item.ask.layer, stride: item.stride, box: { originX: item.box.x, originY: item.box.y, width: item.box.width, height: item.box.height, stride: item.stride }, covered: item.covered, frames: item.out }
    : item);
}
