/** Width and height in pixels of a Mapterhorn Terrarium tile. */
export const TERRAIN_TILE_SIZE = 512;

const isCorruptImage = (error: unknown): boolean =>
  error instanceof TypeError
  || (error instanceof DOMException && (error.name === 'InvalidStateError' || error.name === 'EncodingError' || error.name === 'DataError'));

type ScratchContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
let scratch: ScratchContext | null = null;
let scratchCtor: typeof OffscreenCanvas | null | undefined;
let scratchDoc: Document | null | undefined;
let scratchCreate: Document['createElement'] | undefined;

function scratchContext(): ScratchContext {
  const ctor = typeof OffscreenCanvas === 'undefined' ? null : OffscreenCanvas;
  const doc = ctor || typeof document === 'undefined' ? null : document;
  const create = doc?.createElement;
  if (!scratch || scratchCtor !== ctor || scratchDoc !== doc || scratchCreate !== create || scratch.isContextLost?.()) {
    scratch = null;
    scratchCtor = scratchDoc = scratchCreate = undefined;
    const canvas = ctor
      ? new ctor(TERRAIN_TILE_SIZE, TERRAIN_TILE_SIZE)
      : doc
        ? Object.assign(doc.createElement('canvas'), { width: TERRAIN_TILE_SIZE, height: TERRAIN_TILE_SIZE })
        : null;
    scratch = (canvas?.getContext('2d', { willReadFrequently: true }) as ScratchContext | null) ?? null;
    if (scratch) {
      scratchCtor = ctor;
      scratchDoc = doc;
      scratchCreate = create;
    }
  }
  if (!scratch) throw new Error('No canvas');
  return scratch;
}

// A malformed image returns null. Capability and canvas failures reject so a device fault never triggers a pack refetch.
async function readTerrariumPixels(blob: Blob): Promise<Uint8ClampedArray | null> {
  if (typeof createImageBitmap !== 'function') throw new Error('No decoder');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  } catch (error) {
    if (isCorruptImage(error)) return null;
    throw error;
  }
  try {
    if (bitmap.width !== TERRAIN_TILE_SIZE || bitmap.height !== TERRAIN_TILE_SIZE) return null;
    const context = scratchContext();
    context.globalCompositeOperation = 'copy';
    context.drawImage(bitmap, 0, 0);
    const rgba = context.getImageData(0, 0, TERRAIN_TILE_SIZE, TERRAIN_TILE_SIZE).data;
    if (rgba.length !== TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4) return null;
    for (let alpha = 3; alpha < rgba.length; alpha += 4) if (rgba[alpha] !== 255) return null;
    return rgba;
  } finally {
    bitmap.close();
  }
}

/** Checks that `blob` decodes to an opaque 512×512 Terrarium tile without allocating a height array. */
export async function validateTerrarium(blob: Blob): Promise<boolean> {
  return (await readTerrariumPixels(blob)) !== null;
}

/** Whole metres MSL from Terrarium RGBA pixels, preserving below-sea-level land basins while reading deep ocean as sea level. */
export function terrariumHeights(rgba: ArrayLike<number>): Int16Array {
  const heights = new Int16Array(rgba.length / 4);
  for (let i = 0; i < heights.length; i++) {
    const m = rgba[i * 4]! * 256 + rgba[i * 4 + 1]! - 32_768;
    heights[i] = m < -500 ? 0 : m;
  }
  return heights;
}

/** Whole metres MSL from a Terrarium tile blob, or `null` for a corrupt, wrong-sized, or non-opaque image. */
export async function decodeTerrarium(blob: Blob): Promise<Int16Array | null> {
  const rgba = await readTerrariumPixels(blob);
  return rgba ? terrariumHeights(rgba) : null;
}
