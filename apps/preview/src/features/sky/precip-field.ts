import { MIN_RAIN_MMH } from '@av/contracts/wind-data';
import { mercY } from '../map/mercator';
import type { StormBolts } from './storm-bolts';

export { MIN_RAIN_MMH } from '@av/contracts/wind-data';
/** The rate the shower outline traces. */
export const SHOWER_CONTOUR_MMH = 0.65;
/** A showery cell is never smoothed below this, clearly above the outline so a lone shower still traces one. */
export const SHOWER_FLOOR_MMH = SHOWER_CONTOUR_MMH * 1.25;

const WEIGHT_LUT_MAX_MMH = 64;
const WEIGHT_LUT_SIZE = 1_280;

export interface PrecipBounds {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

export interface PrecipField {
  readonly key: string;
  readonly cols: number;
  readonly rows: number;
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
  readonly yNorth: number;
  readonly ySouth: number;
  readonly mmh: Float32Array;
  /** Per-cell validity bitmap (`1` = valid forecast cell, `0` = missing/outside coverage). */
  readonly valid: Uint8Array;
  readonly hasInvalid: boolean;
  readonly cellWeights?: Float32Array;
  readonly maxMmh: number;
  readonly wetFraction: number;
  readonly wetIndices: Uint32Array;
  readonly wetCdf: Float32Array;
  /** Storm texels of the crop, where the build marks any. */
  readonly bolts?: StormBolts;
}

let pow092Lut: Float32Array | null = null;

/** Spawn weight `mmh^0.92` for one cell; 0 for dry cells. */
export function mmhWeight(v: number): number {
  if (v <= 0) return 0;
  if (!pow092Lut) {
    const lut = new Float32Array(WEIGHT_LUT_SIZE + 1);
    for (let i = 0; i <= WEIGHT_LUT_SIZE; i++) {
      lut[i] = Math.pow((i / WEIGHT_LUT_SIZE) * WEIGHT_LUT_MAX_MMH, 0.92);
    }
    pow092Lut = lut;
  }
  if (v >= WEIGHT_LUT_MAX_MMH) return Math.pow(v, 0.92);
  const idx = ((v * (WEIGHT_LUT_SIZE / WEIGHT_LUT_MAX_MMH)) + 0.5) | 0;
  return pow092Lut[idx]!;
}

/** The 1-2-1 average of `centre` and its neighbours over the known ones (NaN unknown); an unknown centre stays unknown. */
function smooth121(before: number, centre: number, after: number): number {
  if (Number.isNaN(centre)) return centre;
  // All known: the plain sum, in the same order as ever.
  if (before === before && after === after) return (before + 2 * centre + after) * 0.25;
  const b = before === before ? before : 0, a = after === after ? after : 0;
  return (b + 2 * centre + a) / (2 + (before === before ? 1 : 0) + (after === after ? 1 : 0));
}

/**
 * A smoothed `mm/h` field from `cols × rows` rates in Web Mercator Y (row 0 at `bounds.north`; NaN unknown),
 * with a precomputed `cellWeights` (`mmh^0.92`) CDF so heavy rain cores concentrate drops realistically.
 */
export function precipFieldFromRates(raw: Float32Array, cols: number, rows: number, bounds: PrecipBounds, key = ''): PrecipField {
  // Two-pass separable 1-2-1 smoothing for organic storm boundaries & smooth inward cuffs. Unknown cells (NaN, outside
  // the model's grid) stay out of every average, so a wet edge at the grid boundary is not diluted, and stay unknown.
  const tmp = new Float32Array(cols * rows);
  const mmh = new Float32Array(cols * rows);
  let src = raw;
  for (let pass = 0; pass < 2; pass++) {
    for (let r = 0; r < rows; r++) {
      const row = r * cols;
      for (let c = 0; c < cols; c++) {
        const i = row + c;
        const l = c > 0 ? i - 1 : i;
        const rt = c + 1 < cols ? i + 1 : i;
        tmp[i] = smooth121(src[l]!, src[i]!, src[rt]!);
      }
    }
    for (let r = 0; r < rows; r++) {
      const row = r * cols;
      const up = r > 0 ? row - cols : row;
      const dn = r + 1 < rows ? row + cols : row;
      for (let c = 0; c < cols; c++) {
        const i = row + c;
        mmh[i] = smooth121(tmp[up + c]!, tmp[i]!, tmp[dn + c]!);
      }
    }
    src = mmh;
  }
  // Smoothing never takes a showery cell below the shower floor, so a lone shower survives; heavier edges stay soft.
  const valid = new Uint8Array(mmh.length);
  let validCount = 0;
  for (let i = 0; i < mmh.length; i++) {
    // Missing/unknown cells stay marked invalid (`valid[i] = 0`) instead of collapsing into dry 0 mm/h.
    if (Number.isNaN(mmh[i]!)) { mmh[i] = 0; continue; }
    valid[i] = 1;
    validCount++;
    const floor = Math.min(raw[i]!, SHOWER_FLOOR_MMH);
    if (floor > mmh[i]!) mmh[i] = floor;
  }

  const cellWeights = new Float32Array(mmh.length);
  let maxMmh = 0;
  let wetCount = 0;
  for (let i = 0; i < mmh.length; i++) {
    const v = mmh[i]!;
    if (v > maxMmh) maxMmh = v;
    if (v >= MIN_RAIN_MMH) {
      wetCount++;
      cellWeights[i] = mmhWeight(v);
    }
  }

  const wetIndices = new Uint32Array(wetCount);
  const wetCdf = new Float32Array(wetCount);
  let totalWeight = 0;
  let cursor = 0;
  for (let i = 0; i < mmh.length; i++) {
    const w = cellWeights[i]!;
    if (w > 0) {
      wetIndices[cursor] = i;
      totalWeight += w;
      wetCdf[cursor] = totalWeight;
      cursor++;
    }
  }
  if (totalWeight > 0) {
    const inv = 1 / totalWeight;
    for (let i = 0; i < wetCount; i++) wetCdf[i] = wetCdf[i]! * inv;
    wetCdf[wetCount - 1] = 1;
  }

  return {
    key,
    cols,
    rows,
    west: bounds.west,
    south: bounds.south,
    east: bounds.east,
    north: bounds.north,
    yNorth: mercY(bounds.north),
    ySouth: mercY(bounds.south),
    mmh,
    valid,
    hasInvalid: validCount < mmh.length,
    cellWeights,
    maxMmh,
    wetFraction: mmh.length > 0 ? wetCount / mmh.length : 0,
    wetIndices,
    wetCdf
  };
}

/**
 * Bilinearly samples precipitation intensity (`mm/h`) at `(lon, lat)` from a Mercator `PrecipField`.
 * Returns `null` over missing/invalid cells (never interpolating across invalid holes), and `0` outside bounds.
 */
export function samplePrecipMmh(field: PrecipField, lon: number, lat: number, precomputedMy?: number): number | null {
  if (lat < field.south || lat > field.north) return 0;
  if (!field.hasInvalid && field.maxMmh < MIN_RAIN_MMH) return 0;
  const spanLon = field.east - field.west;
  if (spanLon <= 0) return 0;
  let dLon = lon - field.west;
  if (spanLon < 359.5) {
    dLon = ((dLon % 360) + 360) % 360;
    if (dLon > spanLon) return 0;
  } else {
    dLon = ((dLon % 360) + 360) % 360;
  }
  const u = Math.max(0, Math.min(1, dLon / spanLon));
  const my = precomputedMy ?? mercY(lat);
  const v = Math.max(0, Math.min(1, (field.yNorth - my) / Math.max(1e-6, field.yNorth - field.ySouth)));
  const gx = u * (field.cols - 1);
  const gy = v * (field.rows - 1);
  const x0 = gx | 0, y0 = gy | 0;
  const x1 = x0 + 1 < field.cols ? x0 + 1 : x0;
  const y1 = y0 + 1 < field.rows ? y0 + 1 : y0;
  const fx = gx - x0, fy = gy - y0;
  const i00 = y0 * field.cols + x0;
  const i10 = y0 * field.cols + x1;
  const i01 = y1 * field.cols + x0;
  const i11 = y1 * field.cols + x1;
  if (field.hasInvalid) {
    const ok00 = field.valid[i00] === 1;
    const ok10 = field.valid[i10] === 1;
    const ok01 = field.valid[i01] === 1;
    const ok11 = field.valid[i11] === 1;
    if (!ok00 || !ok10 || !ok01 || !ok11) {
      const nx = fx < 0.5 ? x0 : x1;
      const ny = fy < 0.5 ? y0 : y1;
      const ni = ny * field.cols + nx;
      return field.valid[ni] === 1 ? field.mmh[ni]! : null;
    }
  }
  const v00 = field.mmh[i00]!;
  const v10 = field.mmh[i10]!;
  const v01 = field.mmh[i01]!;
  const v11 = field.mmh[i11]!;
  return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
}
