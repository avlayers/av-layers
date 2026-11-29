import type { LiftLayer, LiftMosaic } from '@av/client';
import { STATUS_MASK, STATUS_NO_LIFT, STATUS_UNAVAILABLE } from '@av/contracts/layers';
import { LIFT_VALUE_OFFSET } from '@av/contracts/wind-data';
import { MAX_LIFT_VAL, STOP_RAMP_SIZE, compiledPalette, rampLutFor } from '../raster/tile-remap-core';
import type { MapTheme } from '../../themes/registry';

export type Rgba = readonly [number, number, number, number];

/** The theme's 1024-entry lift ramp over 0 … 6700 m. */
export const liftRamp = (theme: MapTheme): Uint8Array => rampLutFor('lift', theme);

/** The published no-lift colour for AGL lift, or transparent. MSL lift has no no-lift colour. */
export function liftNoLiftColour(layer: LiftLayer): Rgba {
  const noLift = compiledPalette('lift').noLift;
  return layer === 'usable-lift-agl' && noLift ? [noLift[0]!, noLift[1]!, noLift[2]!, noLift[3]!] : [0, 0, 0, 0];
}

const values = (mosaic: LiftMosaic, layer: LiftLayer) => layer === 'usable-lift-agl' ? { raw: mosaic.agl, flags: mosaic.aglFlags } : { raw: mosaic.msl, flags: mosaic.mslFlags };
const clampIndex = (value: number, size: number) => Math.min(size - 1, Math.max(0, value));

/**
 * Colours one point at texel coordinate (`x`, `y`), where texel centres sit at k + 0.5, into
 * `out` as straight-alpha RGBA (alpha 0 = discarded). This is the lift map fragment shader on
 * the CPU at opacity 1; the GPU layer is tested against it. The shader also multiplies alpha
 * by the layer opacity.
 */
export function colourLiftTexel(mosaic: LiftMosaic, layer: LiftLayer, x: number, y: number, ramp: Uint8Array, noLift: Rgba, out: Uint8ClampedArray | Uint8Array, offset = 0): void {
  const { raw, flags } = values(mosaic, layer), agl = layer === 'usable-lift-agl', { width, height } = mosaic;
  const discard = () => { out[offset] = 0; out[offset + 1] = 0; out[offset + 2] = 0; out[offset + 3] = 0; };
  if (!width || !height) { discard(); return; }
  const px = x - 0.5, py = y - 0.5, ix = Math.floor(px), iy = Math.floor(py), fx = px - ix, fy = py - iy;
  let value = 0, noLiftWeight = 0, gap = false;
  for (let corner = 0; corner < 4; corner++) {
    const dx = corner & 1, dy = corner >> 1, i = clampIndex(iy + dy, height) * width + clampIndex(ix + dx, width);
    const status = flags[i]! & STATUS_MASK, weight = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
    if (status >= STATUS_UNAVAILABLE) { gap = true; continue; }
    let texelValue = raw[i]! - LIFT_VALUE_OFFSET;
    if (status === STATUS_NO_LIFT && agl) { texelValue = 0; noLiftWeight += weight; }
    value += weight * texelValue;
  }
  if (gap) {
    const i = clampIndex(Math.floor(y), height) * width + clampIndex(Math.floor(x), width), status = flags[i]! & STATUS_MASK;
    if (status >= STATUS_UNAVAILABLE) { discard(); return; }
    const noLiftNearest = status === STATUS_NO_LIFT && agl;
    value = noLiftNearest ? 0 : raw[i]! - LIFT_VALUE_OFFSET;
    noLiftWeight = noLiftNearest ? 1 : 0;
  }
  if (agl && noLiftWeight > 0.5) {
    if (noLift[3] > 0) { out[offset] = noLift[0]; out[offset + 1] = noLift[1]; out[offset + 2] = noLift[2]; out[offset + 3] = noLift[3]; }
    else discard();
    return;
  }
  if (agl && value <= 0) { discard(); return; }
  // Linear ramp lookup at t × 1023, as `texture()` filters the 1024-texel ramp.
  const position = Math.min(1, Math.max(0, value / MAX_LIFT_VAL)) * (STOP_RAMP_SIZE - 1), low = Math.floor(position), high = Math.min(STOP_RAMP_SIZE - 1, low + 1), t = position - low;
  const alpha = ramp[low * 4 + 3]! + (ramp[high * 4 + 3]! - ramp[low * 4 + 3]!) * t;
  if (alpha <= 0) { discard(); return; }
  for (let channel = 0; channel < 3; channel++) out[offset + channel] = Math.round(ramp[low * 4 + channel]! + (ramp[high * 4 + channel]! - ramp[low * 4 + channel]!) * t);
  out[offset + 3] = Math.round(alpha);
}

/** Texel-space rectangle drawn into a target image. */
interface LiftCrop { x: number; y: number; width: number; height: number }

/** Colours `crop` of a mosaic into `target`, sampling each pixel centre. */
export function colourLiftMosaic(mosaic: LiftMosaic, layer: LiftLayer, ramp: Uint8Array, noLift: Rgba, target: ImageData, crop: LiftCrop): void {
  const { width, height, data } = target;
  for (let row = 0; row < height; row++) {
    const y = crop.y + (row + 0.5) * crop.height / height;
    for (let column = 0; column < width; column++) colourLiftTexel(mosaic, layer, crop.x + (column + 0.5) * crop.width / width, y, ramp, noLift, data, (row * width + column) * 4);
  }
}
