/** Vertical motion of one native column, as layer means: the boundary layer's, its terrain-forced part, and the motion above it. */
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

/** Avoid cancellation in 1/x − 1/expm1(x) for thin pressure slices. */
const SERIES_LOG_PRESSURE_SPAN = 1e-3;
const finite = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * Pressure-weighted (mass-weighted) mean upward velocity in m/s over [lowM, highM] MSL. Ground is a
 * level at `surfacePressureHpa` carrying `groundWMps`, interpolated linearly between bracketing
 * levels. A finite `slopeEast` reads each level's terrain-forced w, its wind dotted with the
 * terrain slope and decayed by exp(−AGL / `decayM`), in place of its model w, and `speed` reads its wind
 * speed. Pressure is log-linear and w linear in height within each segment, integrated exactly. NaN when a level the
 * layer needs lacks its value or pressure that falls with height, or the profile covers under `minimumSpanM` of the layer.
 */
function layerMeanW(levels: readonly VerticalMotionLevel[], count: number, terrainM: number, surfacePressureHpa: number | null | undefined,
  lowM: number, highM: number, groundWMps: number, minimumSpanM: number, slopeEast = NaN, slopeNorth = NaN, decayM = NaN, speed = false): number {
  if (!finite(terrainM) || !finite(surfacePressureHpa) || !(highM > lowM)) return NaN;
  const forced = Number.isFinite(slopeEast);
  let z = terrainM, lnP = Math.log(surfacePressureHpa), w = groundWMps, sum = 0, mass = 0, covered = lowM;
  for (let i = 0; i < count && z < highM; i++) {
    const level = levels[i]!, { heightM: z2, pressureHpa: p2, temperatureC: t } = level;
    if (z2 <= terrainM + NATIVE_DIAGNOSTIC_PARAMETERS.minimumLevelAglM) continue;
    if (!finite(z2) || z2 <= z || !finite(p2) || !(p2 > 0) || !(Math.log(p2) < lnP)) return NaN;
    let w2 = NaN;
    if (speed) {
      if (finite(level.uMps) && finite(level.vMps)) w2 = Math.hypot(level.uMps, level.vMps);
    } else if (forced) {
      if (finite(level.uMps) && finite(level.vMps)) w2 = (level.uMps * slopeEast + level.vMps * slopeNorth) * Math.exp(-(z2 - terrainM) / decayM);
    } else if (finite(level.omegaPaS)) {
      const r = finite(level.dewPointC) ? mixingRatioFromDewPointKgKg(level.dewPointC, p2) : 0;
      w2 = geometricWFromOmegaMps(level.omegaPaS, p2, t, finite(r) && r >= 0 ? r / (1 + r) : 0);
    }
    const lnP2 = Math.log(p2), from = Math.max(z, lowM), to = Math.min(z2, highM);
    if (to > from) {
      const a = (from - z) / (z2 - z), b = (to - z) / (z2 - z), dp = Math.exp(lnP + a * (lnP2 - lnP)) - Math.exp(lnP + b * (lnP2 - lnP));
      // Mass-weighted mean position in [a, b] under p ∝ exp(−k s): (b − a)(1/x − 1/expm1(x)), x = k(b − a).
      const x = (lnP - lnP2) * (b - a), mean = a + (b - a) * (x < SERIES_LOG_PRESSURE_SPAN ? 0.5 - x / 12 : 1 / x - 1 / Math.expm1(x));
      sum += (w + mean * (w2 - w)) * dp; mass += dp; covered = to;
    }
    z = z2; lnP = lnP2; w = w2;
  }
  return mass > 0 && covered - lowM >= Math.min(minimumSpanM, highM - lowM) ? sum / mass : NaN;
}

/**
 * Mean model w over [terrain + lowerDepthFraction × depth, terrain + depth]: the boundary layer's
 * upper three quarters. `groundWMps` is the 10 m wind's terrain-following w. `levels` ascend above model terrain.
 */
export function boundaryLayerW(levels: readonly VerticalMotionLevel[], count: number, terrainM: number,
  surfacePressureHpa: number | null | undefined, depthM: number, groundWMps: number): number {
  return finite(depthM) && depthM > 0
    ? layerMeanW(levels, count, terrainM, surfacePressureHpa, terrainM + P.lowerDepthFraction * depthM, terrainM + depthM, groundWMps, Infinity) : NaN;
}

/**
 * Mean terrain-forced w over the same layer: each level's wind (earth-relative) dotted with the terrain
 * slope (`slopeEast`, `slopeNorth`, m/m), decayed by exp(−AGL / `decayM`), with `groundWMps` at ground.
 */
export function terrainForcedW(levels: readonly VerticalMotionLevel[], count: number, terrainM: number,
  surfacePressureHpa: number | null | undefined, depthM: number, groundWMps: number, slopeEast: number, slopeNorth: number, decayM: number): number {
  return finite(depthM) && depthM > 0 && Number.isFinite(slopeEast) && Number.isFinite(slopeNorth) && decayM > 0
    ? layerMeanW(levels, count, terrainM, surfacePressureHpa, terrainM + P.lowerDepthFraction * depthM, terrainM + depthM, groundWMps, Infinity, slopeEast, slopeNorth, decayM) : NaN;
}

/**
 * Mean model w over the `aloftDepthM` above terrain + depth + `aloftBaseAboveLayerM`: motion well above
 * the boundary layer, weighted by how far the window's mean wind speed lies from `aloftCalmWindMps` (0)
 * to `aloftWaveWindMps` (1), because terrain raises no wave in light wind and deep ascent there is a
 * convergence line's own. A profile that ends inside the window answers from at least `minimumAloftSpanM`
 * of it; NaN when the window's w or wind is missing.
 */
export function aloftW(levels: readonly VerticalMotionLevel[], count: number, terrainM: number,
  surfacePressureHpa: number | null | undefined, depthM: number): number {
  if (!(finite(depthM) && depthM > 0)) return NaN;
  const low = terrainM + depthM + P.aloftBaseAboveLayerM, high = low + P.aloftDepthM;
  const wind = layerMeanW(levels, count, terrainM, surfacePressureHpa, low, high, NaN, P.minimumAloftSpanM, NaN, NaN, NaN, true);
  const weight = Math.min(1, Math.max(0, (wind - P.aloftCalmWindMps) / (P.aloftWaveWindMps - P.aloftCalmWindMps)));
  // A calm window removes nothing whatever its w, so its w is not read.
  return weight > 0 ? weight * layerMeanW(levels, count, terrainM, surfacePressureHpa, low, high, NaN, P.minimumAloftSpanM) : weight;
}

/**
 * `w` with the larger of the parts `terrain` and `aloft` account for removed: `w − part` when that keeps
 * `w`'s sign, else 0. A part that opposes `w` or is missing removes nothing. The parts are not summed,
 * because flow forced up a slope continues above the boundary layer and would count twice. The result
 * never exceeds `w` in magnitude or changes its sign.
 */
export function unexplainedW(w: number, terrain: number, aloft: number): number {
  const part = Math.max(w * terrain > 0 ? Math.abs(terrain) : 0, w * aloft > 0 ? Math.abs(aloft) : 0), rest = Math.abs(w) - part;
  return part === 0 ? w : rest > 0 ? Math.sign(w) * rest : 0;
}
