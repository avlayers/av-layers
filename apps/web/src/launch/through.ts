/** Temperature on launch, freezing level and pressure through the day, each with its own scale. */
import type { Spot } from '@av/pilot';
import { air, airAt } from '@av/sky';
import { f } from '@av/sky/math';
import { path, words } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { blankAt } from '@av/ui';
import { hourAt } from '../core/forecast.ts';
import { format, heightText } from '../core/format.ts';
import { S } from '../core/state.ts';
import { dayOf, HOURS } from '../core/time.ts';
import { chart, nowOn, rowIcon, type Hours } from '../paint/chart.ts';
import { airOf } from '../paint/place.ts';
import { EDGE, GUTTER } from '../paint/sheet.ts';

const ROW = 31;
/** The air at the ground of the model counts for a launch within this height, m. */
const NEAR = 150;

interface Line {
  readonly id: 'temperature' | 'freezing' | 'pressure';
  readonly icon: IconName;
  readonly name: string;
  /** The scale covers at least this range. */
  readonly least: number;
  readonly at: (t: number) => number | null;
  readonly say: (value: number) => string;
}
const linesOf = (spot: Spot): readonly Line[] => [
  {
    id: 'temperature',
    icon: 'thermo',
    name: 'Temperature on launch',
    least: 7,
    at(t) {
      const hour = hourAt(spot, t);
      if (!hour) return null;
      return airAt(hour, spot.alt)?.temp ?? (Math.abs(spot.alt - hour.ground) < NEAR ? hour.temp : null);
    },
    say: format().degrees
  },
  {
    id: 'freezing',
    icon: 'snow',
    name: 'Freezing level',
    least: 500,
    at: t => (hourAt(spot, t) ? airOf(spot, t).freeze : null),
    say: z => heightText(z, spot)
  },
  {
    id: 'pressure',
    icon: 'iso',
    name: 'Pressure at sea level (QNH), hPa',
    least: 4,
    at(t) {
      const { pressure = null, ground = 0 } = hourAt(spot, t) ?? {};
      return pressure === null ? null : air.atSeaLevel(pressure, ground);
    },
    say: pressure => String(Math.round(pressure))
  }
];
/** A line with gaps where hours are missing. */
function pathOf(values: readonly (number | null)[], { at }: Hours, y: (value: number) => number): string {
  return values
    .map((value, i) => {
      if (value === null) return '';
      const isAfterGap = (values[i - 1] ?? null) === null;
      return `${isAfterGap ? 'M' : 'L'}${f(at(HOURS[i]!))} ${f(y(value))}`;
    })
    .join('');
}
export function throughTheDay(spot: Spot, w: number): string {
  const midnight = dayOf(S.t) * 24;
  const now = nowOn(w);
  const lines = linesOf(spot).map(line => ({ line, values: HOURS.map(hour => line.at(midnight + hour)) }));
  const row = ({ line, values }: (typeof lines)[number], n: number, hours: Hours): string => {
    const { id, icon, name, least, say } = line;
    const top = 3 + n * ROW;
    const middle = top + ROW / 2;
    const known = values.filter(value => value !== null);
    const start = rowIcon(icon, top, ROW, name) + (n ? path('row-line', `M${GUTTER} ${top}H${w - EDGE}`) : '');
    if (!known.length)
      return start + blankAt(`through-${n}`, { x: GUTTER, y: top + 3, width: w - EDGE - GUTTER, height: ROW - 6 });
    const [lo, hi] = [Math.min(...known), Math.max(...known)];
    const y = (value: number) => middle - ((value - (lo + hi) / 2) / Math.max(hi - lo, least)) * (ROW - 14);
    const here = values[now.i] ?? null;
    const look = { size: 'md', anchor: now.side > 0 ? undefined : 'end' } as const;
    const number = here === null ? '' : words('value', now.x + now.side * 9, middle + 5, say(here), look);
    return start + path('day-line', pathOf(values, hours, y), { of: id }) + number;
  };
  const values = lines.map(({ line: { name, say }, values: all }) => {
    const here = all[now.i] ?? null;
    return `${name} ${here === null ? 'unknown' : say(here)}`;
  });
  return chart(w, ROW * lines.length + 5, hours => lines.map((line, n) => row(line, n, hours)).join(''), {
    label: `${spot.name} at ${format().clock(S.t)}: ${values.join(', ')}`
  });
}
