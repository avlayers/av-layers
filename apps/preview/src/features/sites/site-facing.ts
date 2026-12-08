import type { GeoPoint } from '@av/client';
import { lonNear, METRES_PER_DEGREE } from '../map/mercator';

/** Ground the facing test averages, metres out from the point. */
export const FACING_FROM_M = 100, FACING_TO_M = 500, FACING_STEP_M = 50;
/** A point faces a sector whose ground falls at least this far on average (about a 13% slope) … */
export const FACING_MIN_DROP_M = 40;
/** … and at least this share of the steepest sector's fall. */
export const FACING_SHARE = 0.8;

const BEARINGS = 16;
const RAD = Math.PI / 180;

/**
 * Sectors a point faces from the 16 mean drops (`z0 - mean(z)` along bearings 0°..337.5° by 22.5°):
 * two bits per compass sector from N clockwise, 2 good (not yet widened to possible neighbours).
 */
export function facingSectors(falls: readonly number[]): number {
  if (falls.length !== BEARINGS || falls.some(Number.isNaN)) return 0;
  const sectors = Array.from({ length: 8 }, (_, s) => falls[(2 * s + 15) % 16]! / 4 + falls[2 * s]! / 2 + falls[2 * s + 1]! / 4);
  const steepest = Math.max(...sectors), floor = Math.max(FACING_MIN_DROP_M, FACING_SHARE * steepest);
  return steepest < FACING_MIN_DROP_M ? 0 : sectors.reduce((code, fall, s) => fall >= floor ? code | 2 << (2 * s) : code, 0);
}

/** Widens every good (2) sector so its two compass neighbours count as at least possible (1). */
export function widenSectors(code: number): number {
  let out = 0;
  for (let i = 0; i < 8; i++) {
    const level = code >> (2 * i) & 3;
    const widened = level || ((code >> (2 * ((i + 7) % 8)) & 3) === 2 || (code >> (2 * ((i + 1) % 8)) & 3) === 2 ? 1 : 0);
    out |= widened << (2 * i);
  }
  return out;
}

/** `[center, ...16 bearings × rings]` sampled around `center` for terrain-facing estimation. */
export function facingSamplePoints(center: GeoPoint): GeoPoint[] {
  const cosLat = Math.max(0.05, Math.cos(center.lat * RAD));
  const points: GeoPoint[] = [center];
  for (let k = 0; k < BEARINGS; k++) {
    const angle = k * Math.PI / 8, sin = Math.sin(angle), cos = Math.cos(angle);
    for (let r = FACING_FROM_M; r <= FACING_TO_M; r += FACING_STEP_M) {
      points.push({
        lat: Math.max(-85, Math.min(85, center.lat + r * cos / METRES_PER_DEGREE)),
        lon: lonNear(center.lon + r * sin / (METRES_PER_DEGREE * cosLat), 0)
      });
    }
  }
  return points;
}

/** Widened terrain-facing sectors from `heights` matching `facingSamplePoints`; null if any height is missing. */
export function facingFromHeights(heights: ArrayLike<number>): number | null {
  const rings = Math.floor((FACING_TO_M - FACING_FROM_M) / FACING_STEP_M) + 1;
  if (heights.length < 1 + BEARINGS * rings) return null;
  const z0 = heights[0]!;
  if (!Number.isFinite(z0)) return null;
  const falls: number[] = [];
  for (let k = 0; k < BEARINGS; k++) {
    let sum = 0;
    const offset = 1 + k * rings;
    for (let i = 0; i < rings; i++) {
      const value = heights[offset + i]!;
      if (!Number.isFinite(value)) return null;
      sum += value;
    }
    falls.push(z0 - sum / rings);
  }
  return widenSectors(facingSectors(falls));
}

/** Estimates widened terrain-facing wind sectors around `point` from the basemap's DEM tiles; null if offline or unavailable. */
export async function estimateFacing(point: GeoPoint, signal: AbortSignal): Promise<number | null> {
  const { groundAlong } = await import('../route/route-ground');
  const heights = await groundAlong(facingSamplePoints(point), signal);
  return signal.aborted ? null : facingFromHeights(heights);
}
