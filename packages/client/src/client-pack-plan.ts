import type { GeographicBounds, Grid } from '@av/contracts/geometry';
import { decodeTileMask, fieldKind, fieldLevelOffsets, fieldLayout, FIELD_CHUNK_BYTES, FIELD_TILE_SIZE, liftOverviewLayout, LIFT_OVERVIEW_TILE_SIZE,
  overviewChunkId, windLayout, windOverviewLayout, WIND_OVERVIEW_MODES, WIND_OVERVIEW_TILE_SIZE, type FrameLayout } from '@av/contracts/wind-data';
import { MAX_CHUNKS, tileCellsForBounds } from './client-wind-sampling.ts';
import { spanStripe } from './client-wind-transport.ts';

/** One stored chunk of a frame: the `{kind}/{tile}` the map requests, and its size. */
export interface PackTile { readonly kind: string; readonly tile: number; readonly bytes: number }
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
    for (const cell of cells) for (let mode = 0; mode < WIND_OVERVIEW_MODES; mode++) add(`overview-${level.stride}`, overviewChunkId(mode, cell.slot, shape.tiles), shape.chunkBytes);
    if (cells.length <= MAX_CHUNKS) break;
  }
  for (const field of layout.fields ?? []) {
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
