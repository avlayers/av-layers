/** A day as a small still picture, with the hours of the time bar, for lists and shared pictures. */
import { clamp, mix } from '@av/sky/math';
import { drawing } from '@av/sky/svg';
import { drawnScale } from '@av/tokens';
import { blankAt, hatch } from '@av/ui';
import { liftIn, type Bars } from '../core/bar.ts';
import { hills, hourNumbers, NUMBERS, signs, verdicts, type Row } from './hills.ts';
import { weather } from './weather.ts';

/** In a lower strip the weather and the line of the verdict are smaller, px. */
const LOW = 28;
/** Width of that line, px. */
const LINE = { large: 3, small: 2 };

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
}
export function strip(bars: Bars, w: number, h: number, style: StripStyle = {}): string {
  const { left = 0, right = 0, top = 4, bottom = 0.5, sky = 0.5 } = style;
  const hour = (w - left - right) / bars.length;
  const isSmall = h < LOW || (sky ?? 0) > 1;
  const line = isSmall ? LINE.small : LINE.large;
  const floor = h - bottom - line;
  const row: Row = {
    x0: left,
    w: hour,
    floor,
    tall: height => (floor - top) * mix(0.18, 1, liftIn(height))
  };
  const art =
    (sky === null ? '' : weather(bars, left, hour, sky, row.floor, isSmall ? 'list' : 'large')) +
    hills(bars, row) +
    verdicts(bars, row, line / 2) +
    (style.signs ? signs(bars, row, { label: style.label ?? 0, tail: style.tail ?? 0 }) : '');
  return drawing('strip', { width: w, height: h }, art, { small: isSmall });
}
/** A day with the numbers of its hours, for shared pictures. */
export function numberedStrip(bars: Bars, w: number, h: number, marked?: number): string {
  const hour = w / bars.length;
  const letters = drawnScale.xs;
  const row: Row = {
    x0: 0,
    w: hour,
    floor: h - LINE.large - 0.5,
    tall: height => letters + 6 + clamp(liftIn(height)) * (h - letters - LINE.large - 10)
  };
  const art =
    weather(bars, 0, hour, 0, row.floor) +
    hills(bars, row) +
    verdicts(bars, row, LINE.large / 2) +
    signs(bars, row, { label: letters + 2, foot: NUMBERS }) +
    hourNumbers(bars, hour, row.floor - 4, 'xs', marked);
  return drawing('strip', { width: w, height: h }, art);
}
interface BlankStyle {
  readonly top?: number;
  readonly isLabelled?: boolean;
}
/** A strip without data. In a column of them only one has a label. */
export function blankStrip(id: string, w: number, h: number, { top = 1, isLabelled = true }: BlankStyle = {}): string {
  const box = { x: 0, y: top, width: w, height: h - top - 1 };
  return drawing('strip', { width: w, height: h }, isLabelled ? blankAt(id, box) : hatch(id, box));
}
