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
  return shift > 0 ? `${ROOT}${DEM_PACK_ZOOM}/${+x! >> shift}/${+y! >> shift}.webp` : undefined;
}

/** Decodes a Terrarium RGB tile blob into whole metres MSL (ocean bathymetry < -500 m clamped to 0), or null without a 2D canvas. */
export async function decodeTerrarium(blob: Blob): Promise<Int16Array | null> {
  const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const canvas = typeof OffscreenCanvas !== 'undefined'
    ? new OffscreenCanvas(DEM_TILE_SIZE, DEM_TILE_SIZE)
    : Object.assign(document.createElement('canvas'), { width: DEM_TILE_SIZE, height: DEM_TILE_SIZE });
  const context = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!context) { bitmap.close(); return null; }
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const rgba = context.getImageData(0, 0, DEM_TILE_SIZE, DEM_TILE_SIZE).data, heights = new Int16Array(DEM_TILE_SIZE * DEM_TILE_SIZE);
  // Whole metres; preserves below-sea-level land basins (e.g. Death Valley, Dead Sea) while reading ocean bathymetry as 0 m.
  for (let i = 0; i < heights.length; i++) {
    const m = rgba[i * 4]! * 256 + rgba[i * 4 + 1]! - 32768;
    heights[i] = m < -500 ? 0 : m;
  }
  return heights;
}
