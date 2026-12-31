import { boundsOverlap, type GeographicBounds, type Grid } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import { decodeTileMask, fieldKind, fieldLevelOffsets, fieldLayout, FIELD_CHUNK_BYTES, FIELD_TILE_SIZE, liftOverviewLayout, MAP_ONLY_FIELDS, LIFT_OVERVIEW_TILE_SIZE,
  overviewChunkId, windLayout, windOverviewLayout, WIND_OVERVIEW_TILE_SIZE, WIND_PACK_MAX_BYTES, type FrameLayout } from '@av/contracts/wind-data';
import { frameSpan } from '@av/contracts/paths';
import type { Rollback } from './client-rollback.ts';
import { MAX_CHUNKS, tileCellsForBounds } from './client-wind-tiles.ts';
import { spanStripe } from './client-wind-transport.ts';

export interface CatalogEntry extends Rollback { readonly available: boolean; readonly nominalDxMeters?: number; readonly bounds?: GeographicBounds }

const PACK_MODELS = 3;
const isGlobal = (bounds: GeographicBounds | undefined): boolean => !bounds || bounds[2] - bounds[0] >= 359;

/** The models a pack of `bounds` holds, finest first: the `PACK_MODELS` finest that reach it, and the finest global model when none of those is global. */
export function packModels(catalog: readonly CatalogEntry[], bounds: GeographicBounds): CatalogEntry[] {
  const reach = catalog.filter(entry => entry.available && entry.latestBuildId && (isGlobal(entry.bounds) || boundsOverlap(entry.bounds, bounds)))
    .sort((a, b) => (a.nominalDxMeters ?? Infinity) - (b.nominalDxMeters ?? Infinity));
  const picked = reach.slice(0, PACK_MODELS), fallback = reach.find(entry => isGlobal(entry.bounds));
  return fallback && !picked.includes(fallback) ? [...picked, fallback] : picked;
}

/** One stored chunk of a frame: the `{kind}/{tile}` the map requests, and its size. */
interface PackTile { readonly kind: string; readonly tile: number; readonly bytes: number }
/** Consecutive chunks of one kind fetched as `{kind}/{first}-{last}`, or `{kind}/{first}` when `first === last`. */
export interface PackSpan { readonly kind: string; readonly first: number; readonly last: number; readonly bytes: number }

interface PackPlanOptions {
  /** Areas that also hold native wind columns (`wind`), the detail a zoomed-in wind view draws. */
  readonly detail?: readonly GeographicBounds[];
}

/**
 * The chunks of one frame that views loaded inside `bounds` request: fine cells, each lift and
 * scalar field level, and every height of the wind overview levels such views select. Native wind
 * joins for the `detail` areas. `bounds` is a load box: the app pads its camera before loading, so
 * a camera near the edge also asks for chunks beyond this list. Chunks come sorted by kind, then tile.
 */
export function packTiles(layout: FrameLayout, grids: { native: Grid; fine: Grid }, bounds: GeographicBounds, options: PackPlanOptions = {}): PackTile[] {
  const [west, south, east, north] = bounds;
  if (!bounds.every(Number.isFinite) || south < -90 || north > 90 || south > north || Math.abs(west) > 180 || Math.abs(east) > 180 || (west <= east ? east - west : east + 360 - west) > 180) throw new RangeError('Invalid pack bounds');
  const { native, fine } = grids, tiles = new Map<string, PackTile>();
  const add = (kind: string, tile: number, bytes: number) => { tiles.set(`${kind}/${tile}`, { kind, tile, bytes }); };
  const cover = (grid: Grid, area: GeographicBounds, size: number, padding: number, mask: string | undefined, total: number) =>
    tileCellsForBounds(grid, area, size, padding, decodeTileMask(mask, total) ?? undefined, Infinity)!;

  for (const level of layout.lift) {
    const shape = liftOverviewLayout(fine, level.stride);
    // Level 2 tiles are the fine tiles, so level 2 shares the fine mask.
    for (const cell of cover(fine, bounds, LIFT_OVERVIEW_TILE_SIZE * level.stride, 2 * level.stride, level.stride === 2 ? layout.fineMask : level.mask, shape.total)) add(`lift-${level.stride}`, cell.slot, shape.chunkBytes);
  }
  // The wind source loads the finest overview level whose view fits `MAX_CHUNKS` tiles, so coarser levels join until one fits the whole pack.
  for (const level of layout.overview ?? []) {
    const shape = windOverviewLayout(native, level.stride), cells = cover(native, bounds, WIND_OVERVIEW_TILE_SIZE * level.stride, 2 * level.stride, undefined, shape.tiles);
    for (const cell of cells) for (let mode = 0; mode < shape.modes; mode++) add(`overview-${level.stride}`, overviewChunkId(mode, cell.slot, shape.tiles), shape.chunkBytes);
    if (cells.length <= MAX_CHUNKS) break;
  }
  for (const field of layout.fields ?? []) {
    if (MAP_ONLY_FIELDS.has(field.layer as LayerId)) continue;
    const offsets = fieldLevelOffsets(native, field.levels);
    for (const [index, level] of field.levels.entries()) {
      for (const cell of cover(native, bounds, FIELD_TILE_SIZE * level.stride, 2 * level.stride, level.mask, fieldLayout(native, level.stride).total)) add(fieldKind(field.layer), offsets[index]! + cell.slot, FIELD_CHUNK_BYTES);
    }
  }
  const fineShape = windLayout(fine.width, fine.height, layout.fineTileSize), wind = windLayout(native.width, native.height, layout.tileSize, layout.levels);
  for (const cell of cover(fine, bounds, layout.fineTileSize, 2, layout.fineMask, fineShape.total)) add('fine', cell.slot, fineShape.chunkBytes);
  for (const area of options.detail ?? []) {
    for (const cell of cover(native, area, layout.tileSize, 2, layout.windMask, wind.total)) add('wind', cell.slot, wind.chunkBytes);
  }
  return [...tiles.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.tile - b.tile);
}

/** `tiles` (sorted by kind, then tile) as the span requests the map transport would send: runs inside one aligned stripe. */
export function packSpans(tiles: readonly PackTile[]): PackSpan[] {
  const spans: PackSpan[] = [];
  for (const { kind, tile, bytes } of tiles) {
    const last = spans.at(-1), stripe = spanStripe(bytes);
    if (last && last.kind === kind && last.last + 1 === tile && Math.floor(tile / stripe) === Math.floor(last.first / stripe)) spans[spans.length - 1] = { ...last, last: tile };
    else spans.push({ kind, first: tile, last: tile, bytes });
  }
  return spans;
}

export const spanBytes = (span: PackSpan): number => (span.last - span.first + 1) * span.bytes;
export const packSpan = ({ kind, first, last }: PackSpan) => frameSpan(kind, first, last);

/** Leave room under the API's 32 spans and 2,048 characters. Frame packs use half the byte limit per lane. */
export const PACK_SPANS = 24;
const PACK_BYTES = WIND_PACK_MAX_BYTES / 2, PACK_QUERY = 1_800;

/** The downloader and the size probe must group the same spans. A large span goes alone. */
export function batchFrameSpans<T extends PackSpan>(spans: readonly T[]): T[][] {
  const batches: T[][] = [];
  for (let from = 0; from < spans.length;) {
    let to = from, bytes = 0, query = 0;
    while (to < spans.length && to - from < PACK_SPANS && (bytes += spanBytes(spans[to]!)) <= PACK_BYTES && (query += packSpan(spans[to]!).length + 1) <= PACK_QUERY) to++;
    const batch = spans.slice(from, Math.max(to, from + 1));
    from += batch.length;
    batches.push(batch);
  }
  return batches;
}
