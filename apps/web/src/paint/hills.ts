/**
 * One shape for "can I fly, and how high": a hill where you can, flat ground where you cannot.
 * The bar of time, the week, the lists, the model rows and the shared pictures all draw these hills, so they read the same.
 */
import { warns, type Verdict } from '@av/pilot';
import { clamp, f } from '@av/sky/math';
import { light } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';
import { iconAt } from '@av/ui';
import type { Bar, Bars } from '../core/bar.ts';
import { FIRST_HOUR, HOURS } from '../core/time.ts';
import { runsOf, type Run } from './runs.ts';

const COUNT = HOURS.length;
/** Fill and edge of a hill. */
const COLORS = { ok: [light.ok, '#06492a'], care: [light.care, light['care-text']] } as const;
const colorsOf = (verdict: Verdict): readonly [fill: string, edge: string] =>
  verdict === 'care' ? COLORS.care : COLORS.ok;
export const isHill = ({ height }: Bar): boolean => height > 0.001;

/** Pixels for the height of a bar. */
export type Tall = (height: number) => number;
type Point = readonly [x: number, y: number];
/** Where a row of hours lies: its left edge, the width of an hour, the ground line, and how tall a bar gets. */
export interface Row {
  readonly x0: number;
  readonly w: number;
  readonly floor: number;
  readonly tall: Tall;
}

/** A smooth line through points, from the one numbered `from` to the one numbered `to`. */
function curve(points: readonly Point[], from: number, to: number): string {
  let d = '';
  for (let i = from; i < to; i++) {
    const [a, b] = [points[i]!, points[i + 1]!];
    const before = points[i - 1] ?? a;
    const after = points[i + 2] ?? b;
    d += `C${f(a[0] + (b[0] - before[0]) / 6)} ${f(a[1] + (b[1] - before[1]) / 6)} ${f(b[0] - (after[0] - a[0]) / 6)} ${f(b[1] - (after[1] - a[1]) / 6)} ${f(b[0])} ${f(b[1])}`;
  }
  return d;
}
/** The line of one hill: a point in the middle of every hour and one on every border between two. It is cut off at the ends of the day. */
function lineOf(bars: Bars, { from, to }: Run<Bar>, { x0, w, floor, tall }: Row): readonly Point[] {
  const at = (i: number) => tall(bars[i]!.height);
  const slope = (i: number, isEdge: boolean) => at(i) * (isEdge ? 0.82 : 0.6);
  const points: Point[] = [[x0 + from * w, floor - slope(from, from === 0)]];
  for (let i = from; i <= to; i++) {
    const border = i < to ? (at(i) + at(i + 1)) / 2 : slope(i, i === bars.length - 1);
    points.push([x0 + (i + 0.5) * w, floor - at(i)], [x0 + (i + 1) * w, floor - border]);
  }
  return points;
}
export function hills(bars: Bars, row: Row, line = 1.8): string {
  const { floor } = row;
  const part = (points: readonly Point[], { from, to, first }: Run<Bar>): string => {
    const { verdict, soft } = first;
    const [a, b] = [points[from * 2]!, points[(to + 1) * 2]!];
    const top = curve(points, from * 2, (to + 1) * 2);
    const [fill, edge] = colorsOf(verdict);
    const stroke = soft && verdict !== 'care' ? fill : edge;
    return (
      `<path d="M${f(a[0])} ${f(floor)}L${f(a[0])} ${f(a[1])}${top}L${f(b[0])} ${f(floor)}Z" fill="${fill}"${soft ? ' fill-opacity=".26"' : ''}/>` +
      `<path d="M${f(a[0])} ${f(a[1])}${top}" fill="none" stroke="${stroke}" stroke-width="${f(soft ? line : line * 0.8)}" stroke-opacity="${soft ? 1 : 0.55}" stroke-linecap="round"/>`
    );
  };
  return runsOf(bars, isHill)
    .filter(({ first }) => isHill(first))
    .map(hill => {
      const points = lineOf(bars, hill, row);
      const parts = runsOf(bars.slice(hill.from, hill.to + 1), bar => `${bar.verdict}${bar.soft}`);
      return parts.map(one => part(points, one)).join('');
    })
    .join('');
}
/** Height of the hill line at any moment (hours from the left edge), for the wing that flies over it. */
export function hillAt(bars: Bars, hours: number, tall: Tall): number {
  const at = clamp(hours - 0.5, 0, COUNT - 1);
  const i = Math.min(COUNT - 2, Math.floor(at));
  const share = at - i;
  const height = (n: number) => (isHill(bars[n]!) ? tall(bars[n]!.height) : 0);
  return height(i) + (height(i + 1) - height(i)) * share * share * (3 - 2 * share);
}

/** A line of dots: hours nobody knows. */
export const dots = (a: number, b: number, y: number, thick: number): string =>
  `<path d="M${f(a)} ${f(y)}H${f(b)}" stroke="var(--wm-ink-soft)" stroke-width="${f(thick)}" stroke-dasharray="2 5" stroke-linecap="round" stroke-opacity=".7"/>`;
/** The ground line of hours without a hill: red where it is a no, dots where nobody knows. */
export function flats(bars: Bars, { x0, w, floor }: Row, thick: number, inset = 1): string {
  const kindOf = (bar: Bar): 'hill' | 'soon' | 'blind' | 'no' => {
    if (isHill(bar)) return 'hill';
    if (bar.soon) return 'soon';
    return bar.verdict === 'unknown' ? 'blind' : 'no';
  };
  return runsOf(bars, kindOf)
    .map(({ from, to, first }) => {
      const kind = kindOf(first);
      if (kind === 'hill' || kind === 'soon') return '';
      const [a, b] = [x0 + from * w + inset, x0 + (to + 1) * w - inset];
      if (kind === 'blind') return dots(a, b, floor, thick * 0.75);
      return `<path d="M${f(a)} ${f(floor)}H${f(b)}" stroke="${light.no}" stroke-width="${f(thick)}"/>`;
    })
    .join('');
}

/** Signs the sky over the hills shows itself, from this much of it on. */
const SHOWN: Readonly<Partial<Record<IconName, Bar['sky']>>> = { cloud: 1, rain: 2, storm: 3 };
const signOf = ({ verdict, sign }: Bar): IconName | null => (warns(verdict) && sign !== 'moon' ? sign : null);
interface SignStyle {
  /** Words lie over the first and the last pixels of the sky: signs there sink into the hill, or stay away. */
  readonly label?: number;
  readonly tail?: number;
  readonly size?: number;
}
/** One sign for each stretch with the same reason. */
export function signs(bars: Bars, row: Row, { label = 0, tail = 0, size = 14 }: SignStyle = {}): string {
  const { x0, w, floor, tall } = row;
  const end = x0 + bars.length * w - tail;
  const signFor = ({ from, to, first }: Run<Bar>): string => {
    const icon = signOf(first);
    const own = bars.slice(from, to + 1);
    const enough = (icon && SHOWN[icon]) ?? Infinity;
    if (!icon || own.every(({ sky }) => sky >= enough)) return '';
    const x = x0 + ((from + to) / 2 + 0.5) * w;
    const isUnderWords = x - size / 2 < label || (tail > 0 && x + size / 2 > end);
    const isNo = first.verdict === 'no';
    const top = Math.max(...own.map(bar => (isHill(bar) ? tall(bar.height) : 0)));
    const at = (y: number, color: string): string =>
      `<g data-sign="${f(x)}">${iconAt(icon, x - size / 2, Math.max(1, y - size / 2), size, color, 2.5)}</g>`;
    if (isUnderWords && (isNo || top < size + 6)) return '';
    if (isNo) return at(floor - 16 - size / 2, 'var(--wm-no-text)');
    if (!isUnderWords && top + size + 3 < floor) return at(floor - top - size / 2 - 2, 'var(--wm-care-text)');
    return at(floor - top + size / 2 + 3, light.ink);
  };
  return runsOf(bars, bar => `${bar.verdict}${signOf(bar) ?? ''}`)
    .map(signFor)
    .join('');
}

const INK = 'var(--wm-ink)';
const SOFT = 'var(--wm-ink-soft)';
/** Colour of words that lie on a bar. */
export function inkOn(bar: Bar): string {
  if (!isHill(bar)) return SOFT;
  if (bar.soft) return INK;
  return bar.verdict === 'ok' ? '#fff' : light.ink;
}
/** The number of each hour, on the hill or under the sky. `marked` is the hour on the screen. */
export function hourNumbers(bars: Bars, w: number, y: number, size: number, marked?: number): string {
  return bars
    .map((bar, i) => {
      const x = (i + 0.5) * w;
      const isMarked = marked === FIRST_HOUR + i;
      const plain = isHill(bar) ? 720 : 620;
      return (
        (isMarked
          ? `<rect x="${f(x - size)}" y="${f(y - size - 1)}" width="${size * 2}" height="${size + 5}" rx="5" fill="${light.time}" stroke="#fff" stroke-width="1.500"/>`
          : '') +
        `<text x="${f(x)}" y="${f(y)}" font-size="${size}" font-weight="${isMarked ? 800 : plain}" fill="${isMarked ? light.ink : inkOn(bar)}" text-anchor="middle" letter-spacing="-.4">${FIRST_HOUR + i}</text>`
      );
    })
    .join('');
}
