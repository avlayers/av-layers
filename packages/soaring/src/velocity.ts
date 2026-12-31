/** Lenschow updraft profile and usable depth above ground for a chosen sink rate. */
import { DEFAULT_SOARING_PARAMETERS } from './parameters.js';

const {
  lenschowScale: LENSCHOW_SCALE,
  lenschowShape: LENSCHOW_SHAPE,
  maximumBisectionIterations: MAX_ROOT_ITERATIONS
} = DEFAULT_SOARING_PARAMETERS;

export const METRES_PER_FOOT = 0.3048;
export const FEET_PER_MINUTE_TO_MPS = METRES_PER_FOOT / 60;
export const KPH_PER_MPS = 3.6;
export const KNOTS_PER_MPS = 3600 / 1852;

/** Classic wxtofly / RASP minimum sink rate in meters per second (225 ft/min, ~1.143 m/s). */
export const WXTOFLY_SINK_MPS = 225 * FEET_PER_MINUTE_TO_MPS;

/** Default operational paraglider sink-rate threshold in meters per second (1.2 m/s). */
export const SINK_RATE_MPS = DEFAULT_SOARING_PARAMETERS.sinkRateMps;

export const LENSCHOW_PEAK_ZETA = DEFAULT_SOARING_PARAMETERS.lenschowPeakZeta;

export const LENSCHOW_F_MAX =
  LENSCHOW_SCALE * /* @__PURE__ */ Math.cbrt(LENSCHOW_PEAK_ZETA) * (1 - LENSCHOW_SHAPE * LENSCHOW_PEAK_ZETA);

export function lenschowNormalizedUpdraft(zeta: number): number {
  return Number.isFinite(zeta) && zeta > 0 ? LENSCHOW_SCALE * Math.cbrt(zeta) * (1 - LENSCHOW_SHAPE * zeta) : 0;
}

export function usableLiftDepthM(depthM: number, velocityMps: number, sinkRateMps: number = SINK_RATE_MPS): number | null {
  if (
    !Number.isFinite(depthM) ||
    !Number.isFinite(velocityMps) ||
    !Number.isFinite(sinkRateMps) ||
    depthM <= 0 ||
    velocityMps <= 0 ||
    sinkRateMps <= 0 ||
    velocityMps * LENSCHOW_F_MAX < sinkRateMps
  ) {
    return null;
  }
  if (velocityMps * lenschowNormalizedUpdraft(1) >= sinkRateMps) return depthM;
  // Solve a·u − a·b·u⁴ = sink/w for u = ζ^(1/3) past the peak: the curve is concave and falling there and below
  // the target at u = 1, so Newton from u = 1 descends onto the root. A target rounded past the maximum walks below
  // the peak, so clamp there.
  const target = sinkRateMps / velocityMps, a = LENSCHOW_SCALE, ab = LENSCHOW_SCALE * LENSCHOW_SHAPE;
  let u = 1;
  for (let i = 0; i < MAX_ROOT_ITERATIONS; i++) {
    const u3 = u * u * u, next = u - (a * u - ab * u3 * u - target) / (a - 4 * ab * u3);
    if (!(next < u)) break;
    u = next;
  }
  return u * u * u < LENSCHOW_PEAK_ZETA ? depthM * LENSCHOW_PEAK_ZETA : depthM * u * u * u;
}
