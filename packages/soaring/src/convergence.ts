/** Boundary-layer mean vertical motion of one native column. */
import { geometricWFromOmegaMps, mixingRatioFromDewPointKgKg } from '@av/thermodynamics';
import { CONVERGENCE_PARAMETERS as P, NATIVE_DIAGNOSTIC_PARAMETERS } from './parameters.js';

export interface VerticalMotionLevel {
  readonly heightM: number;
  readonly temperatureC: number;
  readonly pressureHpa?: number | null;
  readonly dewPointC?: number | null;
  readonly omegaPaS?: number | null;
}

const finite = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * Pressure-weighted (mass-weighted) mean upward velocity in m/s over
 * [terrain + lowerDepthFraction × depth, terrain + depth], or null when a level
 * the layer needs is missing, the layer is above the profile, or no level lies
 * inside it. Ground is a level at `surfacePressureHpa` with `groundWMps`, the
 * terrain-following 10 m wind's w. `levels` ascend above model terrain.
 */
export function blMeanUpwardVelocityMps(levels: readonly VerticalMotionLevel[], count: number, terrainM: number,
  surfacePressureHpa: number | null | undefined, depthM: number, groundWMps: number): number | null {
  if (!finite(terrainM) || !finite(surfacePressureHpa) || !finite(depthM) || depthM <= 0 || !finite(groundWMps)) return null;
  const low = terrainM + P.lowerDepthFraction * depthM, high = terrainM + depthM;
  let z = terrainM, lnP = Math.log(surfacePressureHpa), w = groundWMps, sum = 0, mass = 0, inside = false;
  for (let i = 0; i < count && z < high; i++) {
    const level = levels[i]!, { heightM: z2, pressureHpa: p2, temperatureC: t } = level;
    if (z2 <= terrainM + NATIVE_DIAGNOSTIC_PARAMETERS.minimumLevelAglM) continue;
    const r = finite(level.dewPointC) && finite(p2) ? mixingRatioFromDewPointKgKg(level.dewPointC, p2) : 0;
    const w2 = finite(level.omegaPaS) && finite(p2) ? geometricWFromOmegaMps(level.omegaPaS, p2, t, finite(r) && r >= 0 ? r / (1 + r) : 0) : NaN;
    if (!finite(z2) || z2 <= z || !finite(w2)) return null;
    const lnP2 = Math.log(p2!), from = Math.max(z, low), to = Math.min(z2, high);
    if (to > from) {
      const at = (height: number) => (height - z) / (z2 - z);
      const a = at(from), b = at(to), pa = Math.exp(lnP + a * (lnP2 - lnP)), pb = Math.exp(lnP + b * (lnP2 - lnP));
      sum += 0.5 * (w + a * (w2 - w) + w + b * (w2 - w)) * (pa - pb); mass += pa - pb;
    }
    inside ||= z2 > low && z2 < high;
    z = z2; lnP = lnP2; w = w2;
  }
  return z >= high && inside && mass > 0 ? sum / mass : null;
}
