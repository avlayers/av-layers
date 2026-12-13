import type { LiftLayer, LiftMosaic } from '@av/client';
import { LAYERS, STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { CLOUD_CUMULUS, CLOUD_SPREADS, LIFT_VALUE_OFFSET, STAR_HAZARD_SHIFT } from '@av/contracts/wind-data';
import { layerRecord } from '../../layers/registry';
import { themeOption, type MapTheme } from '../../themes/registry';
import { sampleCloud, type CloudPlanes, type CloudSample } from './cloud-base-prep';
import { MAX_LIFT_VAL, STOP_RAMP_SIZE, compiledPalette, rampLutFor } from './palette-ramp';

export type Rgba = readonly [number, number, number, number];

/**
 * One layer of a numeric mosaic as the map colours it: stored values and flags, and the rule
 * that turns them into a ramp position. value = stored − `offset`; the ramp runs from
 * `rampLow` over `rampSpan`, both in those units.
 */
export interface NumericPicture {
  readonly values: Uint16Array;
  readonly flags: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly offset: number;
  /** Stored units per descriptor unit: value = (stored − offset) / scale. */
  readonly scale: number;
  readonly rampLow: number;
  readonly rampSpan: number;
  /** No-lift texels count as zero and draw `noLift` where they hold most weight (`zeroOnNoLiftInterpolation`). */
  readonly zeroNoLift: boolean;
  /** Values at or below zero draw nothing (`hideNonPositiveValues`). */
  readonly hideNonPositive: boolean;
  /** Clear no-lift cells while retaining their stored height in interpolation. */
  readonly clearNoLift?: boolean;
  readonly noLift: Rgba;
  /**
   * No-lift texels draw `noLift` as a cross-hatch (`hatchLine`) over a faint wash of it, and valid texels carry a
   * hazard share in flag bits 2–5 (`STAR_HAZARD_SHIFT`), drawn as the hatch's lines over the band. The value blends
   * over valid texels only, so a hazard never lowers its neighbours' rating.
   */
  readonly hazardShare?: boolean;
  /**
   * At native detail, the point API's rule for unevaluated cells (`noLiftUnknown`): the nearest texel (its own half-open
   * half, lower side on the edge) decides. A `hazardShare` picture draws a hazard where that texel is one and blends the
   * rating over the valid texels elsewhere; any other picture takes that texel whole, value or veil, wherever a weighted
   * texel is no-lift.
   */
  readonly nearestStatus?: boolean;
  /** Cloud base tiers, drawn from these planes instead of `values` (`sampleCloud`); `rampLow` and `rampSpan` in metres. */
  readonly cloud?: CloudPlanes;
}

/** A texel's hazard line alpha as a fraction of the hatch's own: none without a share, else at least half, full from half. */
const texelLines = (flag: number): number => { const share = ((flag >> STAR_HAZARD_SHIFT) & 15) / 15; return share > 0 ? Math.max(0.5, Math.min(1, share / 0.5)) : 0; };
/** Hatch wash between the lines, as a fraction of the line alpha. */
export const HATCH_WASH = 0.2;
/** Both diagonals, 2 px lines every 8 CSS px, at CSS pixel (`x`, `y`) counted from the bottom left as `gl_FragCoord` is. */
export const hatchLine = (x: number, y: number): boolean => ((x + y) & 7) < 2 || ((x - y) & 7) < 2;

const CLEAR: Rgba = [0, 0, 0, 0];

/** The theme's 1024-entry lift ramp over 0 … 6700 m. */
export const liftRamp = (theme: MapTheme): Uint8Array => rampLutFor(theme);

let publishedNoLift: Rgba | null = null;
/** The published no-lift colour for a layer that zeroes no-lift cells (AGL lift), or transparent. */
export function liftNoLiftColour(layer: LiftLayer): Rgba {
  const noLift = compiledPalette().noLift;
  if (!LAYERS[layer].zeroOnNoLiftInterpolation || !noLift) return CLEAR;
  return publishedNoLift ??= [noLift[0]!, noLift[1]!, noLift[2]!, noLift[3]!];
}

/** A lift layer's plane of a lift mosaic, in metres over 0 … `MAX_LIFT_VAL`. */
export function liftPicture(mosaic: LiftMosaic, layer: LiftLayer, theme: MapTheme): NumericPicture {
  const agl = layerRecord(layer).lift?.reference === 'agl', spec = LAYERS[layer];
  return {
    values: agl ? mosaic.agl : mosaic.msl, flags: agl ? mosaic.aglFlags : mosaic.mslFlags, width: mosaic.width, height: mosaic.height,
    offset: LIFT_VALUE_OFFSET, scale: 1, rampLow: 0, rampSpan: MAX_LIFT_VAL,
    zeroNoLift: spec.zeroOnNoLiftInterpolation, hideNonPositive: spec.hideNonPositiveValues, noLift: liftNoLiftColour(layer), clearNoLift: themeOption(theme).remap
  };
}

/** A 1024-entry RGBA ramp sampling `sample(value, out, offset)` from `low` to `high`. */
export function sampledRamp(low: number, high: number, sample: (value: number, out: Uint8Array, offset: number) => void): Uint8Array {
  const ramp = new Uint8Array(STOP_RAMP_SIZE * 4);
  for (let i = 0; i < STOP_RAMP_SIZE; i++) sample(low + (i / (STOP_RAMP_SIZE - 1)) * (high - low), ramp, i * 4);
  return ramp;
}

const clampIndex = (value: number, size: number) => Math.min(size - 1, Math.max(0, value));

/** What `sampleTexel` reads at one point: the blended value (stored − offset) and the weight of no-lift texels in it. */
export interface TexelSample {
  value: number; noLiftWeight: number;
  /** The nearest texel's status where a gap leaves nothing. */
  status: number;
  /** Hazard line alpha as a fraction of the hatch's, blended over valid texels, on a `hazardShare` picture; else 0. */
  share: number;
  /** On a `nearestStatus` `hazardShare` picture, a valid nearest texel with a hazard among the blended ones. */
  hazardNearby: boolean;
}

/**
 * The value the numeric map draws at texel coordinate (`x`, `y`), where texel centres sit at
 * k + 0.5: the bilinear blend of the four nearest texels, or the nearest texel where one of them
 * is a gap (or no-lift, on a `nearestStatus` picture). No-lift texels count as zero when `zeroNoLift` is set, and not at all on a `hazardShare` picture. Returns false, with the
 * nearest texel's status in `out.status`, where the map draws nothing for want of data.
 * It allocates nothing, since day previews call it per pixel.
 */
export function sampleTexel(picture: NumericPicture, x: number, y: number, out: TexelSample): boolean {
  const { values: raw, flags, width, height, zeroNoLift } = picture;
  out.share = 0; out.hazardNearby = false;
  if (!width || !height) { out.status = STATUS_OUTSIDE; return false; }
  const px = x - 0.5, py = y - 0.5, ix = Math.floor(px), iy = Math.floor(py), fx = px - ix, fy = py - iy;
  // The nearest corner, as the point API picks it: the lower one up to and on the half.
  const near = (fx > 0.5 ? 1 : 0) | (fy > 0.5 ? 2 : 0);
  let value = 0, noLiftWeight = 0, validWeight = 0, lines = 0, gap = false, nearStatus = STATUS_VALID, nearIndex = 0;
  for (let corner = 0; corner < 4; corner++) {
    const dx = corner & 1, dy = corner >> 1, i = clampIndex(iy + dy, height) * width + clampIndex(ix + dx, width);
    const status = flags[i]! & STATUS_MASK, weight = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
    if (corner === near) { nearStatus = status; nearIndex = i; }
    // A corner the blend gives no weight cannot change the value, so its gap does not count.
    if (weight === 0) continue;
    if (status >= STATUS_UNAVAILABLE) { gap = true; continue; }
    let texelValue = raw[i]! - picture.offset;
    if (status === STATUS_NO_LIFT) { noLiftWeight += weight; if (picture.hazardShare) continue; if (zeroNoLift) texelValue = 0; }
    else if (picture.hazardShare) { validWeight += weight; lines += weight * texelLines(flags[i]!); }
    value += weight * texelValue;
  }
  if (!gap && validWeight > 0) { value /= validWeight; out.share = lines / validWeight; }
  if (!gap && picture.nearestStatus && noLiftWeight > 0) {
    if (picture.hazardShare) out.hazardNearby = nearStatus === STATUS_VALID;
    else value = nearStatus === STATUS_NO_LIFT && zeroNoLift ? 0 : raw[nearIndex]! - picture.offset;
    noLiftWeight = nearStatus === STATUS_NO_LIFT ? 1 : 0;
  }
  if (gap) {
    const i = clampIndex(Math.floor(y), height) * width + clampIndex(Math.floor(x), width), status = flags[i]! & STATUS_MASK;
    out.status = status;
    if (status >= STATUS_UNAVAILABLE) return false;
    const noLiftNearest = status === STATUS_NO_LIFT;
    value = noLiftNearest && zeroNoLift ? 0 : raw[i]! - picture.offset;
    noLiftWeight = noLiftNearest ? 1 : 0;
    out.share = picture.hazardShare && status === STATUS_VALID ? texelLines(flags[i]!) : 0;
  }
  out.value = value; out.noLiftWeight = noLiftWeight;
  return true;
}

/**
 * On a max-pooled level, the value (stored − offset) of the texel containing (`x`, `y`): the peak of its block. Where that
 * texel is not valid, the largest valid texel `sampleTexel` gives weight; null when none is.
 */
export function pooledPeak(picture: NumericPicture, x: number, y: number): number | null {
  const { values: raw, flags, width, height } = picture, own = clampIndex(Math.floor(y), height) * width + clampIndex(Math.floor(x), width);
  if ((flags[own]! & STATUS_MASK) === STATUS_VALID) return raw[own]! - picture.offset;
  const px = x - 0.5, py = y - 0.5, ix = Math.floor(px), iy = Math.floor(py), fx = px - ix, fy = py - iy;
  let peak: number | null = null;
  for (let corner = 0; corner < 4; corner++) {
    const dx = corner & 1, dy = corner >> 1, i = clampIndex(iy + dy, height) * width + clampIndex(ix + dx, width);
    if ((dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) > 0 && (flags[i]! & STATUS_MASK) === STATUS_VALID) peak = Math.max(peak ?? -Infinity, raw[i]! - picture.offset);
  }
  return peak;
}

/** Cloud base alphas: cumulus, maybe. */
export const CLOUD_ALPHA = [165, 70] as const;
/** Spreads-out stipple dots: dark on bases below `CLOUD_STIPPLE_LIGHT_M`, white above. Hilltop hatch lines. */
export const CLOUD_DOT_DARK: Rgba = [35, 35, 50, 130], CLOUD_DOT_LIGHT: Rgba = [255, 255, 255, 90], CLOUD_HILLS_LINE: Rgba = [70, 78, 90, 215];
export const CLOUD_STIPPLE_LIGHT_M = 3000;
/** 2 px dots on an 11 px checker lattice, at CSS pixel (`x`, `y`) as `hatchLine` counts it. */
const stippleDot = (x: number, y: number): boolean => ((Math.floor(x / 11) + Math.floor(y / 11)) & 1) === 0 && x % 11 < 2 && y % 11 < 2;
/** One diagonal, 1 px lines every 5 CSS px. */
const hillsLine = (x: number, y: number): boolean => (x + y) % 5 < 1;

const cloudScratch: CloudSample = { tier: 0, hills: false, base: 0 };
const put = (out: Uint8ClampedArray | Uint8Array, offset: number, [r, g, b, a]: Rgba) => { out[offset] = r; out[offset + 1] = g; out[offset + 2] = b; out[offset + 3] = a; };

/** `colourTexel` for a Cloud base picture: the band colour at the tier's alpha, the spreads-out stipple, then the hilltop hatch over any drawn tier. */
function colourCloud(picture: NumericPicture, cloud: CloudPlanes, x: number, y: number, ramp: Uint8Array, out: Uint8ClampedArray | Uint8Array, offset: number, px: number, py: number): void {
  const { tier, hills, base } = sampleCloud(cloud, x, y, cloudScratch);
  if (!tier) { out.fill(0, offset, offset + 4); return; }
  if (hills && hillsLine(px, py)) { put(out, offset, CLOUD_HILLS_LINE); return; }
  if (tier === CLOUD_SPREADS && stippleDot(px, py)) { put(out, offset, base >= CLOUD_STIPPLE_LIGHT_M ? CLOUD_DOT_LIGHT : CLOUD_DOT_DARK); return; }
  const position = Math.min(1, Math.max(0, (base - picture.rampLow) / picture.rampSpan)) * (STOP_RAMP_SIZE - 1), low = Math.floor(position), high = Math.min(STOP_RAMP_SIZE - 1, low + 1), t = position - low;
  for (let channel = 0; channel < 3; channel++) out[offset + channel] = Math.round(ramp[low * 4 + channel]! + (ramp[high * 4 + channel]! - ramp[low * 4 + channel]!) * t);
  out[offset + 3] = CLOUD_ALPHA[tier >= CLOUD_CUMULUS ? 0 : 1];
}

const scratch: TexelSample = { value: 0, noLiftWeight: 0, status: 0, share: 0, hazardNearby: false };

/**
 * Colours one point at texel coordinate (`x`, `y`) into `out` as straight-alpha RGBA (alpha 0 =
 * discarded), from `sampleTexel`; (`px`, `py`) is the output pixel for the hatch. This is the numeric map fragment shader (lift-map-layer.ts) on
 * the CPU at opacity 1; the GPU layer is tested against it. The shader also multiplies alpha by
 * the layer opacity. It allocates nothing, since day previews call it per pixel.
 */
export function colourTexel(picture: NumericPicture, x: number, y: number, ramp: Uint8Array, out: Uint8ClampedArray | Uint8Array, offset = 0, px = 0, py = 0): void {
  const { zeroNoLift, noLift } = picture;
  if (picture.cloud) { colourCloud(picture, picture.cloud, x, y, ramp, out, offset, px, py); return; }
  if (!sampleTexel(picture, x, y, scratch)) { out.fill(0, offset, offset + 4); return; }
  const { value, noLiftWeight, share } = scratch;
  if ((zeroNoLift || picture.clearNoLift) && noLiftWeight > 0.5) {
    const alpha = picture.hazardShare && !hatchLine(px, py) ? Math.round(noLift[3] * HATCH_WASH) : noLift[3];
    if (alpha > 0) { out[offset] = noLift[0]; out[offset + 1] = noLift[1]; out[offset + 2] = noLift[2]; out[offset + 3] = alpha; }
    else out.fill(0, offset, offset + 4);
    return;
  }
  if (picture.hideNonPositive && value <= 0) { out.fill(0, offset, offset + 4); return; }
  // Linear ramp lookup at t × 1023, as `texture()` filters the 1024-texel ramp.
  const position = Math.min(1, Math.max(0, (value - picture.rampLow) / picture.rampSpan)) * (STOP_RAMP_SIZE - 1), low = Math.floor(position), high = Math.min(STOP_RAMP_SIZE - 1, low + 1), t = position - low;
  const alpha = ramp[low * 4 + 3]! + (ramp[high * 4 + 3]! - ramp[low * 4 + 3]!) * t;
  if (share > 0 && hatchLine(px, py)) {
    // The hatch line over the band, straight alpha.
    const veil = noLift[3] / 255 * share, band = alpha / 255, total = veil + band * (1 - veil);
    for (let channel = 0; channel < 3; channel++) {
      const bandColour = (ramp[low * 4 + channel]! + (ramp[high * 4 + channel]! - ramp[low * 4 + channel]!) * t) / 255;
      out[offset + channel] = Math.round((noLift[channel]! / 255 * veil + bandColour * band * (1 - veil)) / total * 255);
    }
    out[offset + 3] = Math.round(total * 255);
    return;
  }
  if (alpha <= 0) { out.fill(0, offset, offset + 4); return; }
  for (let channel = 0; channel < 3; channel++) out[offset + channel] = Math.round(ramp[low * 4 + channel]! + (ramp[high * 4 + channel]! - ramp[low * 4 + channel]!) * t);
  out[offset + 3] = Math.round(alpha);
}

/** Texel-space rectangle drawn into a target image. */
interface TexelCrop { x: number; y: number; width: number; height: number }

/** Colours `crop` of a picture into `target`, sampling each pixel centre. */
export function colourMosaic(picture: NumericPicture, ramp: Uint8Array, target: ImageData, crop: TexelCrop): void {
  const { width, height, data } = target;
  for (let row = 0; row < height; row++) {
    const y = crop.y + (row + 0.5) * crop.height / height;
    for (let column = 0; column < width; column++) colourTexel(picture, crop.x + (column + 0.5) * crop.width / width, y, ramp, data, (row * width + column) * 4, column, height - 1 - row);
  }
}
