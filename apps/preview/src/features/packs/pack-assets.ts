import type { GeographicBounds } from '@av/contracts/geometry';
import { GLYPHS_URL, SPRITE_URL } from '../map/basemap';
import { DEM_PACK_ZOOM, DEM_TILES } from '../map/dem';
import { SITE_TILES } from '../sites/site-tiles';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { tileKey as airspaceTileKey, TILE_ZOOM as AIRSPACE_ZOOM } from '../airspace/airspace-format';

/** Basemap vector tiles stop here in a pack; the map overzooms them. Zoom 14 would triple the tile count. */
const PACK_VECTOR_MAX_ZOOM = 13;
/** OpenFreeMap asks offline downloads to stay under 3,000 tiles (https://openfreemap.org/tos/). */
const PACK_MAX_VECTOR_TILES = 2_500;
const FONT_STACKS = ['Noto Sans Regular', 'Noto Sans Italic', 'Noto Sans Bold'];
/** Latin, Latin Extended, Greek and Cyrillic, and general punctuation: the labels of the regions with launches. */
const GLYPH_RANGES = ['0-255', '256-511', '512-767', '768-1023', '1024-1279', '8192-8447'];
/** Mean stored bytes of a vector and a terrain tile, measured on a 60 km square (docs/preview-performance.md). */
const VECTOR_TILE_BYTES = 3_700, TERRAIN_TILE_BYTES = 165_000;

const column = (lon: number, zoom: number): number => Math.min(2 ** zoom - 1, Math.max(0, Math.floor((lon + 180) / 360 * 2 ** zoom)));
const row = (lat: number, zoom: number): number => {
  const y = (1 - Math.asinh(Math.tan(Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180)) / Math.PI) / 2;
  return Math.min(2 ** zoom - 1, Math.max(0, Math.floor(y * 2 ** zoom)));
};

/** Web Mercator tiles of `zoom` that touch `bounds`, `margin` tiles wider on each side. A box across the antimeridian wraps. */
function tilesIn(bounds: GeographicBounds, zoom: number, margin = 0): Array<[z: number, x: number, y: number]> {
  const [west, south, east, north] = bounds, size = 2 ** zoom, tiles: Array<[number, number, number]> = [];
  const y0 = Math.max(0, row(north, zoom) - margin), y1 = Math.min(size - 1, row(south, zoom) + margin);
  let x0 = column(west, zoom) - margin, x1 = column(east, zoom) + margin;
  if (west > east) x1 += size;
  if (x1 - x0 >= size) { x0 = 0; x1 = size - 1; }
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) tiles.push([zoom, ((x % size) + size) % size, y]);
  return tiles;
}

/** Tiles of zooms 0 to `maxZoom`, coarse first; `margin` tiles wider from zoom `marginFrom` up. */
const pyramid = (bounds: GeographicBounds, maxZoom: number, margin: number, marginFrom = 0) => Array.from({ length: maxZoom + 1 }, (_, zoom) => tilesIn(bounds, zoom, zoom < marginFrom ? 0 : margin)).flat();
const fill = (template: string, [z, x, y]: [number, number, number]) => template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));

/** Vector tiles a pack of `bounds` holds, as `[z, x, y]`: zooms 0 to `PACK_VECTOR_MAX_ZOOM`, fewer for a box whose pyramid would pass `PACK_MAX_VECTOR_TILES`. */
const vectorTiles = (bounds: GeographicBounds): Array<[number, number, number]> => pyramid(bounds, vectorMaxZoom(bounds), 0);
/** The deepest basemap zoom a pack of `bounds` holds. */
export function vectorMaxZoom(bounds: GeographicBounds): number {
  for (let zoom = PACK_VECTOR_MAX_ZOOM; ; zoom--) if (zoom === 0 || pyramid(bounds, zoom, 0).length <= PACK_MAX_VECTOR_TILES) return zoom;
}
/**
 * Terrain tiles a pack of `bounds` holds: one tile of margin at the detailed zooms, since relief and the route profile read past
 * the view's edge. A coarse tile already reaches far past it, and a margin there is most of a hemisphere.
 */
const TERRAIN_MARGIN_ZOOM = 9;
const terrainTiles = (bounds: GeographicBounds) => pyramid(bounds, DEM_PACK_ZOOM, 1, TERRAIN_MARGIN_ZOOM);

/** Bytes the basemap and terrain of a pack take, before download. */
export const estimateAssetBytes = (bounds: GeographicBounds): number => vectorTiles(bounds).length * VECTOR_TILE_BYTES + terrainTiles(bounds).length * TERRAIN_TILE_BYTES;

/** One static asset a pack needs; `required` assets must return 200 rather than 404/204 for the pack to complete. */
export interface PackAsset {
  readonly url: string;
  readonly required: boolean;
}

/** The airspace tile index URL for `origin`, or null when this build carries no airspace release. */
export const airspaceIndexUrl = (origin: string): string | null => AIRSPACE_TAG ? `${origin}/airspace/${AIRSPACE_TAG}/tiles.json` : null;

/**
 * Every static asset a pack of `bounds` needs beside forecasts: basemap tiles from the TileJSON's
 * `vectorTemplate`, terrain, launches, airspace, and the fonts, sprite and search index every pack shares.
 * When `airspaceTiles` is given, only airspace tiles listed in `tiles.json` are included.
 */
export function packAssets(bounds: GeographicBounds, vectorTemplate: string, origin: string, airspaceTiles?: ReadonlySet<number>): PackAsset[] {
  const sites = tilesIn(bounds, 6).map(([, x, y]) => x * 64 + y).filter(key => (SITE_TILES.keys as readonly number[]).includes(key));
  const airspace: PackAsset[] = AIRSPACE_TAG
    ? [
        ...tilesIn(bounds, AIRSPACE_ZOOM)
          .filter(([, x, y]) => !airspaceTiles || airspaceTiles.has(airspaceTileKey(x, y)))
          .map(([z, x, y]) => ({ url: `${origin}/airspace/${AIRSPACE_TAG}/${z}/${x}/${y}.pbf`, required: true })),
        { url: `${origin}/airspace/${AIRSPACE_TAG}/tiles.json`, required: true }
      ]
    : [];
  return [
    ...vectorTiles(bounds).map(tile => ({ url: fill(vectorTemplate, tile), required: false })),
    ...terrainTiles(bounds).map(tile => ({ url: fill(DEM_TILES[0]!, tile), required: false })),
    ...sites.map(key => ({ url: `${origin}/sites/${SITE_TILES.version}/${key}.json`, required: true })),
    { url: `${origin}/sites/${SITE_TILES.version}/index.json`, required: true },
    ...airspace,
    ...FONT_STACKS.flatMap(stack => GLYPH_RANGES.map(range => ({ url: GLYPHS_URL.replace('{fontstack}', encodeURIComponent(stack)).replace('{range}', range), required: false }))),
    ...['.json', '.png', '@2x.json', '@2x.png'].map(suffix => ({ url: `${SPRITE_URL}${suffix}`, required: true }))
  ];
}

/**
 * Every static URL a pack of `bounds` needs beside forecasts: basemap tiles from the TileJSON's
 * `vectorTemplate`, terrain, launches, airspace, and the fonts, sprite and search index every pack shares.
 */
export function packAssetUrls(bounds: GeographicBounds, vectorTemplate: string, origin: string, airspaceTiles?: ReadonlySet<number>): string[] {
  return packAssets(bounds, vectorTemplate, origin, airspaceTiles).map(asset => asset.url);
}
