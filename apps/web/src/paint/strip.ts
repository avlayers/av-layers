/** A day as a small still picture, for lists, rows and shared pictures: the same hours as the bar of time. */
import { clamp, f, mix } from '@av/sky/math';
import { light } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';
import { blankAt, hatch } from '@av/ui';
import { liftIn, type Bars } from '../core/bar.ts';
import { FIRST_HOUR, HOURS } from '../core/time.ts';
import { flats, hills, hourNumbers, signs, type Row } from './hills.ts';
import { weather } from './weather.ts';

const COUNT = HOURS.length;
/** A strip lower than this has little weather, px. */
const LOW = 28;
const svg = (w: number, h: number, inside: string): string =>
  `<svg viewBox="0 0 ${f(w)} ${f(h)}" width="${f(w)}" height="${f(h)}" aria-hidden="true">${inside}</svg>`;

interface StripStyle {
  /** Room left and right of the hours, above and below the hills. */
  readonly left?: number;
  readonly right?: number;
  readonly top?: number;
  readonly bottom?: number;
  /** Where the weather hangs; `null` leaves it out. */
  readonly sky?: number | null;
  readonly signs?: boolean;
  /** Pixels that words take at the start of the sky, and at its end. */
  readonly label?: number;
  readonly tail?: number;
  readonly line?: number;
  readonly thick?: number;
  /** A line at one hour. */
  readonly at?: number;
}
export function strip(bars: Bars, w: number, h: number, style: StripStyle = {}): string {
  const { left = 0, right = 0, top = 4, bottom = 1.5, sky = 0.5, line = 1.5, thick = 2.4, at } = style;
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
  return svg(
    w,
    h,
    (sky === null ? '' : weather(bars, left, hour, sky, row.floor, isSmall)) +
      flats(bars, row, thick) +
      hills(bars, row, line) +
      (style.signs ? signs(bars, row, { label: style.label ?? 0, tail: style.tail ?? 0 }) : '') +
      (at === undefined ? '' : `<path d="M${f(mark)} 0V${f(h)}" stroke="${light.time}" stroke-width="2.200"/>`)
  );
}
/** Letters of the hours, px. */
const LETTERS = 12.5;
/** A day with its hours written on it, for shared pictures, the briefing and the page for guests. */
export function numbered(bars: Bars, w: number, h: number, marked?: number): string {
  const hour = w / COUNT;
  const row: Row = {
    x0: 0,
    w: hour,
    floor: h - 1,
    tall: height => LETTERS + 6 + clamp(liftIn(height)) * (h - LETTERS - 10)
  };
  const inside =
    weather(bars, 0, hour, 0, row.floor, false) +
    flats(bars, { ...row, floor: row.floor - 0.5 }, 3) +
    hills(bars, row) +
    signs(bars, row, { label: LETTERS + 1 }) +
    hourNumbers(bars, hour, row.floor - 4, LETTERS, marked);
  return `<svg viewBox="0 0 ${f(w)} ${f(h)}" width="100%" height="${f(h)}" preserveAspectRatio="none" aria-hidden="true">${inside}</svg>`;
}
interface BlankStyle {
  readonly icon?: IconName | undefined;
  readonly top?: number;
  readonly sign?: boolean;
}
/** A strip nobody can fill yet. One sign is enough for a row of them. */
export function blankStrip(id: string, w: number, h: number, { icon, top = 1, sign = true }: BlankStyle = {}): string {
  const room = h - top - 1;
  return svg(w, h, sign ? blankAt(id, 0, top, w, room, icon) : hatch(id, 0, top, w, room));
}
