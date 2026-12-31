// The Sounding's column: the air by height, the surface parcel the lift model starts at the drawn ground, its ascent and
// the trigger temperature. The floor rule restates `@av/soaring` column.ts and `@av/forecast` terrain-column.ts for the
// one donor column the browser holds.

import {
  boltonLclHeightMetersAgl, dewPointFromMixingRatioC, mixingRatioFromDewPointKgKg, saturationMixingRatioGPerKg, saturationVaporPressureHpa,
  virtualTemperatureK,
} from '@av/thermodynamics';
import {
  DRY_AIR_CP as CP, DRY_AIR_GAS_CONSTANT as RD, DRY_LAPSE_RATE_K_PER_M as DRY_LAPSE, GRAVITY_MPS2 as G,
  LATENT_HEAT_VAPORIZATION as L, WATER_DRY_AIR_MOLAR_MASS_RATIO as EPS, ZERO_CELSIUS_K as K,
} from '@av/thermodynamics/constants';
import type { PublishedForecastHour } from './internal-meteo.ts';

/** column.ts's dry lapse, K/m. */
export { DRY_LAPSE };
/** `TERRAIN_COLUMN_PARAMETERS.maximumBelowGroundExtrapolationM`: deeper floors take clearance lift, with no parcel. */
export const MAX_BELOW_GROUND_M = 1000;
/** Parcel ascent step, m. */
export const STEP_M = 25;

/** Pseudo-adiabatic lapse rate, K/m, of saturated air at `tempC` and `pressureHpa`. */
export function saturatedLapseKPerM(tempC: number, pressureHpa: number): number {
  const tk = tempC + K, rs = saturationMixingRatioGPerKg(pressureHpa, tempC) / 1000;
  return G * (1 + L * rs / (RD * tk)) / (CP + L * L * rs * EPS / (RD * tk * tk));
}

interface Level { readonly z: number; readonly t: number; readonly p: number | null }

/** True when fine terrain lies >1,000 m below model terrain (or `/profile` reports below-ground bridge exceedance without fine terrain). */
export function isBelowGroundBridgeExceeded(
  hour: Pick<PublishedForecastHour, 'modelTerrainM' | 'fineTerrainM' | 'belowGroundBridgeExceeded'>,
): boolean {
  const h0 = hour.modelTerrainM, fine = hour.fineTerrainM;
  if (h0 !== null && Number.isFinite(h0) && fine != null && Number.isFinite(fine)) return h0 - fine > MAX_BELOW_GROUND_M;
  return hour.belowGroundBridgeExceeded === true;
}

/** One hour's column at one point: air and dew point by height (m MSL) and pressure by height. */
export interface SoundingColumn {
  /** Model ground, m MSL. */
  readonly modelGroundM: number;
  /** The drawn ground: fine terrain, else model ground. */
  readonly floorM: number;
  /** Highest level with a temperature, m MSL. */
  readonly topM: number;
  /** True when the below-ground bridge (>1,000 m below model ground) was exceeded. */
  readonly belowGroundBridgeExceeded: boolean;
  /** Air temperature at `z`, °C, as the lift model reads it (NaN above the top). */
  air(z: number): number;
  /** Pressure at `z`, hPa. */
  pressure(z: number): number;
  /** The parcel's start at the floor (°C) and its dew point; null when the hour has no surface state or the floor is out of reach. */
  readonly parcel: { readonly t: number; readonly td: number } | null;
}

/** Builds an hour's column; null without model ground or two levels with temperatures above it. */
export function soundingColumn(hour: PublishedForecastHour): SoundingColumn | null {
  const h0 = hour.modelTerrainM;
  if (h0 === null || !Number.isFinite(h0)) return null;
  const levels: Level[] = hour.levels
    .filter(l => l.heightM !== null && Number.isFinite(l.heightM) && l.heightM > h0 && l.temperatureC !== null && Number.isFinite(l.temperatureC))
    .map(l => ({ z: l.heightM!, t: l.temperatureC!, p: l.pressureHpa !== null && Number.isFinite(l.pressureHpa) ? l.pressureHpa : null }));
  if (levels.length < 2) return null;
  const first = levels[0]!, second = levels[1]!;
  const lapse = Math.max(0, Math.min(DRY_LAPSE, (first.t - second.t) / (second.z - first.z)));
  const atGround = first.t + lapse * (first.z - h0);
  /** column.ts `#donorTemperatureC` with `belowGroundDz` = (h0 − z), or the damped depth terrain-column uses for the surface state. */
  const air = (z: number, damped = false): number => {
    if (z < h0) { const dz = h0 - z; return atGround + DRY_LAPSE * (damped ? dz / (1 + dz / (0.5 * MAX_BELOW_GROUND_M)) : dz); }
    if (z <= first.z) return first.t + lapse * (first.z - z);
    let j = 1;
    while (j < levels.length && levels[j]!.z < z) j++;
    if (j === levels.length) return NaN;
    const a = levels[j - 1]!, b = levels[j]!;
    return a.t + (z - a.z) / (b.z - a.z) * (b.t - a.t);
  };

  // Pressure: log-linear between levels that carry one, hypsometric from the surface or the lowest of them below.
  const withP = levels.filter((l): l is Level & { p: number } => l.p !== null && l.p > 0);
  const ps = hour.surfacePressureHpa ?? null;
  const anchors = [...(ps !== null && ps > 0 ? [{ z: h0, t: hour.surface.temperatureC ?? atGround, p: ps }] : []), ...withP];
  const pressure = (z: number): number => {
    if (!anchors.length) return NaN;
    let j = 0;
    while (j < anchors.length && anchors[j]!.z < z) j++;
    if (j > 0 && j < anchors.length) {
      const a = anchors[j - 1]!, b = anchors[j]!;
      return Math.exp(Math.log(a.p) + (z - a.z) / (b.z - a.z) * (Math.log(b.p) - Math.log(a.p)));
    }
    const a = anchors[j === 0 ? 0 : anchors.length - 1]!;
    const mean = (a.t + (Number.isFinite(air(z)) ? air(z) : a.t)) / 2 + K;
    return a.p * Math.exp(-G * (z - a.z) / (RD * mean));
  };

  const floorM = hour.fineTerrainM ?? h0;
  const bridgeExceeded = isBelowGroundBridgeExceeded(hour);
  const t2 = hour.surface.temperatureC, td2 = hour.surface.dewPointC;
  let parcel: SoundingColumn['parcel'] = null;
  if (t2 !== null && td2 !== null && ps !== null && ps > 0 && !bridgeExceeded) {
    const excess = t2 - atGround;
    if (floorM === h0) parcel = { t: t2, td: Math.min(td2, t2) };
    else {
      // terrain-column.ts: hydrostatic state and humidity from the damped environment, the parcel from the undamped one.
      const r0 = mixingRatioFromDewPointKgKg(Math.min(td2, t2), ps), tf = air(floorM, true) + excess + K;
      const rh = ps * r0 / (EPS + r0) / saturationVaporPressureHpa(t2);
      const tv = virtualTemperatureK((t2 + K + tf) / 2, r0);
      const pf = ps * Math.exp(-G * (floorM - h0) / (RD * tv));
      const vf = rh * saturationVaporPressureHpa(tf - K), rf = EPS * vf / (pf - vf);
      const t = air(floorM) + excess;
      if (Number.isFinite(t) && rf > 0) parcel = { t, td: Math.min(t, dewPointFromMixingRatioC(rf, pf)) };
    }
  }
  return { modelGroundM: h0, floorM, topM: levels.at(-1)!.z, belowGroundBridgeExceeded: bridgeExceeded, air: z => air(z), pressure, parcel };
}

/** Where the floor parcel saturates (its LCL, as `@av/soaring` native.ts reads a surface parcel), m MSL; null without a parcel. */
export const parcelLclM = (column: SoundingColumn): number | null =>
  column.parcel ? column.floorM + boltonLclHeightMetersAgl(column.parcel.t, column.parcel.td) : null;

/** The parcel's temperature by height from the floor to `topM`: dry up to `moistFromM` (null: dry throughout), saturated above. */
export function parcelTrace(column: SoundingColumn, moistFromM: number | null, topM: number): { z: number; t: number }[] {
  if (!column.parcel) return [];
  const out = [{ z: column.floorM, t: column.parcel.t }];
  let z = column.floorM, t = column.parcel.t;
  while (z < topM) {
    const dz = Math.min(STEP_M, topM - z);
    const moist = moistFromM !== null && z >= moistFromM;
    const dryDz = !moist && moistFromM !== null && z + dz > moistFromM ? moistFromM - z : moist ? 0 : dz;
    t -= DRY_LAPSE * dryDz;
    if (dz > dryDz) t -= saturatedLapseKPerM(t, column.pressure(z + dryDz)) * (dz - dryDz);
    z += dz;
    out.push({ z, t });
  }
  return out;
}

/**
 * The trigger (convective) temperature, °C: where the floor parcel's mixing-ratio line meets the air (the convective
 * condensation level), brought dry-adiabatically down to the floor. Null when the line never meets the air below `topM`.
 */
export function triggerTemperatureC(column: SoundingColumn, topM: number): number | null {
  if (!column.parcel) return null;
  const r = mixingRatioFromDewPointKgKg(column.parcel.td, column.pressure(column.floorM));
  for (let z = column.floorM; z <= topM; z += STEP_M) {
    const t = column.air(z);
    if (!Number.isFinite(t)) return null;
    if (dewPointFromMixingRatioC(r, column.pressure(z)) >= t) return t + DRY_LAPSE * (z - column.floorM);
  }
  return null;
}
