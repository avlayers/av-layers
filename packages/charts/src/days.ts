/** The weather of the days in view, and the nights between them. */
import { paintDay, type Frame } from '@av/sky';
import { Cache } from '@av/air/cache';
import { f } from '@av/air/math';
import { circle, placed, rect } from '@av/sky/svg';
import { signOver } from '@av/ui';
import type { Camera, Span } from './camera.ts';
import type { Paper } from './paper.ts';
import { noonOf } from '@av/feed';
import type { View } from './view.ts';

/** Several days have only what tells them apart. */
const DETAILS: Readonly<Record<Span, Frame['detail']>> = { 1: 'full', 2: 'days', 3: 'days' };
/** The frame of a day, by the position of its hours. */
function frameOf({ view, scale, y }: Paper, x: (hour: number) => number, id: string, span: Span): Frame {
  const { lo, hi } = scale;
  const { hours, strain, format } = view;
  const edges = { from: hours[0]! - 0.5, to: hours.at(-1)! + 0.5 };
  return { id, detail: DETAILS[span], x, y, ...edges, lo, hi, floor: y(lo), strain, isotherms: format.isotherms };
}

/** Painted days. A day has its own coordinates, so it is painted once, wherever it is in the picture. */
const painted = new Cache<string, string>(30);
/** Everything the picture of a frame depends on besides its inputs. */
const keyOf = (temp: string, { id, detail, x, y, from, to, lo, hi }: Frame): string =>
  [id, detail, f(x(from)), f(x(to)), f(y(lo)), f(y(hi)), lo, hi, temp].join('|');
/** `isStill`: its size stays, so the painting is kept. */
function weatherOf({ airOn, place, strain, format }: View, day: number, frame: Frame, isStill: boolean): string {
  const air = airOn(day);
  const paint = (): string => paintDay(air, place, frame);
  return isStill ? painted.of(keyOf(format.units.temp, frame), paint, [air, place, strain]) : paint();
}

/** The night before a day. Beside each other days have only a gap. */
function nightBefore({ h }: Paper, { night }: Camera, span: Span): string {
  const sheet = { x: -night, width: night + 0.3, height: h };
  return rect('day-break', sheet) + (span === 1 ? rect('night', sheet) + circle('moon', -night / 2, 26, 6) : '');
}
const isRough = ({ hourAt }: View, day: number): boolean => hourAt(noonOf(day))?.rough === 'outlook';
/** The sign for a day whose forecast has loaded and has no hour. */
function emptySign({ hours, hourAt, lack }: View, day: number, x: number, y: number): string {
  if (hours.some(hour => hourAt(day * 24 + hour) !== null)) return '';
  return signOver(x, y, lack.art, { hold: lack.name });
}
/** The part of the sheet with the days, px. */
export interface Field {
  readonly left: number;
  readonly right: number;
}
/** The days in the field at one of the positions, or between two of them. */
export const daysIn = ({ days }: View, { left, right }: Field, cameras: readonly Camera[]): readonly number[] =>
  days.filter(
    day =>
      cameras.some(({ leftOf, wide }) => leftOf(day) + wide > left) && cameras.some(({ leftOf }) => leftOf(day) < right)
  );
interface DaysStyle {
  readonly id: string;
  readonly span: Span;
  readonly isStill: boolean;
}
export function weatherOn(paper: Paper, camera: Camera, days: readonly number[], style: DaysStyle): string {
  const { view, h } = paper;
  const { wide, within, leftOf } = camera;
  const { id, span, isStill } = style;
  return days
    .map(day => {
      const frame = frameOf(paper, within, `${id}${day}`, span);
      /* a rough forecast is paler, more so the farther ahead it is */
      const pale = rect('far-ahead', { width: wide, height: h }, { ahead: day - 1 });
      const parts = [
        day > view.days[0]! ? nightBefore(paper, camera, span) : '',
        weatherOf(view, day, frame, isStill),
        emptySign(view, day, wide / 2, h / 2),
        isRough(view, day) ? pale : ''
      ];
      return placed({ x: leftOf(day) }, parts.join(''));
    })
    .join('');
}
