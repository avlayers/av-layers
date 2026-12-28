import { DEM_TILE_SIZE } from './dem';

const isCorruptImage = (error: unknown) =>
  error instanceof TypeError
  || (error instanceof DOMException && (error.name === 'InvalidStateError' || error.name === 'EncodingError' || error.name === 'DataError'));

// A malformed image returns null. Capability and canvas failures reject so a device fault never triggers a pack refetch.
export async function terrariumPixels(blob: Blob): Promise<Uint8ClampedArray | null> {
  if (typeof createImageBitmap !== 'function') throw new Error('No decoder');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  } catch (error) {
    if (isCorruptImage(error)) return null;
    throw error;
  }
  try {
    if (bitmap.width !== DEM_TILE_SIZE || bitmap.height !== DEM_TILE_SIZE) return null;
    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(DEM_TILE_SIZE, DEM_TILE_SIZE)
      : Object.assign(document.createElement('canvas'), { width: DEM_TILE_SIZE, height: DEM_TILE_SIZE });
    const context = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!context) throw new Error('No canvas');
    context.drawImage(bitmap, 0, 0);
    const rgba = context.getImageData(0, 0, DEM_TILE_SIZE, DEM_TILE_SIZE).data;
    for (let alpha = 3; alpha < rgba.length; alpha += 4) if (rgba[alpha] !== 255) return null;
    return rgba;
  } finally {
    bitmap.close();
  }
}

/** Whole metres MSL, preserving below-sea-level land basins while reading deep ocean as sea level. */
export async function decodeTerrarium(blob: Blob): Promise<Int16Array | null> {
  const rgba = await terrariumPixels(blob);
  if (!rgba) return null;
  const heights = new Int16Array(DEM_TILE_SIZE * DEM_TILE_SIZE);
  for (let i = 0; i < heights.length; i++) {
    const m = rgba[i * 4]! * 256 + rgba[i * 4 + 1]! - 32768;
    heights[i] = m < -500 ? 0 : m;
  }
  return heights;
}
