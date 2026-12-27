/** The weather of the days in view, and the nights between them. */
import { lackOf } from '@av/feed';
import type { Spot } from '@av/pilot';
import { paintDay, type Frame } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { f } from '@av/sky/math';
import { circle, placed, rect } from '@av/sky/svg';
import { noDataAt } from '@av/ui';
import { firstBarDay } from '../../core/clockwork.ts';
import { hourAt, weekOf } from '../../core/forecast.ts';
import { format } from '../../core/format.ts';
import { NOTHING_THERE, whyMissing } from '../../core/lack.ts';
import { limitsKey, strainNow } from '../../core/limits.ts';
import { S, type Span } from '../../core/state.ts';
import { dayHours, firstHour, lastHour, noonOf, weekDays } from '../../core/time.ts';
import { airOfDay, placeOf } from '../place.ts';
import type { Camera } from './camera.ts';
import type { Paper } from './paper.ts';

/** Three days have only what tells them apart. */
const DETAILS: Readonly<Record<Span, Frame['detail']>> = { 1: 'full', 3: 'days' };
/** The frame of a day, by the position of its hours. */
function frameOf({ scale, y }: Paper, x: (hour: number) => number, id: string, span: Span): Frame {
  const { lo, hi } = scale;
  const edges = { from: firstHour() - 0.5, to: lastHour() + 0.5 };
  const { isotherms } = format();
  return { id, detail: DETAILS[span], x, y, ...edges, lo, hi, floor: y(lo), strain: strainNow(), isotherms };
}

/** Painted days. A day has its own coordinates, so it is painted once, wherever it is in the picture. */
const painted = new Cache<string, string>(30);
/** Everything the picture of a frame depends on. */
const keyOf = ({ id, detail, x, y, from, to, lo, hi }: Frame): string =>
  [id, detail, f(x(from)), f(x(to)), f(y(lo)), f(y(hi)), lo, hi, limitsKey(), S.units.temp].join('|');
/** `isStill`: its size stays, so the painting is kept. */
function weatherOf(spot: Spot, day: number, frame: Frame, isStill: boolean): string {
  const air = airOfDay(spot, day);
  const place = placeOf(spot);
  const paint = (): string => paintDay(air, place, frame);
  return isStill ? painted.of(keyOf(frame), paint, [air, place]) : paint();
}

/** The night before a day. Beside each other days have only a gap. */
function nightBefore({ h }: Paper, { night }: Camera, span: Span): string {
  const sheet = { x: -night, width: night + 0.3, height: h };
  return rect('day-break', sheet) + (span === 1 ? rect('night', sheet) + circle('moon', -night / 2, 26, 6) : '');
}
const isRough = (spot: Spot, day: number): boolean => hourAt(spot, noonOf(day))?.rough === 'outlook';
/** The sign for a day whose forecast has loaded and has no hour. */
function emptySign(spot: Spot, day: number, x: number, y: number): string {
  if (dayHours().some(hour => hourAt(spot, day * 24 + hour) !== null)) return '';
  const { icon, name } = whyMissing(lackOf(weekOf(spot))) ?? NOTHING_THERE;
  return noDataAt(x, y, { icon, hold: name });
}
/** The part of the sheet with the days, px. */
export interface Field {
  readonly left: number;
  readonly right: number;
}
/** The days in the field at one of the positions, or between two of them. */
export const daysIn = ({ left, right }: Field, cameras: readonly Camera[]): readonly number[] =>
  weekDays(firstBarDay()).filter(
    day =>
      cameras.some(({ leftOf, wide }) => leftOf(day) + wide > left) && cameras.some(({ leftOf }) => leftOf(day) < right)
  );
interface DaysStyle {
  readonly id: string;
  readonly span: Span;
  readonly isStill: boolean;
}
export function weatherOn(paper: Paper, camera: Camera, days: readonly number[], style: DaysStyle): string {
  const { spot, h } = paper;
  const { wide, within, leftOf } = camera;
  const { id, span, isStill } = style;
  return days
    .map(day => {
      const frame = frameOf(paper, within, `${id}${day}`, span);
      /* a rough forecast is paler, more so the farther ahead it is */
      const pale = rect('far-ahead', { width: wide, height: h }, { ahead: day - 1 });
      const parts = [
        day > firstBarDay() ? nightBefore(paper, camera, span) : '',
        weatherOf(spot, day, frame, isStill),
        emptySign(spot, day, wide / 2, h / 2),
        isRough(spot, day) ? pale : ''
      ];
      return placed({ x: leftOf(day) }, parts.join(''));
    })
    .join('');
}
