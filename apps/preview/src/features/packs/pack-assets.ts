import type { GeographicBounds } from '@av/contracts/geometry';
import { GLYPHS_URL, SPRITE_URL } from '../map/basemap';
import { DEM_PACK_ZOOM, DEM_TILES } from '../map/dem';
import { hasSiteTile } from '@av/client/site-inventory';
import { SITE_ZOOM, siteTileKey } from '@av/client/sites';
import { SITE_TILES } from '@av/client/site-version';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { tileKey as airspaceTileKey, TILE_ZOOM as AIRSPACE_ZOOM } from '@av/contracts/airspace';
import { assetKey } from './pack-store';

/** Basemap vector tiles stop here in a pack; the map overzooms them. Zoom 14 would triple the tile count. */
const PACK_VECTOR_MAX_ZOOM = 13;
/** OpenFreeMap asks offline downloads to stay under 3,000 tiles (https://openfreemap.org/tos/). */
const PACK_MAX_VECTOR_TILES = 2_500;
const FONT_STACKS = ['Noto Sans Regular', 'Noto Sans Italic', 'Noto Sans Bold'];
/** Latin, Latin Extended, Greek and Cyrillic, and general punctuation: the labels of the regions with launches. */
const GLYPH_RANGES = ['0-255', '256-511', '512-767', '768-1023', '1024-1279', '8192-8447'];
/** Mean stored bytes of static pack assets (docs/preview-performance.md). */
const VECTOR_TILE_BYTES = 3_700, TERRAIN_TILE_BYTES = 165_000;
const SITE_TILE_BYTES = 4_000, SITE_INDEX_BYTES = 685_000;
const AIRSPACE_TILE_BYTES = 12_000, AIRSPACE_INDEX_BYTES = 8_000;
const GLYPH_BYTES = 45_000, SPRITE_BYTES = 40_000;
const SPRITE_SUFFIXES = ['.json', '.png', '@2x.json', '@2x.png'] as const;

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
export const terrainUrls = (bounds: GeographicBounds) => pyramid(bounds, DEM_PACK_ZOOM, 1, TERRAIN_MARGIN_ZOOM).map(tile => fill(DEM_TILES[0]!, tile));

const siteKeys = (bounds: GeographicBounds): number[] =>
  tilesIn(bounds, SITE_ZOOM).map(([, x, y]) => siteTileKey(x, y)).filter(hasSiteTile);
const airspaceTileList = (bounds: GeographicBounds, airspaceTiles?: ReadonlySet<number>): Array<[number, number, number]> =>
  AIRSPACE_TAG ? tilesIn(bounds, AIRSPACE_ZOOM).filter(([, x, y]) => !airspaceTiles || airspaceTiles.has(airspaceTileKey(x, y))) : [];
const glyphUrls = (): string[] =>
  FONT_STACKS.flatMap(stack => GLYPH_RANGES.map(range => GLYPHS_URL.replace('{fontstack}', encodeURIComponent(stack)).replace('{range}', range)));
const spriteUrls = (): string[] => SPRITE_SUFFIXES.map(suffix => `${SPRITE_URL}${suffix}`);

/** Local cache context used to dedupe already-stored static assets without network calls. */
export interface AssetEstimateOptions {
  /** Normalized keys (`assetKey(url)`) already present in `ASSET_CACHE`. */
  readonly cached?: ReadonlySet<string>;
  /** Vector tile URL template from cached TileJSON, used to match cached vector tiles. */
  readonly vectorTemplate?: string;
  /** App origin for site and airspace URLs. */
  readonly origin?: string;
  /** Known airspace tile keys from cached `tiles.json`. */
  readonly airspaceTiles?: ReadonlySet<number>;
}

/**
 * Incremental bytes the static assets of a pack take (vector tiles, terrain, sites, airspace,
 * fonts, and sprites), subtracting any asset already present in `options.cached`.
 */
export function estimateAssetBytes(bounds: GeographicBounds, options: AssetEstimateOptions = {}): number {
  const { cached, vectorTemplate, origin, airspaceTiles } = options;
  const uncached = (url: string | null): boolean => !cached || !url || !cached.has(assetKey(url));
  let bytes = 0;
  for (const tile of vectorTiles(bounds)) {
    if (uncached(vectorTemplate ? fill(vectorTemplate, tile) : null)) bytes += VECTOR_TILE_BYTES;
  }
  for (const url of terrainUrls(bounds)) if (uncached(url)) bytes += TERRAIN_TILE_BYTES;
  for (const key of siteKeys(bounds)) {
    if (uncached(origin ? `${origin}/sites/${SITE_TILES.version}/${key}.json` : null)) bytes += SITE_TILE_BYTES;
  }
  if (uncached(origin ? `${origin}/sites/${SITE_TILES.version}/index.json` : null)) bytes += SITE_INDEX_BYTES;
  if (AIRSPACE_TAG) {
    for (const [z, x, y] of airspaceTileList(bounds, airspaceTiles)) {
      if (uncached(origin ? `${origin}/airspace/${AIRSPACE_TAG}/${z}/${x}/${y}.pbf` : null)) bytes += AIRSPACE_TILE_BYTES;
    }
    if (uncached(origin ? `${origin}/airspace/${AIRSPACE_TAG}/tiles.json` : null)) bytes += AIRSPACE_INDEX_BYTES;
  }
  for (const url of glyphUrls()) if (uncached(url)) bytes += GLYPH_BYTES;
  for (const url of spriteUrls()) if (uncached(url)) bytes += SPRITE_BYTES;
  return bytes;
}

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
  const sites = siteKeys(bounds);
  const airspace: PackAsset[] = AIRSPACE_TAG
    ? [
        ...airspaceTileList(bounds, airspaceTiles)
          .map(([z, x, y]) => ({ url: `${origin}/airspace/${AIRSPACE_TAG}/${z}/${x}/${y}.pbf`, required: true })),
        { url: `${origin}/airspace/${AIRSPACE_TAG}/tiles.json`, required: true }
      ]
    : [];
  return [
    ...vectorTiles(bounds).map(tile => ({ url: fill(vectorTemplate, tile), required: false })),
    ...terrainUrls(bounds).map(url => ({ url, required: false })),
    ...sites.map(key => ({ url: `${origin}/sites/${SITE_TILES.version}/${key}.json`, required: true })),
    { url: `${origin}/sites/${SITE_TILES.version}/index.json`, required: true },
    ...airspace,
    ...glyphUrls().map(url => ({ url, required: false })),
    ...spriteUrls().map(url => ({ url, required: true }))
  ];
}

/**
 * Every static URL a pack of `bounds` needs beside forecasts: basemap tiles from the TileJSON's
 * `vectorTemplate`, terrain, launches, airspace, and the fonts, sprite and search index every pack shares.
 */
export function packAssetUrls(bounds: GeographicBounds, vectorTemplate: string, origin: string, airspaceTiles?: ReadonlySet<number>): string[] {
  return packAssets(bounds, vectorTemplate, origin, airspaceTiles).map(asset => asset.url);
}
