import type { Map } from 'maplibre-gl';
import { RASTER_TILE_SIZE } from '@av/contracts/format';
import { WIND_NUMERIC_BYTES } from '@av/client/wind';
import { RASTER_PAN_TILES, VIEWPORT_BYTES, WIND_DISPLAY_BYTES } from '../../app/memory-budget';

export const RASTER_MIPMAPPED_TILE_BYTES = 349_524;
export const RASTER_TRANSIENT_TILE_BYTES = 16_384;
export const MAP_TEXTURE_POOL_RESERVE_BYTES = 50 * RASTER_MIPMAPPED_TILE_BYTES;
export const MAX_RASTER_SOURCES = 4;
const WIND_RESERVE_BYTES = WIND_NUMERIC_BYTES + WIND_DISPLAY_BYTES;
const OVERVIEW_BYTES = 12 * 1024 * 1024;

export function rasterSourceBytes(map: Pick<Map, 'coveringTiles'>, maxzoom: number): number {
  const visible = map.coveringTiles ? map.coveringTiles({ tileSize: RASTER_TILE_SIZE, minzoom: 0, maxzoom, roundZoom: true }).length : 64;
  return (visible + RASTER_PAN_TILES) * (RASTER_MIPMAPPED_TILE_BYTES + RASTER_TRANSIENT_TILE_BYTES);
}

const retainedBytes = (windActive: boolean, numericResident = windActive): number =>
  VIEWPORT_BYTES - MAP_TEXTURE_POOL_RESERVE_BYTES - (windActive ? WIND_RESERVE_BYTES : numericResident ? WIND_NUMERIC_BYTES : 0);

/** Admit a prepared window using covering tiles plus offscreen cache allowance, reclaiming freed canvas/wind memory. */
export function rasterSourceLimit(map: Pick<Map, 'coveringTiles'>, maxzoom: number, overview = false, windActive = true, numericResident = windActive): number {
  if (!map.coveringTiles) return 0;
  return Math.max(0, Math.min(MAX_RASTER_SOURCES - (overview ? 2 : 0), Math.floor((retainedBytes(windActive, numericResident) - (overview ? OVERVIEW_BYTES : 0)) / rasterSourceBytes(map, maxzoom))));
}

export function canRetainRasterOverview(map: Pick<Map, 'coveringTiles'>, maxzoom: number, windActive = true, numericResident = windActive): boolean {
  return !!map.coveringTiles && rasterSourceBytes(map, maxzoom) + OVERVIEW_BYTES <= retainedBytes(windActive, numericResident);
}
