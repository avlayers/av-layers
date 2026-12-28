import { baseUnitSystem, formatAltitude, type DisplayUnits } from '@av/client';
import { METRES_PER_FOOT, METRES_PER_MILE } from '@av/contracts/units';

/** A distance as the planner shows it: one decimal under 100, whole above. */
export function distanceText(m: number, units: DisplayUnits): string {
  const imperial = baseUnitSystem(units) === 'imperial';
  const value = imperial ? m / METRES_PER_MILE : m / 1000;
  return `${value < 100 ? value.toFixed(1) : Math.round(value)} ${imperial ? 'mi' : 'km'}`;
}

/** Sub-unit-aware terrain clearance (`<1 m` / `<1 ft` when positive below one display unit). */
export function formatClearance(m: number, units: DisplayUnits): string {
  const one = baseUnitSystem(units) === 'metric' ? 1 : METRES_PER_FOOT;
  return m > 0 && m < one ? '<' + formatAltitude(one, units) : formatAltitude(m, units);
}
