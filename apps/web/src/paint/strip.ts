/** A day as a small still picture, with the hours of the time bar, for lists and shared pictures. */
import { clamp, f, mix } from '@av/sky/math';
import { drawing, path } from '@av/sky/svg';
import { typeScale } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';
import { blankAt, hatch } from '@av/ui';
import { liftIn, type Bars } from '../core/bar.ts';
import { FIRST_HOUR, HOURS } from '../core/time.ts';
import { flats, hills, hourNumbers, signs, type Row } from './hills.ts';
import { weather } from './weather.ts';

const COUNT = HOURS.length;
/** In a lower strip the weather is smaller, px. */
const LOW = 28;

interface StripStyle {
  /** Free space around the hills, px. */
  readonly left?: number;
  readonly right?: number;
  readonly top?: number;
  readonly bottom?: number;
  /** Upper edge of the weather, px. Null leaves it out. */
  readonly sky?: number | null;
  readonly signs?: boolean;
  /** Width of text over the start of the sky, and over its end, px. */
  readonly label?: number;
  readonly tail?: number;
  /** An hour with a line. */
  readonly at?: number;
}
export function strip(bars: Bars, w: number, h: number, style: StripStyle = {}): string {
  const { left = 0, right = 0, top = 4, bottom = 1.5, sky = 0.5, at } = style;
  const hour = (w - left - right) / COUNT;
  const room = h - top;
  const row: Row = {
    x0: left,
    w: hour,
    floor: h - bottom,
    tall: height => room * mix(0.24, 1, liftIn(height))
  };
  const isSmall = h < LOW || (sky ?? 0) > 1;
  const mark = left + ((at ?? 0) - FIRST_HOUR + 0.5) * hour;
  const art =
    (sky === null ? '' : weather(bars, left, hour, sky, row.floor, isSmall)) +
    flats(bars, row) +
    hills(bars, row) +
    (style.signs ? signs(bars, row, { label: style.label ?? 0, tail: style.tail ?? 0 }) : '') +
    (at === undefined ? '' : path('time-line', `M${f(mark)} 0V${f(h)}`));
  return drawing('strip', { width: w, height: h }, art, { small: isSmall });
}
/** A day with the numbers of its hours, for shared pictures. */
export function numberedStrip(bars: Bars, w: number, h: number, marked?: number): string {
  const hour = w / COUNT;
  const letters = typeScale.xs;
  const row: Row = {
    x0: 0,
    w: hour,
    floor: h - 1,
    tall: height => letters + 6 + clamp(liftIn(height)) * (h - letters - 10)
  };
  const art =
    weather(bars, 0, hour, 0, row.floor) +
    flats(bars, { ...row, floor: row.floor - 0.5 }) +
    hills(bars, row) +
    signs(bars, row, { label: letters + 2 }) +
    hourNumbers(bars, hour, row.floor - 4, 'xs', marked);
  return drawing('strip', { width: w, height: h }, art);
}
interface BlankStyle {
  readonly icon?: IconName | undefined;
  readonly top?: number;
  readonly sign?: boolean;
}
/** A strip without data. In a column of them only one has a sign. */
export function blankStrip(id: string, w: number, h: number, { icon, top = 1, sign = true }: BlankStyle = {}): string {
  const box = { x: 0, y: top, width: w, height: h - top - 1 };
  return drawing('strip', { width: w, height: h }, sign ? blankAt(id, box, icon) : hatch(id, box));
}
