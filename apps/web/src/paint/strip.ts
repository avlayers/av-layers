/** A day as a still picture, with the hours of the time bar, for lists. */
import type { Reading } from '@av/feed';
import { mix } from '@av/air/math';
import { drawingParts, type DrawingParts } from '@av/sky/svg';
import { barsOf, dayVerdictText, liftIn, soonBars, whyMissing, type Bars } from '@av/state';
import type { IconRef } from '@av/tokens/icons';
import { blankAt, hatch } from '@av/ui';
import { hills, signs, verdicts, type Row } from './hills.ts';
import { weather } from './weather.ts';

/** Width of the line of the verdict, px. */
const LINE = 2;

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
function strip(day: Bars, w: number, h: number, style: StripStyle = {}): DrawingParts {
  const bars = wholeDay(day);
  const { left = 0, right = 0, top = 4, bottom = 0.5, sky = 0.5 } = style;
  const hour = (w - left - right) / bars.length;
  const floor = h - bottom - LINE;
  const row: Row = {
    x0: left,
    w: hour,
    floor,
    tall: height => (floor - top) * mix(0.18, 1, liftIn(height))
  };
  const art =
    (sky === null ? '' : weather(bars, left, hour, sky, row.floor, 'list')) +
    hills(bars, row) +
    verdicts(bars, row, LINE / 2) +
    (style.signs ? signs(bars, row, { label: style.label ?? 0, tail: style.tail ?? 0 }) : '');
  return drawingParts('strip', { width: w, height: h }, art, { small: true });
}
interface BlankStyle {
  readonly top?: number;
  /** In a column of strips without data only one has a sign. */
  readonly hasSign?: boolean;
}
function blankStrip(
  id: string,
  w: number,
  h: number,
  icon: IconRef,
  { top = 1, hasSign = true }: BlankStyle
): DrawingParts {
  const box = { x: 0, y: top, width: w, height: h - top - 1 };
  return drawingParts('strip', { width: w, height: h }, hasSign ? blankAt(id, box, icon) : hatch(id, box));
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
): { readonly art: DrawingParts; readonly words: string } {
  const why = whyMissing(day);
  if (why) return { art: blankStrip(id, w, h, why.icon, blank), words: why.name };
  const bars = barsOf(day);
  return { art: strip(bars, w, h, style), words: dayVerdictText(bars) };
}
