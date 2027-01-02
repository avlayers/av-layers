/** Drawings of the time bar: the hours of a day, a day as a tab, and the marker of the current time. */
import { clamp, f } from '@av/air/math';
import { circle, drawingParts, path, placed, rect, words, type DrawingParts } from '@av/sky/svg';
import { dayOf, format, hourOf, nowT, offsetOf, type Bars } from '@av/state';
import type { IconName } from '@av/tokens/icons';
import { blankAt, hatch } from '@av/ui';
import { wing } from '@av/charts';
import { barNumbers, hills, NUMBERS, signs, verdicts, type Row } from '../paint/hills.ts';
import { weather } from '../paint/weather.ts';
import { FLOOR, HIGH, LINE, small, TAB_FLOOR, TAB_H, tall } from './measures.ts';

/** A day without data: an id for its hatching, and the sign for why. */
interface Missing {
  readonly id: string;
  readonly icon: IconName;
}
/** The hours of one day. */
export function dayArt(bars: Bars, w: number, day: number, missing: Missing | null): string {
  const hour = w / bars.length;
  const row: Row = { x0: 0, w: hour, floor: FLOOR, tall };
  const hours = missing
    ? blankAt(missing.id, { x: 0, y: 2, width: w, height: 24 }, missing.icon) +
      barNumbers(bars, hour, { y: FLOOR - 2, size: 'xs' })
    : weather(bars, 0, hour, 0, FLOOR) +
      hills(bars, row) +
      verdicts(bars, row, LINE) +
      signs(bars, row, { foot: NUMBERS }) +
      barNumbers(bars, hour, { y: FLOOR - 4, size: 'xs' });
  const now = nowT();
  const over = clamp(offsetOf(hourOf(now)) * hour, 0, w);
  return hours + (day === dayOf(now) ? goneArt({ width: over, height: HIGH }) : '');
}
type Box = Parameters<typeof rect>[1];
/** Pales the part of today that is over. A small tip marks the current time. */
export const goneArt = (past: Box, on?: 'card' | 'bar'): string =>
  rect('gone', past, on && { on }) +
  path('now-tip', `M${f((past.x ?? 0) + past.width - 4.5)} ${past.y ?? 0}h9l-4.5 6z`);
/** Changes 12 times in an hour, and today is drawn again then. */
export const nowStep = (): number => Math.floor(nowT() * 12);

const TAB_EDGE = 3.5;
export function tabArt(bars: Bars, w: number, missing: Missing | null): DrawingParts {
  const hour = (w - 2 * TAB_EDGE) / bars.length;
  const row: Row = { x0: TAB_EDGE, w: hour, floor: TAB_FLOOR, tall: small };
  const art = missing
    ? hatch(`${missing.id}-tab`, { x: TAB_EDGE, y: 17, width: w - 2 * TAB_EDGE, height: TAB_H - 20 })
    : weather(bars, TAB_EDGE, hour, 14, TAB_FLOOR, 'small') +
      hills(bars, row) +
      verdicts(bars, row, 1, 0) +
      signs(bars, row, { head: 14, isBrief: true });
  return drawingParts('strip', { width: w, height: TAB_H }, art, { small: true });
}

/** `13`, or `13:15` for a quarter. */
const hourText = (hour: number): string => (hour % 1 ? format().clock(hour) : String(hour));
interface Marker {
  /** Height of the hill below the wing, px. */
  readonly hill: number;
  /** Ground line, px. */
  readonly floor: number;
  /** Tilt of the wing, degrees. */
  readonly lean?: number;
  /** The time line continues from the picture above, where the wing is. */
  readonly joined?: boolean;
  /** Distance of the hours beside it, px. */
  readonly apart?: number;
}
const chipArt = (text: string, wide: number, floor: number): string =>
  rect('time-chip', { x: -wide / 2, y: floor - 16, width: wide, height: 17.5, round: 6 }) +
  words('hour-number', 0, floor - 2.8, text, { size: 'sm', anchor: 'middle', now: true });
/** The time of the wing on a route: a line, with the wing at its top and the clock at its foot. */
export const passingArt = (hour: number, floor: number): string =>
  path('time-line halo', `M0 8V${floor}`) +
  path('time-line', `M0 8V${floor}`) +
  chipArt(format().clock(hour), CHIP.time, floor) +
  placed({ y: 7 }, wing(0.8));
/** Hills lower than this have no room for the wing, px. */
const LOW = 9;
/** Width of the chip with an hour, and with a time, px. */
const CHIP = { hour: 27, time: 44 };
/** Half the width of the number beside it, px. */
const BESIDE = 7;
/** The wing above the hill, or a dot on flat ground, and the hour below it. */
export function markerArt(hour: number, { hill, floor, lean = 0, joined = false, apart = 24 }: Marker): string {
  const isFlying = hill > LOW;
  const y = isFlying ? floor - hill - 6 : floor - 24;
  const text = hourText(hour);
  const wide = text.length > 2 ? CHIP.time : Math.min(CHIP.hour, 2 * (apart - BESIDE));
  const line = `M0 ${f(joined ? -1 : y + (isFlying ? 6 : 0))}V${floor - 14}`;
  const flying = isFlying ? placed({ y, turn: lean }, wing(0.95)) : circle('time-dot', 0, y, 4.2);
  return path('time-line halo', line) + path('time-line', line) + chipArt(text, wide, floor) + (joined ? '' : flying);
}
