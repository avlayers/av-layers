/** Mapterhorn Terrarium tiles: the basemap's relief, and the route profile's ground. Apart from the basemap, so the service worker reads them alone. */
const ROOT = 'https://tiles.mapterhorn.com/';
export const DEM_TILES = [`${ROOT}{z}/{x}/{y}.webp`];
export const DEM_TILE_SIZE = 512;
/** The finest terrain a pack holds and the route profile reads, so both work offline. Each zoom deeper quadruples a pack's terrain. */
export const DEM_PACK_ZOOM = 10;

export const isTerrain = (url: string): boolean => url.startsWith(ROOT);

/** The `DEM_PACK_ZOOM` tile under terrain tile `url` when `url` is finer; undefined otherwise. */
export function packTileUnder(url: string): string | undefined {
  const [, z, x, y] = (isTerrain(url) && /^(\d+)\/(\d+)\/(\d+)\.webp$/.exec(url.slice(ROOT.length))) || [];
  const shift = Number(z) - DEM_PACK_ZOOM;
  return shift > 0 ? DEM_TILES[0]!.replace('{z}', String(DEM_PACK_ZOOM)).replace('{x}', String(Number(x) >> shift)).replace('{y}', String(Number(y) >> shift)) : undefined;
}
