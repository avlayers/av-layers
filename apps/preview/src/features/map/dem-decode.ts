import { DEM_TILE_SIZE } from './dem';

/** Decodes a Terrarium RGB tile blob into whole metres MSL (ocean bathymetry < -500 m clamped to 0), or null for incomplete tiles or missing canvas. */
export async function decodeTerrarium(blob: Blob): Promise<Int16Array | null> {
  const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  try {
    if (bitmap.width !== DEM_TILE_SIZE || bitmap.height !== DEM_TILE_SIZE) return null;
    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(DEM_TILE_SIZE, DEM_TILE_SIZE)
      : Object.assign(document.createElement('canvas'), { width: DEM_TILE_SIZE, height: DEM_TILE_SIZE });
    const context = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!context) return null;
    context.drawImage(bitmap, 0, 0);
    const rgba = context.getImageData(0, 0, DEM_TILE_SIZE, DEM_TILE_SIZE).data, heights = new Int16Array(DEM_TILE_SIZE * DEM_TILE_SIZE);
    // Whole metres; preserves below-sea-level land basins (e.g. Death Valley, Dead Sea) while reading ocean bathymetry as 0 m.
    for (let i = 0; i < heights.length; i++) {
      if (rgba[i * 4 + 3] !== 255) return null;
      const m = rgba[i * 4]! * 256 + rgba[i * 4 + 1]! - 32768;
      heights[i] = m < -500 ? 0 : m;
    }
    return heights;
  } finally {
    bitmap.close();
  }
}
