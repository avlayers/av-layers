/** A day as a still picture, with the hours of the time bar, for lists and shared pictures. */
import type { Reading } from '@av/feed';
import { clamp, mix } from '@av/sky/math';
import { drawing } from '@av/sky/svg';
import { drawnScale } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';
import { blankAt, hatch } from '@av/ui';
import { barsOf, dayVerdictText, liftIn, soonBars, type Bars } from '../core/bar.ts';
import { whyMissing } from '../core/lack.ts';
import { barNumbers, hills, NUMBERS, signs, verdicts, type Row } from './hills.ts';
import { weather } from './weather.ts';

/** Width of the line of the verdict in a list, and in a shared picture, px. */
const LINE = { list: 2, shared: 3 };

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
/** A day is empty while some of its hours are loading: the others would read as the only good ones. */
const wholeDay = (bars: Bars): Bars => (bars.some(({ soon, height }) => soon && !height) ? soonBars() : bars);
function strip(day: Bars, w: number, h: number, style: StripStyle = {}): string {
  const bars = wholeDay(day);
  const { left = 0, right = 0, top = 4, bottom = 0.5, sky = 0.5 } = style;
  const hour = (w - left - right) / bars.length;
  const floor = h - bottom - LINE.list;
  const row: Row = {
    x0: left,
    w: hour,
    floor,
    tall: height => (floor - top) * mix(0.18, 1, liftIn(height))
  };
  const art =
    (sky === null ? '' : weather(bars, left, hour, sky, row.floor, 'list')) +
    hills(bars, row) +
    verdicts(bars, row, LINE.list / 2) +
    (style.signs ? signs(bars, row, { label: style.label ?? 0, tail: style.tail ?? 0 }) : '');
  return drawing('strip', { width: w, height: h }, art, { small: true });
}
/** A day with the numbers of its hours, for shared pictures. */
export function numberedStrip(bars: Bars, w: number, h: number, marked?: number): string {
  const hour = w / bars.length;
  const letters = drawnScale.xs;
  const row: Row = {
    x0: 0,
    w: hour,
    floor: h - LINE.shared - 0.5,
    tall: height => letters + 6 + clamp(liftIn(height)) * (h - letters - LINE.shared - 10)
  };
  const art =
    weather(bars, 0, hour, 0, row.floor) +
    hills(bars, row) +
    verdicts(bars, row, LINE.shared / 2) +
    signs(bars, row, { label: letters + 2, foot: NUMBERS }) +
    barNumbers(bars, hour, { y: row.floor - 4, size: 'xs', now: marked });
  return drawing('strip', { width: w, height: h }, art);
}
interface BlankStyle {
  readonly top?: number;
  /** In a column of strips without data only one has a sign. */
  readonly hasSign?: boolean;
}
function blankStrip(id: string, w: number, h: number, icon: IconName, { top = 1, hasSign = true }: BlankStyle): string {
  const box = { x: 0, y: top, width: w, height: h - top - 1 };
  return drawing('strip', { width: w, height: h }, hasSign ? blankAt(id, box, icon) : hatch(id, box));
}
interface DayStyle extends StripStyle {
  /** Without data. */
  readonly blank?: BlankStyle;
}
/** The hours of a day as a drawing and in words, or why they are missing. */
export function dayStrip(
  id: string,
  day: Reading<Bars>,
  w: number,
  h: number,
  { blank = {}, ...style }: DayStyle = {}
): { readonly art: string; readonly words: string } {
  const why = whyMissing(day);
  if (why) return { art: blankStrip(id, w, h, why.icon, blank), words: why.name };
  const bars = barsOf(day);
  return { art: strip(bars, w, h, style), words: dayVerdictText(bars) };
}
