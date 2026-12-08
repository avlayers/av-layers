import { LIFT_COLORS, LIFT_EDGES, PALETTES, paletteInterpolation, paletteValueLut } from '@av/contracts/layers';
import { compilePaletteColor, samplePaletteValueInto, type PaletteColorTable } from '@av/contracts/palette-color';
import { RASTER_TILE_SIZE } from '@av/contracts/format';
import { sampleStops } from '../../themes/palette';
import { themeOption, type MapTheme } from '../../themes/registry';

export const STOP_RAMP_SIZE = 1_024;
export const MAX_LIFT_VAL = 6_700;

let liftDecodeLut: Float32Array | null = null;
let liftPalette: PaletteColorTable | null = null;
const rampCache = new Map<MapTheme, Uint8Array>();

/** The published lift palette, compiled once. */
export function compiledPalette(): PaletteColorTable {
  return liftPalette ??= compilePaletteColor(PALETTES.lift, paletteInterpolation(PALETTES.lift));
}

/**
 * A 1024-entry RGBA lift ramp from 0 to `MAX_LIFT_VAL`. Themes that remap use their stops;
 * a theme that draws the published palette (Classic) samples that palette, so its ramp keeps
 * the published bins.
 */
export function rampLutFor(theme: MapTheme): Uint8Array {
  let ramp = rampCache.get(theme);
  if (ramp) return ramp;
  ramp = new Uint8Array(STOP_RAMP_SIZE * 4);
  const option = themeOption(theme), published = !option.remap ? compiledPalette() : null;
  for (let i = 0; i < STOP_RAMP_SIZE; i++) {
    const val = (i / (STOP_RAMP_SIZE - 1)) * MAX_LIFT_VAL;
    if (published) samplePaletteValueInto(published, val, ramp, i * 4);
    else sampleStops(option.liftStops, val, ramp, i * 4);
  }
  rampCache.set(theme, ramp);
  return ramp;
}

interface RemapScratch {
  scalarA: Float32Array;
  scalarB: Float32Array;
  coverageA: Float32Array;
  coverageB: Float32Array;
}

function createRemapScratch(initialPixels = RASTER_TILE_SIZE * RASTER_TILE_SIZE): RemapScratch {
  return {
    scalarA: new Float32Array(initialPixels),
    scalarB: new Float32Array(initialPixels),
    coverageA: new Float32Array(initialPixels),
    coverageB: new Float32Array(initialPixels)
  };
}

function ensureScratchCapacity(scratch: RemapScratch, pixelCount: number): void {
  if (scratch.scalarA.length >= pixelCount) return;
  scratch.scalarA = new Float32Array(pixelCount);
  scratch.scalarB = new Float32Array(pixelCount);
  scratch.coverageA = new Float32Array(pixelCount);
  scratch.coverageB = new Float32Array(pixelCount);
}

let defaultScratch: RemapScratch | null = null;

function crossesStep(v: number, vr: number, vd: number, invStep: number): boolean {
  const band = (v * invStep) | 0;
  return (vr >= 0 && ((vr * invStep) | 0) !== band) || (vd >= 0 && ((vd * invStep) | 0) !== band);
}

/**
 * Remaps discrete server lift palette pixels into the theme's continuous or terraced
 * encoding using O(1) prebaked ramp LUTs. `maskPixels` clears pixels it leaves transparent.
 */
export function remapRgbaInPlace(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  theme: MapTheme,
  maskPixels?: Uint8ClampedArray | null,
  scratchArg?: RemapScratch
): void {
  if (!themeOption(theme).remap) return;
  const count = width * height;
  if (count <= 0) return;
  const scratch = scratchArg ?? (defaultScratch ??= createRemapScratch(count));
  ensureScratchCapacity(scratch, count);

  const opt = themeOption(theme);
  const lut = liftDecodeLut ??= paletteValueLut(LIFT_COLORS, LIFT_EDGES, 300);
  const ramp = rampLutFor(theme);
  const invMax = (STOP_RAMP_SIZE - 1) / MAX_LIFT_VAL;
  const raw = scratch.scalarA;
  const cov = scratch.coverageA;

  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const off = i * 4;
      const a = pixels[off + 3]!;
      if (a < 20 || (maskPixels && maskPixels[off + 3]! < 20)) {
        raw[i] = -1;
        cov[i] = 0;
        continue;
      }
      const key = ((pixels[off]! >> 3) << 10) | ((pixels[off + 1]! >> 3) << 5) | (pixels[off + 2]! >> 3);
      const val = lut[key]!;
      raw[i] = val;
      if (val >= 0) {
        cov[i] = a * (1 / 255);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      } else {
        cov[i] = 0;
      }
    }
  }

  if (maxX < minX) {
    pixels.fill(0, 0, count * 4);
    return;
  }

  const bx0 = minX > 1 ? minX - 2 : 0;
  const bx1 = maxX + 2 < width ? maxX + 2 : width - 1;
  const by0 = minY > 1 ? minY - 2 : 0;
  const by1 = maxY + 2 < height ? maxY + 2 : height - 1;

  const horizVal = scratch.scalarB;
  const horizCov = scratch.coverageB;
  for (let y = by0; y <= by1; y++) {
    const row = y * width;
    for (let x = bx0; x <= bx1; x++) {
      const i = row + x;
      const xl = x > 0 ? i - 1 : i;
      const xr = x + 1 < width ? i + 1 : i;
      horizCov[i] = (cov[xl]! + 2 * cov[i]! + cov[xr]!) * 0.25;
      let sum = 0, w = 0;
      const v0 = raw[xl]!, v1 = raw[i]!, v2 = raw[xr]!;
      if (v0 >= 0) { sum += v0; w += 1; }
      if (v1 >= 0) { sum += v1 * 2; w += 2; }
      if (v2 >= 0) { sum += v2; w += 1; }
      horizVal[i] = w > 0 ? sum / w : -1;
    }
  }

  const smoothVal = scratch.scalarA;
  const smoothCov = scratch.coverageA;
  const oy0 = minY > 0 ? minY - 1 : 0;
  const oy1 = maxY + 1 < height ? maxY + 1 : height - 1;
  const ox0 = minX > 0 ? minX - 1 : 0;
  const ox1 = maxX + 1 < width ? maxX + 1 : width - 1;
  for (let y = oy0; y <= oy1; y++) {
    const row = y * width;
    const up = y > by0 ? row - width : row;
    const dn = y < by1 ? row + width : row;
    for (let x = ox0; x <= ox1; x++) {
      const i = row + x;
      smoothCov[i] = (horizCov[up + x]! + 2 * horizCov[i]! + horizCov[dn + x]!) * 0.25;
      let sum = 0, w = 0;
      const v0 = horizVal[up + x]!, v1 = horizVal[i]!, v2 = horizVal[dn + x]!;
      if (v0 >= 0) { sum += v0; w += 1; }
      if (v1 >= 0) { sum += v1 * 2; w += 2; }
      if (v2 >= 0) { sum += v2; w += 1; }
      smoothVal[i] = w > 0 ? sum / w : -1;
    }
  }

  if (oy0 > 0) pixels.fill(0, 0, oy0 * width * 4);
  if (oy1 + 1 < height) pixels.fill(0, (oy1 + 1) * width * 4, count * 4);

  const mode = opt.liftMode;
  const step = opt.liftContourStepM;
  const invStep = step > 0 ? 1 / step : 0;

  for (let y = oy0; y <= oy1; y++) {
    const row = y * width;
    if (ox0 > 0) pixels.fill(0, row * 4, (row + ox0) * 4);
    if (ox1 + 1 < width) pixels.fill(0, (row + ox1 + 1) * 4, (row + width) * 4);
    for (let x = ox0; x <= ox1; x++) {
      const i = row + x;
      const off = i * 4;
      const origAlpha = pixels[off + 3]!;
      if (origAlpha < 20 || (maskPixels && maskPixels[off + 3]! < 20)) {
        pixels[off] = 0; pixels[off + 1] = 0; pixels[off + 2] = 0; pixels[off + 3] = 0;
        continue;
      }
      const covAlpha = smoothCov[i]!;
      const val = smoothVal[i]!;
      if (covAlpha <= 0.04 || val < 0) {
        pixels[off] = 0; pixels[off + 1] = 0; pixels[off + 2] = 0; pixels[off + 3] = 0;
        continue;
      }

      const vr = x + 1 < width ? smoothVal[i + 1]! : val;
      const vd = y + 1 < height ? smoothVal[i + width]! : val;
      const sampleVal = mode === 'stepped-contour' && step > 0
        ? ((val * invStep) | 0) * step + step * 0.5
        : val;
      const rIdx = Math.min(STOP_RAMP_SIZE - 1, Math.max(0, (sampleVal * invMax + 0.5) | 0)) * 4;
      let r = ramp[rIdx]!, g = ramp[rIdx + 1]!, b = ramp[rIdx + 2]!;
      const scaleA = covAlpha * 1.12;
      let a = (ramp[rIdx + 3]! * (scaleA > 1 ? 1 : scaleA) + 0.5) | 0;

      if (mode === 'stepped-contour' && invStep > 0 && crossesStep(val, vr, vd, invStep)) {
        r = r > 56 ? r - 56 : 0; g = g > 48 ? g - 48 : 0; b = b > 34 ? b - 34 : 0;
        a = a + 55 > 255 ? 255 : (a + 55 < 195 ? 195 : a + 55);
      }
      pixels[off] = r; pixels[off + 1] = g; pixels[off + 2] = b; pixels[off + 3] = a;
    }
  }
}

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
