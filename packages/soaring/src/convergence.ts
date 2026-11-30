/** Boundary-layer mean vertical motion of one native column. */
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

const finite = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * Pressure-weighted (mass-weighted) mean upward velocity in m/s over
 * [terrain + lowerDepthFraction × depth, terrain + depth]. Ground is a level at
 * `surfacePressureHpa` carrying `groundWMps` (the 10 m wind's terrain-following
 * w). NaN when a level the layer needs lacks w, the layer passes the profile
 * top, or no level lies inside it. `levels` ascend above model terrain.
 */
export function boundaryLayerW(levels: readonly VerticalMotionLevel[], count: number, terrainM: number,
  surfacePressureHpa: number | null | undefined, depthM: number, groundWMps: number): number {
  if (!finite(terrainM) || !finite(surfacePressureHpa) || !finite(depthM) || depthM <= 0) return NaN;
  const low = terrainM + P.lowerDepthFraction * depthM, high = terrainM + depthM;
  let z = terrainM, lnP = Math.log(surfacePressureHpa), w = groundWMps, sum = 0, mass = 0, inside = false;
  for (let i = 0; i < count && z < high; i++) {
    const level = levels[i]!, { heightM: z2, pressureHpa: p2, temperatureC: t } = level;
    if (z2 <= terrainM + NATIVE_DIAGNOSTIC_PARAMETERS.minimumLevelAglM) continue;
    if (!finite(z2) || z2 <= z || !finite(p2)) return NaN;
    const r = finite(level.dewPointC) ? mixingRatioFromDewPointKgKg(level.dewPointC, p2) : 0;
    const w2 = finite(level.omegaPaS) ? geometricWFromOmegaMps(level.omegaPaS, p2, t, finite(r) && r >= 0 ? r / (1 + r) : 0) : NaN;
    const lnP2 = Math.log(p2), from = Math.max(z, low), to = Math.min(z2, high);
    if (to > from) {
      const a = (from - z) / (z2 - z), b = (to - z) / (z2 - z), dp = Math.exp(lnP + a * (lnP2 - lnP)) - Math.exp(lnP + b * (lnP2 - lnP));
      sum += (w + (a + b) / 2 * (w2 - w)) * dp; mass += dp;
    }
    inside ||= z2 > low && z2 < high;
    z = z2; lnP = lnP2; w = w2;
  }
  return z < high || !inside || !(mass > 0) ? NaN : sum / mass;
}
