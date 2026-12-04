import type { GeographicBounds, Grid } from '@av/contracts/geometry';
import { decodeTileMask, fieldKind, fieldLevelOffsets, fieldLayout, FIELD_CHUNK_BYTES, FIELD_TILE_SIZE, liftOverviewLayout, LIFT_OVERVIEW_TILE_SIZE,
  overviewChunkId, windLayout, windOverviewLayout, WIND_OVERVIEW_MODES, WIND_OVERVIEW_TILE_SIZE, type FrameLayout } from '@av/contracts/wind-data';
import { tileCellsForBounds } from './client-wind-sampling.ts';
import { spanStripe } from './client-wind-transport.ts';

/** One stored chunk of a frame: the `{kind}/{tile}` the map requests, and its size. */
interface PackTile { readonly kind: string; readonly tile: number; readonly bytes: number }
/** Consecutive chunks of one kind fetched as `{kind}/{first}-{last}`, or `{kind}/{first}` when `first === last`. */
interface PackSpan { readonly kind: string; readonly first: number; readonly last: number; readonly bytes: number }

interface PackPlanOptions {
  /** Areas that also hold native wind columns (`wind`), the detail a zoomed-in wind view draws. */
  readonly detail?: readonly GeographicBounds[];
}

/**
 * Every chunk of one frame a map view inside `bounds` requests: fine cells, each lift and scalar
 * field level, and the finest wind overview at every height, with the padding the map sources use.
 * Coarser wind overviews serve views wider than a pack and stay out. Native wind joins for the
 * `detail` areas. Chunks come sorted by kind, then tile.
 */
export function packTiles(layout: FrameLayout, grids: { native: Grid; fine: Grid }, bounds: GeographicBounds, options: PackPlanOptions = {}): PackTile[] {
  const { native, fine } = grids, tiles = new Map<string, PackTile>();
  const add = (kind: string, tile: number, bytes: number) => { tiles.set(`${kind}/${tile}`, { kind, tile, bytes }); };
  const cover = (grid: Grid, area: GeographicBounds, size: number, padding: number, mask: string | undefined, total: number) =>
    tileCellsForBounds(grid, area, size, padding, decodeTileMask(mask, total) ?? undefined, Infinity) ?? [];

  for (const level of layout.lift) {
    const shape = liftOverviewLayout(fine, level.stride);
    // Level 2 tiles are the fine tiles, so level 2 shares the fine mask.
    for (const cell of cover(fine, bounds, LIFT_OVERVIEW_TILE_SIZE * level.stride, 2 * level.stride, level.stride === 2 ? layout.fineMask : level.mask, shape.total)) add(`lift-${level.stride}`, cell.slot, shape.chunkBytes);
  }
  const overview = layout.overview?.[0];
  if (overview) {
    const shape = windOverviewLayout(native, overview.stride);
    for (const cell of cover(native, bounds, WIND_OVERVIEW_TILE_SIZE * overview.stride, 2 * overview.stride, undefined, shape.tiles)) {
      for (let mode = 0; mode < WIND_OVERVIEW_MODES; mode++) add(`overview-${overview.stride}`, overviewChunkId(mode, cell.slot, shape.tiles), shape.chunkBytes);
    }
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
