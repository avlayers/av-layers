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
let scratchExact = false;

const PROBE = 5;
/**
 * Private windows change some pixels of each canvas read against fingerprinting, and one step of red is 256 m.
 * Firefox changes a few dozen pixels a read whatever its size, so only a small canvas shows it, as MapLibre probes.
 */
function exactReads(context: ScratchContext): boolean {
  for (let i = 0; i < PROBE * PROBE; i++) {
    context.fillStyle = `rgb(${i * 4},${i * 4 + 1},${i * 4 + 2})`;
    context.fillRect(i % PROBE, Math.floor(i / PROBE), 1, 1);
  }
  const rgba = context.getImageData(0, 0, PROBE, PROBE).data;
  for (let i = 0; i < rgba.length; i++) if (i % 4 !== 3 && rgba[i] !== i) return false;
  return true;
}

function canvas2d(ctor: typeof OffscreenCanvas | null, doc: Document | null, size: number): ScratchContext | null {
  const canvas = ctor ? new ctor(size, size) : doc ? Object.assign(doc.createElement('canvas'), { width: size, height: size }) : null;
  return (canvas?.getContext('2d', { willReadFrequently: true }) as ScratchContext | null) ?? null;
}

function scratchContext(): ScratchContext {
  const ctor = typeof OffscreenCanvas === 'undefined' ? null : OffscreenCanvas;
  const doc = ctor || typeof document === 'undefined' ? null : document;
  const create = doc?.createElement;
  if (!scratch || scratchCtor !== ctor || scratchDoc !== doc || scratchCreate !== create || scratch.isContextLost?.()) {
    scratch = null;
    scratchCtor = scratchDoc = scratchCreate = undefined;
    const probe = canvas2d(ctor, doc, PROBE);
    scratch = probe && canvas2d(ctor, doc, TERRAIN_TILE_SIZE);
    if (scratch) {
      scratchExact = exactReads(probe!);
      scratchCtor = ctor;
      scratchDoc = doc;
      scratchCreate = create;
    }
  }
  if (!scratch) throw new Error('No canvas');
  return scratch;
}

/** Reads the bitmap's own bytes, which fingerprinting protection leaves alone. Throws where that is impossible, so the ground is not available. */
async function readFrame(bitmap: ImageBitmap): Promise<Uint8ClampedArray> {
  if (typeof VideoFrame === 'undefined') throw new Error('Canvas reads are distorted');
  const frame = new VideoFrame(bitmap, { timestamp: 0 });
  try {
    const format = frame.format ?? '';
    if (!/^(RGB|BGR)[AX]$/.test(format)) throw new Error(`Canvas reads are distorted, frame ${format || 'unknown'}`);
    const rgba = new Uint8ClampedArray(TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4);
    await frame.copyTo(rgba, {
      rect: { x: 0, y: 0, width: TERRAIN_TILE_SIZE, height: TERRAIN_TILE_SIZE },
      layout: [{ offset: 0, stride: TERRAIN_TILE_SIZE * 4 }]
    });
    const blueFirst = format.startsWith('B'), opaque = format.endsWith('X');
    // An X format has no alpha: the picture is opaque.
    for (let i = 0; i < rgba.length; i += 4) {
      if (blueFirst) {
        const red = rgba[i + 2]!;
        rgba[i + 2] = rgba[i]!;
        rgba[i] = red;
      }
      if (opaque) rgba[i + 3] = 255;
    }
    return rgba;
  } finally {
    frame.close();
  }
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
    let rgba: Uint8ClampedArray;
    if (scratchExact) {
      context.globalCompositeOperation = 'copy';
      context.drawImage(bitmap, 0, 0);
      rgba = context.getImageData(0, 0, TERRAIN_TILE_SIZE, TERRAIN_TILE_SIZE).data;
    } else rgba = await readFrame(bitmap);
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
