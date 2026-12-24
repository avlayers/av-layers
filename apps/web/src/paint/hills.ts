/**
 * One shape for "can I fly, and how high": a hill where you can, flat ground where you cannot.
 * The bar of time, the week, the lists, the model rows and the shared pictures all draw these hills, so they read the same.
 */
import { clamp, f } from '@av/sky/math';
import { light } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';
import type { Verdict } from '@av/pilot';
import { blankAt, hatch, iconAt } from '@av/ui';
import { FIRST_HOUR, HOURS } from '../core/time.ts';

/** One hour of anything a pilot can plan: a launch, a glide, a route, an airspace, all launches in view. */
export interface Bar {
  readonly verdict: Verdict;
  readonly soft: boolean;
  /** 0 no, 0.3 only a glide down, 1 lift 1,900 m over launch. */
  readonly height: number;
  /** What hangs over the hour: 0 clear, 1 cloud, 2 rain, 3 storm. */
  readonly sky: 0 | 1 | 2 | 3;
  /** Sign and name of what stops the hour. */
  readonly sign: IconName | null;
  readonly name: string;
  /** On its way: an empty place, where an hour nobody knows gets dots. */
  readonly soon?: true;
}
export type Bars = readonly Bar[];

export const NO_BAR: Bar = { verdict: 'unknown', soft: false, height: 0, sky: 0, sign: null, name: 'No data' };
export const NO_BARS: Bars = HOURS.map(() => NO_BAR);
export const SOON_BAR: Bar = { ...NO_BAR, name: 'Loading', soon: true };
export const SOON_BARS: Bars = HOURS.map(() => SOON_BAR);

const COLORS = {
  ok: [light.ok, '#06492a'],
  care: [light.care, light['care-text']],
  no: [light.no, '#7e1510']
} as const;
const colorsOf = (verdict: Verdict): readonly [string, string] => COLORS[verdict === 'care' ? 'care' : 'ok'];
const RISES = 0.001;
const COUNT = HOURS.length;
const DEEP = light.ink;
const TIME = light.time;

type Height = (share: number) => number;
type Point = readonly [number, number];
/** Runs of neighbours with the same key. */
function* runs<T>(
  items: readonly T[],
  key: (item: T, index: number) => unknown
): Generator<readonly [from: number, to: number]> {
  for (let i = 0; i < items.length;) {
    let j = i;
    while (j + 1 < items.length && key(items[j + 1]!, j + 1) === key(items[i]!, i)) j++;
    yield [i, j];
    i = j + 1;
  }
}

const curve = (p: readonly Point[], from: number, to: number): string => {
  let d = '';
  for (let i = from; i < to; i++) {
    const before = p[i - 1] ?? p[i]!;
    const a = p[i]!;
    const b = p[i + 1]!;
    const after = p[i + 2] ?? b;
    d += `C${f(a[0] + (b[0] - before[0]) / 6)} ${f(a[1] + (b[1] - before[1]) / 6)} ${f(b[0] - (after[0] - a[0]) / 6)} ${f(b[1] - (after[1] - a[1]) / 6)} ${f(b[0])} ${f(b[1])}`;
  }
  return d;
};

interface HillStyle {
  readonly line?: number;
}
/** `x0` left edge, `w` width of an hour, `floor` the ground line, `tall` turns a height into pixels. */
export function hills(
  bars: Bars,
  x0: number,
  w: number,
  floor: number,
  tall: Height,
  { line = 1.8 }: HillStyle = {}
): string {
  const n = bars.length;
  const at = (i: number) => tall(bars[i]!.height);
  let out = '';
  for (const [i, j] of runs(bars, bar => bar.height > RISES)) {
    if (bars[i]!.height <= RISES) continue;
    const p: Point[] = [[x0 + i * w, floor - at(i) * (i ? 0.6 : 0.82)]];
    for (let k = i; k <= j; k++) {
      const edge = k < j ? (at(k) + at(k + 1)) / 2 : at(k) * (j < n - 1 ? 0.6 : 0.82);
      p.push([x0 + (k + 0.5) * w, floor - at(k)], [x0 + (k + 1) * w, floor - edge]);
    }
    for (const [a, b] of runs(bars.slice(i, j + 1), bar => bar.verdict + String(bar.soft))) {
      const { verdict, soft } = bars[i + a]!;
      const from = p[a * 2]!;
      const to = p[(b + 1) * 2]!;
      const top = curve(p, a * 2, (b + 1) * 2);
      const [fill, edge] = colorsOf(verdict);
      out += `<path d="M${f(from[0])} ${f(floor)}L${f(from[0])} ${f(from[1])}${top}L${f(to[0])} ${f(floor)}Z" fill="${fill}"${soft ? ' fill-opacity=".26"' : ''}/>`;
      if (line)
        out += `<path d="M${f(from[0])} ${f(from[1])}${top}" fill="none" stroke="${soft && verdict !== 'care' ? fill : edge}" stroke-width="${f(soft ? line : line * 0.8)}" stroke-opacity="${soft ? 1 : 0.55}" stroke-linecap="round"/>`;
    }
  }
  return out;
}
/** Height of the hill line at any moment (hours from the left edge), for the wing that flies over it. */
export function hillAt(bars: Bars, u: number, tall: Height): number {
  const k = clamp(u - 0.5, 0, COUNT - 1);
  const i = Math.min(COUNT - 2, Math.floor(k));
  const v = k - i;
  const of = (n: number) => (bars[n]!.height > RISES ? tall(bars[n]!.height) : 0);
  return of(i) + (of(i + 1) - of(i)) * v * v * (3 - 2 * v);
}

/** The ground line of hours without a hill: red where it is a no, dots where nobody knows. */
export function flats(bars: Bars, x0: number, w: number, y: number, thick: number, inset = 1): string {
  let out = '';
  for (const [i, j] of runs(bars, bar =>
    bar.height > RISES ? 'hill' : bar.soon ? 'soon' : bar.verdict === 'unknown'
  )) {
    if (bars[i]!.height > RISES || bars[i]!.soon) continue;
    const blind = bars[i]!.verdict === 'unknown';
    out += `<path d="M${f(x0 + i * w + inset)} ${f(y)}H${f(x0 + (j + 1) * w - inset)}" stroke="${blind ? 'var(--wm-ink-soft)' : COLORS.no[0]}" stroke-width="${f(blind ? thick * 0.75 : thick)}"${blind ? ' stroke-dasharray="2 5" stroke-linecap="round" stroke-opacity=".7"' : ''}/>`;
  }
  return out;
}

/** A cartoon cloud bank over a stretch of hours. */
function bank(a: number, b: number, y: number, h: number, color: string): string {
  const n = Math.max(2, Math.round((b - a) / Math.max(7, h * 1.5)));
  const w = (b - a) / n;
  let d = `M${f(a)} ${f(y)}H${f(b)}V${f(y + h * 0.45)}`;
  for (let i = 0; i < n; i++) {
    const deep = i % 2 ? 0.5 : 0.42;
    d += `q${f(-w * 0.08)} ${f(h * (i % 2 ? 0.62 : 0.5))} ${f(-w / 2)} ${f(h * deep)}q${f(-w * 0.46)} ${f(h * 0.02)} ${f(-w / 2)} ${f(-h * deep)}`;
  }
  return `<path d="${d}Z" fill="${color}"/>`;
}
const bolt = (x: number, y: number, size: number): string =>
  `<path transform="translate(${f(x)} ${f(y)}) scale(${size})" d="M2.5 -8l-7.5 9.500h4.500l-2 7.500 8.500-10.500h-4.800l3.300-6.500z" fill="#ffd54a" stroke="${DEEP}" stroke-width="${f(1.2 / Math.max(size, 0.6))}" stroke-linejoin="round" paint-order="stroke"/>`;
function streaks(a: number, b: number, top: number, bottom: number, gap: number, color: string, thick: number): string {
  const lean = Math.min(0.22, 11 / Math.max(1, bottom - top));
  let d = '';
  let i = 0;
  for (let x = a + gap * 0.4; x < b; x += gap, i++)
    for (let y = top + ((i * 7) % 5); y < bottom - 3; y += 11)
      d += `M${f(x - (y - top) * lean)} ${f(y)}l-1.300 ${f(Math.min(5.5, bottom - y))}`;
  return `<path d="${d}" stroke="${color}" stroke-width="${thick}" stroke-linecap="round"/>`;
}
/** Weather over the hours: drawn only where there is some. */
export function weather(bars: Bars, x0: number, w: number, top: number, bottom: number, small: boolean): string {
  let out = '';
  for (const [i, j] of runs(bars, bar => bar.sky)) {
    const { sky } = bars[i]!;
    const a = x0 + i * w;
    const b = x0 + (j + 1) * w;
    const h = small ? 6 : 9;
    if (!sky) continue;
    if (sky >= 2)
      out += streaks(
        a,
        b,
        top + h - 1,
        bottom - 3,
        small ? 6 : 9,
        sky === 3 ? '#4f6e8e' : '#4c8fc4',
        small ? 1.1 : 1.5
      );
    out += bank(a, b, top, h, sky === 3 ? '#33404f' : sky === 2 ? '#74869a' : '#a3b1c0');
    if (sky === 3)
      for (let x = a + Math.min(12, (b - a) / 2), q = 0; x < b - 1 && q < (small ? 1 : 3); x += small ? 60 : 34, q++)
        out += bolt(x, top + (small ? 11 : 15), small ? 0.62 : 0.95);
  }
  return out;
}

/** Signs the sky over the hills already shows. */
const SHOWN: ReadonlySet<IconName> = new Set(['cloud', 'rain', 'storm']);
const signOf = (bar: Bar): IconName | null =>
  bar.verdict === 'care' || bar.verdict === 'no' ? (bar.sign === 'moon' ? null : bar.sign) : null;
/** One sign for each stretch with the same reason. */
export function signs(bars: Bars, x0: number, w: number, floor: number, tall: Height, label = 0, size = 14): string {
  let out = '';
  for (const [i, j] of runs(bars, bar => `${bar.verdict}${signOf(bar) ?? ''}`)) {
    const icon = signOf(bars[i]!);
    const no = bars[i]!.verdict === 'no';
    if (!icon || (SHOWN.has(icon) && bars[Math.round((i + j) / 2)]!.sky > 0)) continue;
    const x = x0 + ((i + j) / 2 + 0.5) * w;
    const top = Math.max(...bars.slice(i, j + 1).map(bar => (bar.height > RISES ? tall(bar.height) : 0)));
    const named = x - size / 2 < label;
    const above = !named && top + size + 3 < floor;
    if (named && (no || top < size + 6)) continue;
    const y = no ? floor - 16 - size / 2 : above ? floor - top - size / 2 - 2 : floor - top + size / 2 + 3;
    out += `<g data-sign="${f(x)}">${iconAt(icon, x - size / 2, Math.max(1, y - size / 2), size, no ? 'var(--wm-no-text)' : above ? 'var(--wm-care-text)' : DEEP, 2.5)}</g>`;
  }
  return out;
}

interface StripStyle {
  /** Room left and right of the hours, above and below the hills. */
  readonly left?: number;
  readonly right?: number;
  readonly top?: number;
  readonly bottom?: number;
  /** Where the weather hangs; `null` leaves it out. */
  readonly sky?: number | null;
  readonly signs?: boolean;
  /** A name lies over the first pixels of the sky: signs there sink into the hill, or stay away. */
  readonly label?: number;
  readonly line?: number;
  readonly thick?: number;
  /** A line at one hour. */
  readonly at?: number;
}
/** A still strip for lists and rows: the same hours as the bar of time below it. */
export function strip(bars: Bars, w: number, h: number, style: StripStyle = {}): string {
  const { left = 0, right = 0, top = 4, bottom = 1.5, sky = 0.5, line = 1.5, thick = 2.4 } = style;
  const hour = (w - left - right) / COUNT;
  const floor = h - bottom;
  const room = h - top;
  const tall = (v: number) => (v > RISES ? room * (0.24 + (0.76 * (v - 0.3)) / 0.7) : 0);
  return (
    `<svg viewBox="0 0 ${f(w)} ${f(h)}" width="${f(w)}" height="${f(h)}" aria-hidden="true">` +
    (sky === null ? '' : weather(bars, left, hour, sky, floor, h < 28 || sky > 1)) +
    flats(bars, left, hour, floor, thick) +
    hills(bars, left, hour, floor, tall, { line }) +
    (style.signs ? signs(bars, left, hour, floor, tall, style.label) : '') +
    (style.at === undefined
      ? ''
      : `<path d="M${f(left + (style.at - FIRST_HOUR + 0.5) * hour)} 0V${f(h)}" stroke="${TIME}" stroke-width="2.200"/>`) +
    '</svg>'
  );
}

/** The number of each hour, on the hill or under the sky. */
export function hourNumbers(bars: Bars, w: number, y: number, size: number, marked?: number): string {
  return bars
    .map((bar, k) => {
      const up = bar.height > 0.02;
      const on = marked === FIRST_HOUR + k;
      const x = f((k + 0.5) * w);
      const color = on
        ? DEEP
        : up
          ? bar.verdict === 'ok' && !bar.soft
            ? '#fff'
            : bar.soft
              ? 'var(--wm-ink)'
              : DEEP
          : 'var(--wm-ink-soft)';
      return (
        (on
          ? `<rect x="${f((k + 0.5) * w - size)}" y="${f(y - size - 1)}" width="${size * 2}" height="${size + 5}" rx="5" fill="${TIME}" stroke="#fff" stroke-width="1.500"/>`
          : '') +
        `<text x="${x}" y="${f(y)}" font-size="${size}" font-weight="${on ? 800 : up ? 720 : 620}" fill="${color}" text-anchor="middle" letter-spacing="-.4">${FIRST_HOUR + k}</text>`
      );
    })
    .join('');
}
/** A day with its hours written on it, for shared pictures, the briefing and the page for guests. */
export function numbered(bars: Bars, w: number, h: number, marked?: number, size = 12.5): string {
  const hour = w / COUNT;
  const floor = h - 1;
  const tall = (v: number) => (v > RISES ? size + 6 + clamp((v - 0.3) / 0.7) * (h - size - 10) : 0);
  return `<svg viewBox="0 0 ${f(w)} ${f(h)}" width="100%" height="${f(h)}" preserveAspectRatio="none" aria-hidden="true">${weather(bars, 0, hour, 0, floor, false)}${flats(bars, 0, hour, floor - 0.5, 3)}${hills(bars, 0, hour, floor, tall)}${signs(bars, 0, hour, floor, tall, size + 1)}${hourNumbers(bars, hour, floor - 4, size, marked)}</svg>`;
}
/** A strip nobody can fill yet. One sign is enough for a row of them. */
export const blankStrip = (
  id: string,
  w: number,
  h: number,
  {
    icon,
    top = 1,
    sign = true
  }: { readonly icon?: IconName | undefined; readonly top?: number; readonly sign?: boolean } = {}
): string =>
  `<svg viewBox="0 0 ${f(w)} ${f(h)}" width="${f(w)}" height="${f(h)}" aria-hidden="true">${sign ? blankAt(id, 0, top, w, h - top - 1, icon) : hatch(id, 0, top, w, h - top - 1)}</svg>`;

/** The little wing that marks the time and flies along the hill. */
export const wing = (size = 1, color: string = TIME): string =>
  `<g transform="scale(${size})"><path d="M-11 -4.500C-6.500 -10.500 6.500 -10.500 11 -4.500 6 -6.500 -6 -6.500 -11 -4.500zM-10 -5.200L0 4.500 10 -5.200M-4 -6.800L0 4.500 4 -6.800" fill="none" stroke="#fff" stroke-width="4" stroke-linejoin="round"/><circle cy="5" r="3.800" fill="#fff"/><path d="M-10 -5L0 4.500 10 -5M-4 -6.800L0 4.500 4 -6.800" stroke="${DEEP}" stroke-width="1" fill="none"/><path d="M-11 -4.500C-6.500 -10.500 6.500 -10.500 11 -4.500 6 -6.500 -6 -6.500 -11 -4.500z" fill="${color}" stroke="${DEEP}" stroke-width="1" stroke-linejoin="round"/><circle cy="5" r="2.300" fill="${DEEP}"/></g>`;
