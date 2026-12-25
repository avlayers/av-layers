/** Drawings of the bar of time: a day by the hour, a day as a tab, and the wing that marks the time. */
import { clamp, f } from '@av/sky/math';
import { blankAt, hatch } from '@av/ui';
import type { Bars } from '../core/bar.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { nowT, U } from '../core/world.ts';
import { flats, hills, hourNumbers, signs, type Row } from '../paint/hills.ts';
import { text, TIME } from '../paint/text.ts';
import { weather } from '../paint/weather.ts';
import { wing } from '../paint/wing.ts';
import { COUNT, FLOOR, HIGH, placeOf, small, TAB_H, tall } from './measures.ts';

const NUMBER = 12.5;
/** One day by the hour, without its frame. `blank` names a day nobody can fill. */
export function dayArt(bars: Bars, w: number, day: number, blank: string | null): string {
  const hour = w / COUNT;
  const row: Row = { x0: 0, w: hour, floor: FLOOR + 2, tall };
  const hours = blank
    ? blankAt(blank, 0, 2, w, 24) + hourNumbers(bars, hour, FLOOR - 2, NUMBER)
    : weather(bars, 0, hour, 0, FLOOR, false) +
      flats(bars, { ...row, floor: FLOOR + 0.5 }, 3, 1.5) +
      hills(bars, row) +
      signs(bars, { ...row, floor: FLOOR }) +
      hourNumbers(bars, hour, FLOOR - 4, NUMBER);
  const now = nowT();
  return hours + (day === dayOf(now) ? gone(placeOf(hourOf(now)) * hour, w) : '');
}
/** The part of today that is over is paler, up to a small orange tip. */
const gone = (x: number, w: number): string =>
  `<rect width="${f(clamp(x, 0, w))}" height="${HIGH}" fill="var(--wm-sky-low)" fill-opacity=".62"/><path d="M${f(x - 4.5)} 0h9l-4.500 6z" fill="${TIME}"/>`;

const TAB_EDGE = 3.5;
export function tabArt(bars: Bars, w: number, blank: string | null): string {
  const hour = (w - 2 * TAB_EDGE) / COUNT;
  const row: Row = { x0: TAB_EDGE, w: hour, floor: TAB_H - 0.5, tall: small };
  const inside = blank
    ? hatch(`${blank}-tab`, TAB_EDGE, 17, w - 2 * TAB_EDGE, TAB_H - 20)
    : weather(bars, TAB_EDGE, hour, 14, TAB_H - 2, true) +
      flats(bars, { ...row, floor: TAB_H - 1.5 }, 2.2, 0) +
      hills(bars, row, 1.3);
  return `<svg width="${f(w)}" height="${TAB_H}" viewBox="0 0 ${f(w)} ${TAB_H}" aria-hidden="true">${inside}</svg>`;
}

/** The hour as people say it: `13`, or `13:15` for a quarter. */
const hourWords = (hour: number): string => (hour % 1 ? U().clock(hour) : String(hour));
interface MarkerStyle {
  /** Height of the hill under the wing. */
  readonly hill: number;
  /** How far the wing leans into a turn, degrees. */
  readonly lean: number;
  /** The line runs on from the picture above, and the wing flies up there. */
  readonly joined: boolean;
}
/** The wing over the hill, or a dot where nobody flies, with the time under it. */
export function markerArt(hour: number, { hill, lean, joined }: MarkerStyle): string {
  const isFlying = hill > 9;
  const wingY = FLOOR - hill - 6;
  const dotY = FLOOR - 24;
  const above = isFlying ? wingY + 6 : dotY;
  const top = joined ? -1 : above;
  const words = hourWords(hour);
  const wide = words.length > 2 ? 44 : 27;
  const flying = isFlying
    ? `<g transform="translate(0 ${f(wingY)}) rotate(${f(lean)})">${wing(0.92)}</g>`
    : `<circle cy="${dotY}" r="4.200" fill="${TIME}" stroke="#fff" stroke-width="2"/>`;
  return (
    `<svg viewBox="-30 0 60 ${HIGH}" width="60" height="${HIGH}" aria-hidden="true">` +
    `<path d="M0 ${f(top)}V${FLOOR - 16}" stroke="#fff" stroke-width="5"/><path d="M0 ${f(top)}V${FLOOR - 14}" stroke="${TIME}" stroke-width="2.600"/>` +
    `<rect x="${-wide / 2}" y="${FLOOR - 16}" width="${wide}" height="17.500" rx="6" fill="${TIME}" stroke="#fff" stroke-width="1.800"/>` +
    text(0, FLOOR - 2.8, words, { size: 13.5, weight: 800, color: 'var(--wm-on-time)', align: 'middle' }) +
    `${joined ? '' : flying}</svg>`
  );
}
/** The same for a big screen, where the bar is taller and the wing stands still. */
export function bigMarkerArt(hour: number, hill: number, floor: number): string {
  const isFlying = hill > 9;
  const y = isFlying ? floor - hill - 7 : floor - 28;
  const words = hourWords(hour);
  const wide = words.length > 2 ? 46 : 28;
  return (
    `<path d="M0 ${f(y + 5)}V${floor - 14}" stroke="#fff" stroke-width="5"/><path d="M0 ${f(y + 5)}V${floor - 14}" stroke="${TIME}" stroke-width="2.600"/>` +
    `<rect x="${-wide / 2}" y="${floor - 17}" width="${wide}" height="19" rx="6.500" fill="${TIME}" stroke="#fff" stroke-width="1.800"/>` +
    text(0, floor - 2.6, words, { size: 14.5, weight: 800, color: 'var(--wm-on-time)', align: 'middle' }) +
    (isFlying
      ? `<g transform="translate(0 ${f(y)})">${wing(1.05)}</g>`
      : `<circle cy="${f(y)}" r="4.500" fill="${TIME}" stroke="#fff" stroke-width="2"/>`)
  );
}
