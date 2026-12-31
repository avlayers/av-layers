/** Formulas for moist air. */
import { overIceHpa as overIce, saturationVaporPressureHpa as overWater } from '@av/thermodynamics';
import { CLOUD_PHASE_SPAN_C, ISA } from '@av/thermodynamics/constants';
import type { Level } from './hour.ts';
import { clamp, isNum } from './math.ts';

export { overWater, overIce };
/** Cloud humidity 0–1: against water above 0 °C, against ice below −23 °C, and a ramp between. */
export function cloudRh(t: number, dew: number): number {
  const water = clamp((t + CLOUD_PHASE_SPAN_C) / CLOUD_PHASE_SPAN_C) ** 2;
  return Math.min(1, overWater(dew) / (water * overWater(t) + (1 - water) * (t < 0 ? overIce(t) : overWater(t))));
}
/** The same against water only, for supercooled drops. */
export const liquidRh = (t: number, dew: number): number => Math.min(1, overWater(dew) / overWater(t));
/** V2 wet-bulb approximation (#1542). 1555 K is consistent with ε·Lv/cp ≈ 0.622 × 2500 K.
 * For the mixing ratio and heat balance see Stull, eqs. 4.4 and 4.17.
 * https://www.eoas.ubc.ca/books/Practical_Meteorology/mse3/Ch04-Moist.pdf#page=9 */
const WET_BULB = { mixingScaleK: 1555, maxVapourShare: 0.5, bisections: 12 } as const;
/** Wet-bulb temperature, °C, by bisection. */
export function wetBulb(t: number, dew: number, pressure: number): number {
  const mixing = (x: number) => {
    const e = Math.min(pressure * WET_BULB.maxVapourShare, overWater(x));
    return (WET_BULB.mixingScaleK * e) / (pressure - e);
  };
  const target = t + mixing(dew);
  let lo = Math.min(dew, t);
  let hi = t;
  for (let i = 0; i < WET_BULB.bisections; i++) {
    const m = (lo + hi) / 2;
    if (m + mixing(m) <= target) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
}
/** Pressure at a height in a standard atmosphere, hPa. */
export const pressureAt = (z: number): number =>
  ISA.seaLevelHpa * (1 - (ISA.lapseKPerM * z) / ISA.seaLevelK) ** ISA.pressureExponent;
/** The height of a pressure in a standard atmosphere, m. */
export const heightAt = (pressure: number): number =>
  (ISA.seaLevelK / ISA.lapseKPerM) * (1 - (pressure / ISA.seaLevelHpa) ** (1 / ISA.pressureExponent));
/** A pressure reduced to sea level, as for the setting of an altimeter (QNH). */
export const atSeaLevel = (pressure: number, z: number): number => (pressure * pressureAt(0)) / pressureAt(z);

/** Profile support in metres (#1542). Single-sided estimates reach farther below the first level than above the last. */
const PROFILE_REACH_M = { below: 250, between: 1500, above: 150 } as const;

type Field = 'temp' | 'dew' | 'u' | 'v' | 'up';
/** The value of a level at any height, interpolated; null in a gap and beyond the ends. */
export function at(levels: readonly Level[], field: Field, z: number): number | null {
  let below: Level | null = null;
  for (const l of levels) {
    const v = l[field];
    if (!isNum(v)) continue;
    if (l.z >= z) {
      if (!below) return l.z - z <= PROFILE_REACH_M.below ? v : null;
      if (l.z - below.z > PROFILE_REACH_M.between) return null;
      return below[field]! + ((v - below[field]!) * (z - below.z)) / (l.z - below.z || 1);
    }
    below = l;
  }
  return below && z - below.z <= PROFILE_REACH_M.above ? below[field] : null;
}
