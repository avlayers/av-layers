/**
 * The hours of a day as hills: as high as the lift goes, in the colours of its climb rate, and flat where nobody can fly. The line below them
 * is the verdict of the launch, or of the open glide or route. The time bars, lists, model rows and shared pictures draw them.
 */
import { isWarning } from '@av/pilot';
import { shapes } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { group, path, rect, words } from '@av/sky/svg';
import { iconSizes, drawnScale, liftStep, type DrawnSize } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';
import { iconAt } from '@av/ui';
import type { Bar, Bars } from '../core/bar.ts';
import { firstHour } from '../core/time.ts';
import { runsOf, type Run } from './runs.ts';

export const isHill = ({ height }: Bar): boolean => height > 0.001;

/** From the height of a bar, 0 to 1, to px. */
export type Tall = (height: number) => number;
/** Where the hours are: left edge, width of an hour, ground line, and the height of the hills. */
export interface Row {
  readonly x0: number;
  readonly w: number;
  readonly floor: number;
  readonly tall: Tall;
}

/** Outline of a hill: one point in the middle of each hour and one between two. It is cut off at the ends of the day. */
function lineOf(bars: Bars, { from, to }: Run<Bar>, { x0, w, floor, tall }: Row): readonly shapes.Pt[] {
  const at = (i: number) => tall(bars[i]!.height);
  const slope = (i: number, isEdge: boolean) => at(i) * (isEdge ? 0.82 : 0.6);
  const points: shapes.Pt[] = [[x0 + from * w, floor - slope(from, from === 0)]];
  for (let i = from; i <= to; i++) {
    const border = i < to ? (at(i) + at(i + 1)) / 2 : slope(i, i === bars.length - 1);
    points.push([x0 + (i + 0.5) * w, floor - at(i)], [x0 + (i + 1) * w, floor - border]);
  }
  return points;
}
/** The colour of an hour with lift: the step of its climb rate. */
const bandOf = ({ climb }: Bar): string => (climb === null ? 'none' : liftStep(climb));
/** The next hour covers this much of an hour, px, so that no gap shows between two colours. */
const OVER = 0.4;
export function hills(bars: Bars, row: Row): string {
  const { floor } = row;
  const top = (points: readonly shapes.Pt[], from: number, to: number): string => {
    const [x, y] = points[from * 2]!;
    return `${f(x)} ${f(y)}${shapes.smooth(points, from * 2, (to + 1) * 2)}`;
  };
  const part = (points: readonly shapes.Pt[], { from, to, first }: Run<Bar>): string => {
    const [left, right] = [points[from * 2]![0], points[(to + 1) * 2]![0] + OVER];
    const outline = `M${f(left)} ${f(floor)}L${top(points, from, to)}H${f(right)}V${f(floor)}Z`;
    return path('hill', outline, { lift: bandOf(first), rough: first.isRough });
  };
  return runsOf(bars, isHill)
    .filter(({ first }) => isHill(first))
    .map(hill => {
      const points = lineOf(bars, hill, row);
      const parts = runsOf(bars.slice(hill.from, hill.to + 1), bar => `${bandOf(bar)}${bar.isRough}`);
      return (
        parts.map(one => part(points, one)).join('') + path('hill-edge', `M${top(points, 0, hill.to - hill.from)}`)
      );
    })
    .join('');
}
/** Height of the hills at any moment, `hours` from the left edge, for the wing above them. */
export function hillAt(bars: Bars, hours: number, tall: Tall): number {
  const last = bars.length - 1;
  const at = clamp(hours - 0.5, 0, last);
  const i = Math.min(last - 1, Math.floor(at));
  const share = at - i;
  const height = (n: number) => (isHill(bars[n]!) ? tall(bars[n]!.height) : 0);
  return height(i) + (height(i + 1) - height(i)) * share * share * (3 - 2 * share);
}

/** Hours without data. */
export const dots = (a: number, b: number, y: number): string => path('unknown-hours', `M${f(a)} ${f(y)}H${f(b)}`);
/** The verdict of every hour, as a line `below` the ground of the hills, px. */
export function verdicts(bars: Bars, { x0, w, floor }: Row, below: number, inset = 0.75): string {
  return runsOf(bars, ({ verdict, soft, soon }) => soon ?? `${verdict}${soft}`)
    .map(({ from, to, first: { verdict, soft, soon } }) => {
      const [a, b] = [x0 + from * w + inset, x0 + (to + 1) * w - inset];
      const y = floor + below;
      if (soon) return '';
      return verdict === 'unknown'
        ? dots(a, b, y)
        : path('verdict-line', `M${f(a)} ${f(y)}H${f(b)}`, { verdict, soft });
    })
    .join('');
}

/** Reasons that the sky above the hills shows already, from this level on. */
const SHOWN: Readonly<Partial<Record<IconName, Bar['sky']>>> = { cloud: 1, rain: 2, storm: 3 };
const signOf = ({ verdict, sign }: Bar): IconName | null => (isWarning(verdict) && sign !== 'moon' ? sign : null);
interface SignStyle {
  /** Px at the start and the end of the sky that text covers. Signs there are inside the hill, or left out. */
  readonly label?: number;
  readonly tail?: number;
  /** Px at the top that a name covers, and above the ground line that the numbers of the hours cover. */
  readonly head?: number;
  readonly foot?: number;
  /** Only a reason that rules out half of the day or more. */
  readonly isBrief?: boolean;
}
/** `foot` of a row with numbers. */
export const NUMBERS = 10;
/** One icon for each run of hours with the same reason: above the hill, or inside a high one. */
export function signs(
  bars: Bars,
  row: Row,
  { label = 0, tail = 0, head = 1, foot = 0, isBrief }: SignStyle = {}
): string {
  const { x0, w, floor, tall } = row;
  const size = iconSizes.xs;
  const end = x0 + bars.length * w - tail;
  const signFor = ({ from, to, first }: Run<Bar>): string => {
    const icon = signOf(first);
    const own = bars.slice(from, to + 1);
    const enough = (icon && SHOWN[icon]) ?? Infinity;
    if (!icon || own.some(({ sky }) => sky >= enough)) return '';
    const x = x0 + ((from + to) / 2 + 0.5) * w;
    const isUnderText = x - size / 2 < label || (tail > 0 && x + size / 2 > end);
    const top = Math.max(...own.map(bar => (isHill(bar) ? tall(bar.height) : 0)));
    const at = (y: number, on: 'sky' | 'hill'): string =>
      group('sign', iconAt(icon, x, Math.max(head + size / 2, y), 'xs', { verdict: first.verdict, on }), { x });
    const fitsInside = top >= size + foot + 6;
    if (isUnderText && !fitsInside) return '';
    if (top === 0) return at(floor - 16 - size / 2, 'sky');
    if (!isUnderText && (top + size + 3 < floor || !fitsInside)) return at(floor - top - size / 2 - 2, 'sky');
    return at(floor - top + size / 2 + 3, 'hill');
  };
  const isLong = ({ from, to, first }: Run<Bar>): boolean =>
    first.verdict === 'no' && (to - from + 1) * 2 >= bars.length;
  return runsOf(bars, bar => `${bar.verdict}${signOf(bar) ?? ''}`)
    .filter(run => !isBrief || isLong(run))
    .map(signFor)
    .join('');
}

/** What the number of an hour is on: a solid hill, a pale one, or the ground. */
function groundOf(bar: Bar) {
  if (!isHill(bar)) return { on: 'ground' };
  return bar.isRough || bar.climb === null ? { on: 'pale' } : { lift: bandOf(bar), on: 'hill' };
}
interface HourNumber {
  readonly hour: number;
  readonly x: number;
  /** The hour that it is on. Without one it is on paper. */
  readonly bar?: Bar | undefined;
}
interface NumbersStyle {
  /** Their baseline, px. */
  readonly y: number;
  readonly size: DrawnSize;
  /** The current hour, which is on a chip. */
  readonly now?: number | undefined;
}
export function hourNumbers(numbers: readonly HourNumber[], { y, size, now }: NumbersStyle): string {
  const high = drawnScale[size];
  return numbers
    .map(({ hour, x, bar }) => {
      const isNow = hour === now;
      const chip = { x: x - high, y: y - high - 1, width: high * 2, height: high + 5, round: 5 };
      const look = isNow ? { now: true } : bar && groundOf(bar);
      const number = words('hour-number', x, y, String(hour), { size, anchor: 'middle', ...look });
      return (isNow ? rect('time-chip', chip) : '') + number;
    })
    .join('');
}
/** The numbers of all hours of a day, each `w` px wide. */
export const barNumbers = (bars: Bars, w: number, style: NumbersStyle): string =>
  hourNumbers(
    bars.map((bar, i) => ({ hour: firstHour() + i, x: (i + 0.5) * w, bar })),
    style
  );
