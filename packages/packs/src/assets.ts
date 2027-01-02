import type { GeographicBounds } from '@av/contracts/geometry';
import { GLYPHS_URL, SPRITE_URL, DEM_PACK_ZOOM, DEM_TILES, SEA_HEADER, seaQuarter } from './sources';
import { decodeTerrarium } from '@av/client/terrain';
import { hasSiteTile } from '@av/client/site-inventory';
import { SITE_ZOOM, siteTileKey } from '@av/client/sites';
import { SITE_TILES } from '@av/client/site-version';
import { tileKey as airspaceTileKey, TILE_ZOOM as AIRSPACE_ZOOM } from '@av/contracts/airspace';
import { LAUNCH_ZOOM } from '@av/contracts/launch-file';
import { assetKey, quota } from './store';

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
export function tilesIn(bounds: GeographicBounds, zoom: number, margin = 0): Array<[z: number, x: number, y: number]> {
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
const terrainTiles = (bounds: GeographicBounds, interior: boolean) => Array.from({ length: DEM_PACK_ZOOM + 1 },
  (_, zoom) => interior && zoom < 2 ? [] : tilesIn(bounds, zoom, interior || zoom < TERRAIN_MARGIN_ZOOM ? 0 : 1)).flat();
export const terrainUrls = (bounds: GeographicBounds, interior = false) => terrainTiles(bounds, interior).map(tile => fill(DEM_TILES[0]!, tile));

/**
 * Long routes and wide maps also read coarser levels. Check the saved box (excluding margins) from
 * the terrain reader's z2 floor up. A sparse child needs sea throughout its quarter of the parent.
 */
export async function verifyTerrain(bounds: GeographicBounds, cache: Cache, absent: ReadonlySet<string>,
  stored: Set<string>, damaged: Set<string>, signal: AbortSignal) {
  let last: string | undefined, heights: Int16Array | null = null;
  for (const tile of terrainTiles(bounds, true)) {
    const url = fill(DEM_TILES[0]!, tile);
    if (!absent.has(url)) continue;
    const [z, x, y] = tile, parent = fill(DEM_TILES[0]!, [z - 1, x >> 1, y >> 1]);
    if (z > 2 && !absent.has(parent) && parent !== last) {
      const held = await cache.match(parent, { ignoreVary: true });
      heights = held ? await decodeTerrarium(await held.blob()) : null;
      last = parent;
    }
    // A sparse parent was checked first. Persist its missing children too so offline readers can climb to it.
    const sea = z > 2 && (absent.has(parent) ? !damaged.has(parent) : seaQuarter(heights, x, y));
    signal.throwIfAborted();
    if (sea && stored.has(url)) continue;
    damaged.add(url);
    if (sea) {
      await cache.put(url, new Response(null, { status: 204, headers: { [SEA_HEADER]: '1' } })).catch(quota);
      stored.add(url);
      damaged.delete(url);
    } else if (stored.has(url)) await cache.delete(url);
  }
}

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

// Released tiles.json files are nonempty. An invalid index must never turn missing airspace into an empty sky.
export const parseAirspaceIndex = (keys: unknown) =>
  Array.isArray(keys) && keys.length && keys.every(key => Number.isInteger(key) && key >= 0 && key < 4 ** AIRSPACE_ZOOM)
    ? new Set<number>(keys) : undefined;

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
  let bytes = 0;
  for (const asset of packAssets(bounds, vectorTemplate ?? '', site, airspaceTiles)) {
    if (!asset.url || !cached?.has(assetKey(asset.url))) bytes += asset.bytes;
  }
  return bytes;
}

/** One static asset a pack needs; `required` assets must return 200 rather than 404/204 for the pack to complete. */
export interface PackAsset {
  readonly url: string;
  readonly required: boolean;
  readonly bytes: number;
  readonly airspace?: boolean;
}

/** The airspace tile index URL, or null when the app carries no airspace release. */
export const airspaceIndexUrl = ({ origin, airspaceTag }: PackSite): string | null => airspaceTag ? `${origin}/airspace/${airspaceTag}/tiles.json` : null;

/**
 * Every static asset a pack of `bounds` needs beside forecasts: basemap tiles from the TileJSON's
 * `vectorTemplate`, terrain, launches, airspace, and the fonts, sprite and search index every pack shares.
 * When `airspaceTiles` is given, only airspace tiles listed in `tiles.json` are included.
 */
export function packAssets(bounds: GeographicBounds, vectorTemplate: string, site: PackSite, airspaceTiles?: ReadonlySet<number>): PackAsset[] {
  const asset = (url: string, bytes: number, required = true, airspace = false) => ({ url, bytes, required, airspace });
  const index = airspaceIndexUrl(site);
  return [
    ...vectorTiles(bounds).map(tile => asset(fill(vectorTemplate, tile), VECTOR_TILE_BYTES, false)),
    ...terrainUrls(bounds).map(url => asset(url, TERRAIN_TILE_BYTES, false)),
    ...siteKeys(bounds).map(key => asset(siteUrl(site.origin, key), SITE_TILE_BYTES)),
    asset(siteUrl(site.origin, 'index'), SITE_INDEX_BYTES),
    ...airspaceTileList(bounds, site, airspaceTiles).map(tile => asset(zoneUrl(site, tile), AIRSPACE_TILE_BYTES, true, true)),
    ...(index ? [asset(index, AIRSPACE_INDEX_BYTES)] : []),
    ...glyphUrls().map(url => asset(url, GLYPH_BYTES, false)),
    ...spriteUrls().map(url => asset(url, SPRITE_BYTES))
  ];
}

/**
 * Every static URL a pack of `bounds` needs beside forecasts: basemap tiles from the TileJSON's
 * `vectorTemplate`, terrain, launches, airspace, and the fonts, sprite and search index every pack shares.
 */
export function packAssetUrls(bounds: GeographicBounds, vectorTemplate: string, site: PackSite, airspaceTiles?: ReadonlySet<number>): string[] {
  return packAssets(bounds, vectorTemplate, site, airspaceTiles).map(asset => asset.url);
}
