/** Temperature on launch, freezing height and pressure through the day, each on a scale of its own. */
import type { Spot } from '@av/pilot';
import { air, airAt } from '@av/sky';
import { f } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { blankAt, escapeText, iconAt } from '@av/ui';
import { S } from '../core/state.ts';
import { dayOf, HOURS } from '../core/time.ts';
import { heightText, hourAt, U } from '../core/world.ts';
import { BAR_STRONG, chart, EDGE, GUTTER, named, nowOn, rule, type Hours } from '../paint/chart.ts';
import { airOf } from '../paint/place.ts';
import { INK, PAPER, text } from '../paint/text.ts';

const ROW = 31;
/** The air on the model's ground is that of a launch this close to its height, m. */
const NEAR = 150;

interface Line {
  readonly icon: IconName;
  readonly name: string;
  readonly color: string;
  /** A change smaller than this looks small. */
  readonly least: number;
  readonly at: (t: number) => number | null;
  readonly say: (value: number) => string;
}
const linesOf = (spot: Spot): readonly Line[] => [
  {
    icon: 'thermo',
    name: 'Temperature on launch',
    color: 'var(--wm-no-text)',
    least: 7,
    at(t) {
      const hour = hourAt(spot, t);
      if (!hour) return null;
      return airAt(hour, spot.alt)?.temp ?? (Math.abs(spot.alt - hour.ground) < NEAR ? hour.temp : null);
    },
    say: U().degrees
  },
  {
    icon: 'snow',
    name: 'Height where it freezes',
    color: '#2f7ec0',
    least: 500,
    at: t => (hourAt(spot, t) ? airOf(spot, t).freeze : null),
    say: z => heightText(z, spot)
  },
  {
    icon: 'iso',
    name: 'Pressure at sea level (QNH), hPa',
    color: BAR_STRONG,
    least: 4,
    at(t) {
      const { pressure = null, ground = 0 } = hourAt(spot, t) ?? {};
      return pressure === null ? null : air.atSeaLevel(pressure, ground);
    },
    say: pressure => String(Math.round(pressure))
  }
];
/** A line through the hours that are known, with a gap where one is not. */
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
  const lines = linesOf(spot);
  const row = ({ icon, name, color, least, at, say }: Line, n: number, hours: Hours): string => {
    const top = 3 + n * ROW;
    const middle = top + ROW / 2;
    const values = HOURS.map(hour => at(midnight + hour));
    const known = values.filter(value => value !== null);
    const head = iconAt(icon, 12, middle - 10, 20, INK) + named(top, ROW, name);
    if (!known.length) return head + blankAt(`through-${n}`, GUTTER, top + 3, w - EDGE - GUTTER, ROW - 6);
    const [lo, hi] = [Math.min(...known), Math.max(...known)];
    const y = (value: number) => middle - ((value - (lo + hi) / 2) / Math.max(hi - lo, least)) * (ROW - 14);
    const here = values[now.i] ?? null;
    const side = { align: now.side > 0 ? ('start' as const) : ('end' as const) };
    const number = { size: 14, weight: 760, color: INK, halo: PAPER, ...side };
    return (
      `${head}<path d="${pathOf(values, hours, y)}" fill="none" stroke="${color}" stroke-width="2.600" stroke-linejoin="round" stroke-linecap="round"/>` +
      (here === null ? '' : text(now.x + now.side * 9, middle + 5, say(here), number))
    );
  };
  const name = `Temperature, freezing height and pressure, ${escapeText(spot.name)}`;
  const rules = lines.slice(1).map((_, n) => rule(3 + (n + 1) * ROW, w));
  return chart(
    w,
    ROW * lines.length + 5,
    name,
    hours => lines.map((line, n) => row(line, n, hours)).join('') + rules.join('')
  );
}
