import type { GeographicBounds } from '@av/contracts/geometry';
import { GLYPHS_URL, SPRITE_URL, DEM_PACK_ZOOM, DEM_TILES } from './sources';
import { hasSiteTile } from '@av/client/site-inventory';
import { SITE_ZOOM, siteTileKey } from '@av/client/sites';
import { SITE_TILES } from '@av/client/site-version';
import { tileKey as airspaceTileKey, TILE_ZOOM as AIRSPACE_ZOOM } from '@av/contracts/airspace';
import { LAUNCH_ZOOM } from '@av/contracts/launch-file';
import { assetKey } from './store';

/** Basemap vector tiles stop here in a pack; the map overzooms them. Zoom 14 would triple the tile count. */
const PACK_VECTOR_MAX_ZOOM = 13;
/** OpenFreeMap asks offline downloads to stay under 3,000 tiles (https://openfreemap.org/tos/). */
const PACK_MAX_VECTOR_TILES = 2_500;
const FONT_STACKS = ['Noto Sans Regular', 'Noto Sans Italic', 'Noto Sans Bold'];
/** Latin, Latin Extended, Greek and Cyrillic, and general punctuation: the labels of the regions with launches. */
const GLYPH_RANGES = ['0-255', '256-511', '512-767', '768-1023', '1024-1279', '8192-8447'];
/** Mean stored bytes of static pack assets (docs/research/offline-pack-sizing.md). */
const VECTOR_TILE_BYTES = 3_700, TERRAIN_TILE_BYTES = 165_000;
const SITE_TILE_BYTES = 4_000, SITE_INDEX_BYTES = 685_000;
const AIRSPACE_TILE_BYTES = 12_000, AIRSPACE_INDEX_BYTES = 8_000;
const GLYPH_BYTES = 45_000, SPRITE_BYTES = 40_000;
const SPRITE_SUFFIXES = ['.json', '.png', '@2x.json', '@2x.png'] as const;

/** Web Mercator tiles of `zoom` that touch `bounds`, `margin` tiles wider on each side. A box across the antimeridian wraps. */
function tilesIn(bounds: GeographicBounds, zoom: number, margin = 0): Array<[z: number, x: number, y: number]> {
  const [west, south, east, north] = bounds, size = 2 ** zoom, tiles: Array<[number, number, number]> = [];
  const tile = (fraction: number) => Math.min(size - 1, Math.max(0, Math.floor(fraction * size)));
  const row = (lat: number) => tile((1 - Math.asinh(Math.tan(Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180)) / Math.PI) / 2);
  const y0 = Math.max(0, row(north) - margin), y1 = Math.min(size - 1, row(south) + margin);
  let x0 = tile((west + 180) / 360) - margin, x1 = tile((east + 180) / 360) + margin;
  if (west > east) x1 += size;
  if (x1 - x0 >= size) { x0 = 0; x1 = size - 1; }
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) tiles.push([zoom, ((x % size) + size) % size, y]);
  return tiles;
}

const fill = (template: string, [z, x, y]: [number, number, number]) => template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));

/** Add complete levels coarse first. Stop at the first one that would exceed the download limit. */
function vectorTiles(bounds: GeographicBounds) {
  const tiles: [number, number, number][] = [];
  for (let z = 0; z <= PACK_VECTOR_MAX_ZOOM; z++) {
    const level = tilesIn(bounds, z);
    if (tiles.length + level.length > PACK_MAX_VECTOR_TILES) break;
    tiles.push(...level);
  }
  return tiles;
}

export const vectorMaxZoom = (bounds: GeographicBounds): number => vectorTiles(bounds).at(-1)?.[0] ?? 0;
/**
 * Terrain tiles a pack of `bounds` holds: one tile of margin at the detailed zooms, since relief and the route profile read past
 * the view's edge. A coarse tile already reaches far past it, and a margin there is most of a hemisphere.
 */
const TERRAIN_MARGIN_ZOOM = 9;
export const terrainUrls = (bounds: GeographicBounds) => Array.from({ length: DEM_PACK_ZOOM + 1 },
  (_, zoom) => tilesIn(bounds, zoom, zoom < TERRAIN_MARGIN_ZOOM ? 0 : 1)).flat().map(tile => fill(DEM_TILES[0]!, tile));

/** What the app that stores the packs serves beside the API. */
export interface PackSite {
  /** The app's own origin, which serves launches and airspace. */
  readonly origin: string;
  /** The airspace release under `/airspace/<tag>/`, or '' for an app without one. */
  readonly airspaceTag: string;
}

export const siteUrl = (origin: string, key: number | 'index') => `${origin}/sites/${SITE_TILES.version}/${key}.json`;
const zoneUrl = ({ origin, airspaceTag }: PackSite, tile: readonly number[]) => `${origin}/airspace/${airspaceTag}/${tile.join('/')}.pbf`;
/** The z6 site tiles of `bounds` that hold launches. */
export const siteKeys = (bounds: GeographicBounds): number[] =>
  tilesIn(bounds, SITE_ZOOM).map(([, x, y]) => siteTileKey(x, y)).filter(hasSiteTile);
/** The z8 launch tiles of `bounds` that can hold launches: those under a z6 site tile with some, 4 x 4 to each. */
export const launchTilesIn = (bounds: GeographicBounds): Array<[z: number, x: number, y: number]> =>
  tilesIn(bounds, LAUNCH_ZOOM).filter(([, x, y]) => hasSiteTile(siteTileKey(x >> 2, y >> 2)));
const airspaceTileList = (bounds: GeographicBounds, { airspaceTag }: PackSite, airspaceTiles?: ReadonlySet<number>): Array<[number, number, number]> =>
  airspaceTag ? tilesIn(bounds, AIRSPACE_ZOOM).filter(([, x, y]) => !airspaceTiles || airspaceTiles.has(airspaceTileKey(x, y))) : [];
const glyphUrls = (): string[] =>
  FONT_STACKS.flatMap(stack => GLYPH_RANGES.map(range => GLYPHS_URL.replace('{fontstack}', encodeURIComponent(stack)).replace('{range}', range)));
const spriteUrls = (): string[] => SPRITE_SUFFIXES.map(suffix => `${SPRITE_URL}${suffix}`);

/** Local cache context used to dedupe already-stored static assets without network calls. */
export interface AssetEstimateOptions {
  /** Normalized keys (`assetKey(url)`) already present in `ASSET_CACHE`. */
  readonly cached?: ReadonlySet<string>;
  /** Vector tile URL template from cached TileJSON, used to match cached vector tiles. */
  readonly vectorTemplate?: string;
  /** Known airspace tile keys from cached `tiles.json`. */
  readonly airspaceTiles?: ReadonlySet<number>;
}

/**
 * Incremental bytes the static assets of a pack take (vector tiles, terrain, sites, airspace,
 * fonts, and sprites), subtracting any asset already in `cached`.
 */
export function estimateAssetBytes(bounds: GeographicBounds, site: PackSite, { cached, vectorTemplate, airspaceTiles }: AssetEstimateOptions): number {
  const index = airspaceIndexUrl(site);
  const uncached = (url: string | null): boolean => !cached || !url || !cached.has(assetKey(url));
  let bytes = 0;
  for (const tile of vectorTiles(bounds)) {
    if (uncached(vectorTemplate ? fill(vectorTemplate, tile) : null)) bytes += VECTOR_TILE_BYTES;
  }
  for (const url of terrainUrls(bounds)) if (uncached(url)) bytes += TERRAIN_TILE_BYTES;
  for (const key of siteKeys(bounds)) {
    if (uncached(siteUrl(site.origin, key))) bytes += SITE_TILE_BYTES;
  }
  if (uncached(siteUrl(site.origin, 'index'))) bytes += SITE_INDEX_BYTES;
  for (const tile of airspaceTileList(bounds, site, airspaceTiles)) if (uncached(zoneUrl(site, tile))) bytes += AIRSPACE_TILE_BYTES;
  if (index && uncached(index)) bytes += AIRSPACE_INDEX_BYTES;
  for (const url of glyphUrls()) if (uncached(url)) bytes += GLYPH_BYTES;
  for (const url of spriteUrls()) if (uncached(url)) bytes += SPRITE_BYTES;
  return bytes;
}

/** One static asset a pack needs; `required` assets must return 200 rather than 404/204 for the pack to complete. */
export interface PackAsset {
  readonly url: string;
  readonly required: boolean;
}

/** The airspace tile index URL, or null when the app carries no airspace release. */
export const airspaceIndexUrl = ({ origin, airspaceTag }: PackSite): string | null => airspaceTag ? `${origin}/airspace/${airspaceTag}/tiles.json` : null;

/**
 * Every static asset a pack of `bounds` needs beside forecasts: basemap tiles from the TileJSON's
 * `vectorTemplate`, terrain, launches, airspace, and the fonts, sprite and search index every pack shares.
 * When `airspaceTiles` is given, only airspace tiles listed in `tiles.json` are included.
 */
export function packAssets(bounds: GeographicBounds, vectorTemplate: string, site: PackSite, airspaceTiles?: ReadonlySet<number>): PackAsset[] {
  const required = (url: string) => ({ url, required: true });
  const optional = (url: string) => ({ url, required: false });
  const index = airspaceIndexUrl(site);
  return [
    ...vectorTiles(bounds).map(tile => optional(fill(vectorTemplate, tile))),
    ...terrainUrls(bounds).map(optional),
    ...siteKeys(bounds).map(key => required(siteUrl(site.origin, key))),
    required(siteUrl(site.origin, 'index')),
    ...airspaceTileList(bounds, site, airspaceTiles).map(tile => required(zoneUrl(site, tile))),
    ...(index ? [required(index)] : []),
    ...glyphUrls().map(optional),
    ...spriteUrls().map(required)
  ];
}

/**
 * Every static URL a pack of `bounds` needs beside forecasts: basemap tiles from the TileJSON's
 * `vectorTemplate`, terrain, launches, airspace, and the fonts, sprite and search index every pack shares.
 */
export function packAssetUrls(bounds: GeographicBounds, vectorTemplate: string, site: PackSite, airspaceTiles?: ReadonlySet<number>): string[] {
  return packAssets(bounds, vectorTemplate, site, airspaceTiles).map(asset => asset.url);
}
