import { RASTER_TILE_SIZE } from '@av/contracts/format';
import { themeOption, type MapTheme } from '../../themes/registry';
import { createRemapScratch, remapRgbaInPlace, type RemapScratch } from '../lift-map/palette-ramp';

export interface RemapBitmapWorkspace {
  readonly tileCanvas: OffscreenCanvas;
  readonly maskCanvas: OffscreenCanvas;
  readonly scratch: RemapScratch;
}

export function createBitmapWorkspace(): RemapBitmapWorkspace {
  return {
    tileCanvas: new OffscreenCanvas(RASTER_TILE_SIZE, RASTER_TILE_SIZE),
    maskCanvas: new OffscreenCanvas(RASTER_TILE_SIZE, RASTER_TILE_SIZE),
    scratch: createRemapScratch(RASTER_TILE_SIZE * RASTER_TILE_SIZE)
  };
}

function extractPixels(bitmap: ImageBitmap, canvas: OffscreenCanvas): { ctx: OffscreenCanvasRenderingContext2D; imageData: ImageData } {
  const w = bitmap.width || RASTER_TILE_SIZE;
  const h = bitmap.height || RASTER_TILE_SIZE;
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  return { ctx, imageData: ctx.getImageData(0, 0, w, h) };
}

/** Whether `theme` repaints this tile; tiles of 48 bytes or fewer are empty placeholders. */
export function needsRemap(theme: MapTheme, data: ArrayBuffer): boolean {
  return themeOption(theme).remap && data.byteLength > 48;
}

/** Decodes WebP bytes, remaps pixels in place inside `workspace`, and returns an `ImageBitmap`. */
export async function decodeAndRemapBitmap(
  workspace: RemapBitmapWorkspace,
  data: ArrayBuffer,
  theme: MapTheme,
  maskData?: ArrayBuffer | null
): Promise<ImageBitmap> {
  if (!needsRemap(theme, data)) {
    return createImageBitmap(new Blob([data], { type: 'image/webp' }));
  }
  // An empty AGL mask clears the whole MSL tile without decoding its ground colours.
  if (maskData && maskData.byteLength <= 48) return createImageBitmap(new Blob([maskData], { type: 'image/webp' }));
  const bitmap = await createImageBitmap(new Blob([data], { type: 'image/webp' }));
  let maskBitmap: ImageBitmap | null = null;
  try {
    if (maskData) maskBitmap = await createImageBitmap(new Blob([maskData], { type: 'image/webp' }));
    const maskPixels = maskBitmap ? extractPixels(maskBitmap, workspace.maskCanvas).imageData.data : null;
    const { ctx, imageData } = extractPixels(bitmap, workspace.tileCanvas);
    remapRgbaInPlace(imageData.data, bitmap.width, bitmap.height, theme, maskPixels, workspace.scratch);
    ctx.putImageData(imageData, 0, 0);
    if (typeof workspace.tileCanvas.transferToImageBitmap === 'function') {
      return workspace.tileCanvas.transferToImageBitmap();
    }
    return await createImageBitmap(imageData);
  } finally {
    bitmap.close();
    maskBitmap?.close();
  }
}
