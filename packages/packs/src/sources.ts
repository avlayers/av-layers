import { TERRAIN_TILE_SIZE } from '@av/client/terrain';

/** The map files a pack stores. The map draws from the same addresses, so what a pack holds answers it. */
export const VECTOR_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
export const GLYPHS_URL = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
export const SPRITE_URL = 'https://tiles.openfreemap.org/sprites/ofm_f384/ofm';

/** Mapterhorn Terrarium tiles: the basemap's relief, and the route profile's ground. */
const ROOT = 'https://tiles.mapterhorn.com/';
export const DEM_TILES = [`${ROOT}{z}/{x}/{y}.webp`];
/** The finest terrain a pack holds and the route profile reads, so both work offline. Each zoom deeper quadruples a pack's terrain. */
export const DEM_PACK_ZOOM = 10;

// A 204 stored after checking the entire missing tile's footprint. Unmarked misses remain unknown.
export const SEA_HEADER = 'x-av-sea';
export function seaQuarter(heights: Int16Array | null, x: number, y: number): boolean {
  if (!heights) return false;
  const half = TERRAIN_TILE_SIZE / 2, left = (x % 2) * half, top = (y % 2) * half;
  for (let j = top; j < top + half; j++) {
    const start = j * TERRAIN_TILE_SIZE + left;
    if (heights.subarray(start, start + half).some(Boolean)) return false;
  }
  return true;
}

export const isTerrain = (url: string): boolean => url.startsWith(ROOT);

/** The `DEM_PACK_ZOOM` tile under terrain tile `url` when `url` is finer; undefined otherwise. */
export function packTileUnder(url: string): string | undefined {
  const [, z, x, y] = (isTerrain(url) && /^(\d+)\/(\d+)\/(\d+)\.webp$/.exec(url.slice(ROOT.length))) || [];
  const shift = Number(z) - DEM_PACK_ZOOM;
  return shift > 0 ? `${ROOT}${DEM_PACK_ZOOM}/${+x! >> shift}/${+y! >> shift}.webp` : undefined;
}
