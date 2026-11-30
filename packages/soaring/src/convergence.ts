/** Boundary-layer mean motion of one native column. */
import { geometricWFromOmegaMps, mixingRatioFromDewPointKgKg } from '@av/thermodynamics';
import { CONVERGENCE_PARAMETERS as P, NATIVE_DIAGNOSTIC_PARAMETERS } from './parameters.js';

export interface VerticalMotionLevel {
  readonly heightM: number;
  readonly temperatureC: number;
  readonly pressureHpa?: number | null;
  readonly dewPointC?: number | null;
  readonly omegaPaS?: number | null;
  readonly uMps?: number | null;
  readonly vMps?: number | null;
}

/** Layer means in m/s; NaN where unavailable. The wind is Earth-relative. */
export interface BoundaryLayerMotion { wMps: number; uMps: number; vMps: number }

const finite = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * Pressure-weighted (mass-weighted) means of upward velocity and wind over
 * [terrain + lowerDepthFraction × depth, terrain + depth], written to `out`.
 * Ground is a level at `surfacePressureHpa` carrying `ground` (the 10 m wind
 * and its terrain-following w). A mean is NaN when a level the layer needs
 * lacks it, the layer passes the profile top, or no level lies inside it.
 * `levels` ascend above model terrain.
 */
export function boundaryLayerMotion(levels: readonly VerticalMotionLevel[], count: number, terrainM: number,
  surfacePressureHpa: number | null | undefined, depthM: number, ground: Readonly<BoundaryLayerMotion>, out: BoundaryLayerMotion): BoundaryLayerMotion {
  out.wMps = out.uMps = out.vMps = NaN;
  if (!finite(terrainM) || !finite(surfacePressureHpa) || !finite(depthM) || depthM <= 0) return out;
  const low = terrainM + P.lowerDepthFraction * depthM, high = terrainM + depthM;
  let z = terrainM, lnP = Math.log(surfacePressureHpa), w = ground.wMps, u = ground.uMps, v = ground.vMps;
  let sumW = 0, sumU = 0, sumV = 0, mass = 0, inside = false;
  for (let i = 0; i < count && z < high; i++) {
    const level = levels[i]!, { heightM: z2, pressureHpa: p2, temperatureC: t } = level;
    if (z2 <= terrainM + NATIVE_DIAGNOSTIC_PARAMETERS.minimumLevelAglM) continue;
    if (!finite(z2) || z2 <= z || !finite(p2)) return out;
    const r = finite(level.dewPointC) ? mixingRatioFromDewPointKgKg(level.dewPointC, p2) : 0;
    const w2 = finite(level.omegaPaS) ? geometricWFromOmegaMps(level.omegaPaS, p2, t, finite(r) && r >= 0 ? r / (1 + r) : 0) : NaN;
    const u2 = level.uMps ?? NaN, v2 = level.vMps ?? NaN, lnP2 = Math.log(p2), from = Math.max(z, low), to = Math.min(z2, high);
    if (to > from) {
      const a = (from - z) / (z2 - z), b = (to - z) / (z2 - z), dp = Math.exp(lnP + a * (lnP2 - lnP)) - Math.exp(lnP + b * (lnP2 - lnP));
      const mean = (lower: number, upper: number) => (lower + (a + b) / 2 * (upper - lower)) * dp;
      sumW += mean(w, w2); sumU += mean(u, u2); sumV += mean(v, v2); mass += dp;
    }
    inside ||= z2 > low && z2 < high;
    z = z2; lnP = lnP2; w = w2; u = u2; v = v2;
  }
  if (z < high || !inside || !(mass > 0)) return out;
  out.wMps = sumW / mass; out.uMps = sumU / mass; out.vMps = sumV / mass;
  return out;
}
