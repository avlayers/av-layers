/** Temperature and dew point at launch, freezing level and pressure, each on its own scale. */
import type { Spot } from '@av/pilot';
import { air, airAt } from '@av/sky';
import { path } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { hourAt } from '../../core/forecast.ts';
import { format, heightText } from '../../core/format.ts';
import { dayHours } from '../../core/time.ts';
import { hourLine } from '../../paint/chart.ts';
import { airOf } from '../../paint/place.ts';
import { blankRow, hourNumbers, type Day, type MakeRow } from './row.ts';
import { LINE, NOT_KNOWN, type Value } from './value.ts';

/** The air at the ground of the model counts for a launch within this height, m. */
const NEAR = 150;
interface Line {
  readonly id: 'temperature' | 'dew' | 'freezing' | 'pressure';
  readonly values: readonly (number | null)[];
}
interface Lines {
  readonly icon: IconName;
  readonly name: string;
  readonly unit?: string;
  readonly high: number;
  /** The scale covers at least this range. */
  readonly least: number;
  readonly lines: readonly [Line, ...Line[]];
  readonly textOf: (value: number) => string;
  readonly value: (here: readonly (number | null)[]) => Value;
}
function linesRow(day: Day, { icon, name, unit, high, least, lines, textOf, value }: Lines) {
  const { hours, now } = day;
  const known = lines.flatMap(({ values }) => values).filter(one => one !== null);
  if (!known.length) return blankRow(day, icon, name);
  const [lo, hi] = [Math.min(...known), Math.max(...known)];
  const shown = value(lines.map(({ values }) => values[now] ?? null));
  const base = high - 2;
  return {
    ...(unit && { unit }),
    high,
    icon,
    name,
    value: shown,
    base,
    draw(y: number) {
      const room = high - LINE - 6;
      const at = (one: number): number => y + 3 + room / 2 - ((one - (lo + hi) / 2) / Math.max(hi - lo, least)) * room;
      const art = lines.map(({ id, values }) => path('day-line', hourLine(values, hours, at), { of: id }));
      const texts = lines[0].values.map(one => (one === null ? null : textOf(one)));
      return art.join('') + hourNumbers(day, y + base, texts, { value: shown });
    }
  };
}
const hoursOf = ({ spot, midnight }: Day, read: (t: number, spot: Spot) => number | null): readonly (number | null)[] =>
  dayHours().map(hour => read(midnight + hour, spot));
/** The air at launch, or at the ground of the model if that is about as high. */
function launchAir(t: number, spot: Spot): { readonly temp: number | null; readonly dew: number | null } | null {
  const hour = hourAt(spot, t);
  if (!hour) return null;
  return airAt(hour, spot.alt) ?? (Math.abs(spot.alt - hour.ground) < NEAR ? hour : null);
}
export const temperatureRow: MakeRow = day => {
  const { degrees } = format();
  return linesRow(day, {
    icon: 'thermo',
    name: 'Temperature and dew point at launch',
    high: 52,
    least: 7,
    textOf: degrees,
    value([temp = null, dew = null]) {
      if (temp === null) return NOT_KNOWN;
      const text = degrees(temp);
      return dew === null ? { text } : { text, small: degrees(dew), said: `${text}, dew point ${degrees(dew)}` };
    },
    lines: [
      { id: 'temperature', values: hoursOf(day, (t, spot) => launchAir(t, spot)?.temp ?? null) },
      { id: 'dew', values: hoursOf(day, (t, spot) => launchAir(t, spot)?.dew ?? null) }
    ]
  });
};
/** Only for a day on which the lift, or the launch, is above it. */
export const freezingRow: MakeRow = day => {
  const { spot, assessments } = day;
  const textOf = (z: number): string => heightText(z, spot);
  const values = hoursOf(day, (t, at) => (hourAt(at, t) ? airOf(at, t).freezingLevel : null));
  const isReached = (level: number | null, i: number): boolean =>
    level !== null && level <= Math.max(spot.alt, assessments[i]!.facts?.top ?? 0);
  if (!values.some(isReached)) return null;
  return linesRow(day, {
    icon: 'snow',
    name: 'Freezing level',
    unit: format().units.height,
    high: 36,
    least: 500,
    textOf,
    value: ([here = null]) => (here === null ? NOT_KNOWN : { text: textOf(here) }),
    lines: [{ id: 'freezing', values }]
  });
};
export const pressureRow: MakeRow = day => {
  const textOf = (pressure: number): string => String(Math.round(pressure));
  const values = hoursOf(day, (t, spot) => {
    const { pressure = null, ground = 0 } = hourAt(spot, t) ?? {};
    return pressure === null ? null : air.atSeaLevel(pressure, ground);
  });
  return linesRow(day, {
    icon: 'iso',
    name: 'QNH',
    unit: 'hPa',
    high: 36,
    least: 4,
    textOf,
    value: ([here = null]) => (here === null ? NOT_KNOWN : { text: textOf(here) }),
    lines: [{ id: 'pressure', values }]
  });
};
