import type { LayerId } from './layers.js';

/** Absolute tolerance at a physical bound. The original finite value is stored (CAPE's none value aside). */
export const DIRECT_SCALAR_BOUNDARY = 1e-4;
const CAPE_NONE_FLOOR = -1.5;
const VISIBILITY_MAX_M = 60_000;

export function acceptDirectScalar(layer: LayerId, value: number | null): { value: number | null; invalid: boolean } {
  if (value === null || !Number.isFinite(value)) return { value: null, invalid: false };
  if (layer === 'wind-gust-10m' && value < 0) return { value: null, invalid: true };
  if (layer === 'visibility') {
    if (value < -DIRECT_SCALAR_BOUNDARY) return { value: null, invalid: true };
    return { value: Math.min(VISIBILITY_MAX_M, Math.max(0, value)), invalid: false };
  }
  if (layer === 'cloud-cover-total' || layer === 'cloud-cover-low' || layer === 'cloud-cover-mid' || layer === 'cloud-cover-high') {
    if (value < -DIRECT_SCALAR_BOUNDARY || value > 100 + DIRECT_SCALAR_BOUNDARY) return { value: null, invalid: true };
    return { value, invalid: false };
  }
  // CAPE is never negative: HRDPS writes -1 where no parcel is buoyant, which means none. Lower values are not CAPE.
  if (layer === 'cape-jkg') return value < CAPE_NONE_FLOOR ? { value: null, invalid: true } : { value: Math.max(0, value), invalid: false };
  return { value, invalid: false };
}
