/** Quantities of rules, as in the texts of the guide. */
import { CLIMB_PER_MS, DEGREES, FT, MILE, PER_MS, whole, type Units } from './units.ts';

type Kind = readonly [factor: number, unit: string, offset?: number];
function kindsIn({ height, distance, wind, climb, temp }: Units): Readonly<Record<string, Kind>> {
  const { factor, offset } = DEGREES[temp];
  return {
    height: [height === 'ft' ? FT : 1, height],
    distance: [1 / (distance === 'mi' ? MILE : 1000), distance],
    wind: [PER_MS[wind], wind],
    climb: [CLIMB_PER_MS[climb], climb],
    /** A difference in temperature, and a temperature. */
    warmth: [factor, temp],
    temperature: [factor, temp, offset]
  };
}
/** The rules have metric quantities. In other units a round number has this step. */
const STEPS: Readonly<Record<string, (value: number) => number>> = {
  ft: value => (value < 1000 ? 50 : 100),
  mi: value => (value < 2 ? 0.1 : 1),
  mph: () => 1,
  'ft/min': () => 10,
  '°F': value => (value < 2 ? 0.1 : 1)
};
function rounded(value: number, unit: string): number {
  const step = STEPS[unit]?.(Math.abs(value));
  /* a small height, such as 10 m, is less than two steps */
  if (!step || Math.abs(value) < 2 * step) return Number(value.toPrecision(2));
  return Number((Math.round(value / step) * step).toFixed(1));
}
/** A quantity of a rule in SI units as a round number in the units of the pilot, and the unit. */
export function quantity(kind: string, given: number, units: Units): readonly [text: string, unit: string] {
  const [factor, unit, offset = 0] = kindsIn(units)[kind]!;
  const value = rounded(given * factor + offset, unit);
  return [value < 100 ? String(value).replace('-', '−') : whole(value), unit];
}
/** Writes the quantities of a text, such as `{height 300}` or `{wind 4}`. */
export const fillQuantities = (text: string, units: Units): string =>
  text.replace(/\{(\w+) (-?[\d.]+)\}/g, (_, kind: string, given: string) =>
    quantity(kind, Number(given), units).join(' ')
  );
