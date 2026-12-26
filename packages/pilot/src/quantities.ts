/** Quantities in the texts of the guide. */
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
/** Writes the quantities of a text in SI units, such as `{height 300}` or `{wind 4}`, with two digits in the units of the pilot. */
export function fillQuantities(text: string, units: Units): string {
  const kinds = kindsIn(units);
  return text.replace(/\{(\w+) (-?[\d.]+)\}/g, (_, kind: string, given: string) => {
    const [factor, unit, offset = 0] = kinds[kind]!;
    const value = Number((Number(given) * factor + offset).toPrecision(2));
    return `${value < 100 ? String(value).replace('-', '−') : whole(value)} ${unit}`;
  });
}
