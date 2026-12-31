/** Formulas for moist air. */
import type { Level } from './hour.ts';
import { clamp, isNum } from './math.ts';

const ZERO = 273.15;
/** Vapour pressure of saturated air over water, hPa (Bolton 1980). */
export const overWater = (t: number): number => 6.112 * Math.exp((17.67 * t) / (t + 243.5));
/** The same over ice (Murphy and Koop 2005). */
export const overIce = (t: number): number => {
  const k = t + ZERO;
  return Math.exp(9.550426 - 5723.265 / k + 3.53068 * Math.log(k) - 0.00728332 * k) / 100;
};
/** Cloud humidity 0–1: against water above 0 °C, against ice below −23 °C, and a ramp between. */
export function cloudRh(t: number, dew: number): number {
  const water = clamp((t + 23) / 23) ** 2;
  return Math.min(1, overWater(dew) / (water * overWater(t) + (1 - water) * (t < 0 ? overIce(t) : overWater(t))));
}
/** The same against water only, for supercooled drops. */
export const liquidRh = (t: number, dew: number): number => Math.min(1, overWater(dew) / overWater(t));
/** Wet-bulb temperature, °C, by bisection. */
export function wetBulb(t: number, dew: number, pressure: number): number {
  const mixing = (x: number) => {
    const e = Math.min(pressure * 0.5, overWater(x));
    return (1555 * e) / (pressure - e);
  };
  const target = t + mixing(dew);
  let lo = Math.min(dew, t);
  let hi = t;
  for (let i = 0; i < 12; i++) {
    const m = (lo + hi) / 2;
    if (m + mixing(m) <= target) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
}
/** Pressure at a height in a standard atmosphere, hPa. */
export const pressureAt = (z: number): number => 1013.25 * (1 - (0.0065 * z) / 288.15) ** 5.25588;
/** The height of a pressure in a standard atmosphere, m. */
export const heightAt = (pressure: number): number => (288.15 / 0.0065) * (1 - (pressure / 1013.25) ** (1 / 5.25588));
/** A pressure reduced to sea level, as for the setting of an altimeter (QNH). */
export const atSeaLevel = (pressure: number, z: number): number => (pressure * pressureAt(0)) / pressureAt(z);

type Field = 'temp' | 'dew' | 'u' | 'v' | 'up';
/** The value of a level at any height, interpolated; null in a gap and beyond the ends. */
export function at(levels: readonly Level[], field: Field, z: number): number | null {
  let below: Level | null = null;
  for (const l of levels) {
    const v = l[field];
    if (!isNum(v)) continue;
    if (l.z >= z) {
      if (!below) return l.z - z <= 250 ? v : null;
      if (l.z - below.z > 1500) return null;
      return below[field]! + ((v - below[field]!) * (z - below.z)) / (l.z - below.z || 1);
    }
    below = l;
  }
  return below && z - below.z <= 150 ? below[field] : null;
}
