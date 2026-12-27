/** The weather of the days in view, and the nights between them. */
import type { Spot } from '@av/pilot';
import { paintDay, type Frame } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { f } from '@av/sky/math';
import { circle, group, rect } from '@av/sky/svg';
import { noDataAt } from '@av/ui';
import { hourAt } from '../../core/forecast.ts';
import { format } from '../../core/format.ts';
import { limitsKey } from '../../core/limits.ts';
import { S } from '../../core/state.ts';
import { dayHours, DAYS, firstHour, lastHour, noonOf } from '../../core/time.ts';
import { airOfDay, placeOf, strainAt } from '../place.ts';
import { type Camera } from './camera.ts';
import type { Paper } from './paper.ts';
import { ZOOM } from './zoom.ts';

/** The edges of a day, h. */
const edges = () => ({ from: firstHour() - 0.5, to: lastHour() + 0.5 });
export function edgesOf(x: (hour: number) => number): readonly [left: number, right: number] {
  const { from, to } = edges();
  return [x(from), x(to)];
}

export function frameOf(
  { spot, scale, y }: Paper,
  day: number,
  x: (hour: number) => number,
  { id, detail }: Pick<Frame, 'id' | 'detail'>
): Frame {
  const { lo, hi } = scale;
  const { isotherms } = format();
  return { id, detail, x, y, ...edges(), lo, hi, floor: y(lo), strain: strainAt(spot), isotherms };
}

/** Days painted at rest, cached for scrubbing. */
const painted = new Cache<string, string>(30);
/** Everything the picture of a frame depends on. */
const keyOf = ({ id, detail, x, y, from, to, lo, hi }: Frame): string =>
  [id, detail, f(x(from)), f(x(to)), f(y(lo)), f(y(hi)), lo, hi, limitsKey(), S.units.temp].join('|');
function weatherOf(spot: Spot, day: number, frame: Frame, isStill: boolean): string {
  const air = airOfDay(spot, day);
  const place = placeOf(spot);
  const paint = (): string => paintDay(air, place, frame);
  return isStill ? painted.of(keyOf(frame), paint, [air, place]) : paint();
}

/** From this zoom on the days have only what tells them apart. */
const DAYS_FROM = (ZOOM.day + ZOOM.days) / 2;
/** Days farther outside than this are not painted, px. */
const OUT = 30;
/** The night between two days. Beside each other days have only a gap. */
function night({ h }: Paper, { night: wide, zoom }: Camera, left: number): string {
  const sheet = { x: left - wide, width: wide + 0.3, height: h };
  const dark = rect('night', sheet) + circle('moon', left - wide / 2, 26, 6);
  return rect('day-break', sheet) + (zoom < ZOOM.days ? group('shown', dark, { shown: ZOOM.days - zoom }) : '');
}
const isRough = (spot: Spot, day: number): boolean => hourAt(spot, noonOf(day))?.rough === 'outlook';
/** Days with a rough forecast are paler, more so the farther ahead they are. */
const pale = ({ h }: Paper, day: number, left: number, right: number): string =>
  rect('far-ahead', { x: left, width: right - left, height: h }, { ahead: day - 1 });
/** Whether the forecast of a day has loaded and has no hour. */
const isEmpty = (spot: Spot, day: number): boolean => dayHours().every(hour => hourAt(spot, day * 24 + hour) === null);
/** `isStill`: nothing moves, so the paintings can be cached. */
export function days(paper: Paper, camera: Camera, id: string, isStill: boolean): string {
  const { spot, w, h } = paper;
  const { first, zoom, xOf } = camera;
  const detail = zoom > DAYS_FROM ? 'days' : 'full';
  return Array.from({ length: DAYS }, (_, i) => {
    const day = first + i;
    const x = xOf(day);
    const [left, right] = edgesOf(x);
    if (right < -OUT || left > w + OUT) return '';
    const frame = frameOf(paper, day, x, { id: `${id}${day + 1}`, detail });
    return (
      (i > 0 ? night(paper, camera, left) : '') +
      weatherOf(spot, day, frame, isStill) +
      (isEmpty(spot, day) ? noDataAt((left + right) / 2, h / 2, right - left) : '') +
      (zoom > ZOOM.day && isRough(spot, day) ? pale(paper, day, left, right) : '')
    );
  }).join('');
}
