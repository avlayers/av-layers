import { baseUnits } from '@av/contracts/units';
import type { UnitSystem } from '@av/client';

/** A distance as the planner shows it: one decimal under 100, whole above. */
export function distanceText(m: number, units: UnitSystem): string {
  const value = baseUnits(units) === 'imperial' ? m / 1609.344 : m / 1000;
  return `${value < 100 ? value.toFixed(1) : Math.round(value)} ${baseUnits(units) === 'imperial' ? 'mi' : 'km'}`;
}
