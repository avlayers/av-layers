import { baseUnitSystem, type DisplayUnits } from '@av/client';

/** A distance as the planner shows it: one decimal under 100, whole above. */
export function distanceText(m: number, units: DisplayUnits): string {
  const imperial = baseUnitSystem(units) === 'imperial';
  const value = imperial ? m / 1609.344 : m / 1000;
  return `${value < 100 ? value.toFixed(1) : Math.round(value)} ${imperial ? 'mi' : 'km'}`;
}
