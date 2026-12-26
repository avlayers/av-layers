/** The weather of the days in view, and the nights between them. */
import type { Spot } from '@av/pilot';
import { paintDay, type Frame } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { f } from '@av/sky/math';
import { circle, rect } from '@av/sky/svg';
import { hourAt, landingWind } from '../../core/forecast.ts';
import { format } from '../../core/format.ts';
import { limitsKey } from '../../core/limits.ts';
import { S } from '../../core/state.ts';
import { dayHours, DAYS, firstHour, lastHour, noonOf } from '../../core/time.ts';
import { airOfDay, placeOf, strainAt } from '../place.ts';
import { dayWidth, type Camera } from './camera.ts';
import type { Paper } from './paper.ts';

/** The edges of a day, h. */
const edges = () => ({ from: firstHour() - 0.5, to: lastHour() + 0.5 });
export function edgesOf(x: (hour: number) => number): readonly [left: number, right: number] {
  const { from, to } = edges();
  return [x(from), x(to)];
}

/** Wind on the landing field for each hour, m/s; null without a landing. */
function valleyOf(spot: Spot, day: number): readonly (number | null)[] | null {
  const winds = dayHours().map(hour => landingWind(spot, day * 24 + hour));
  return winds[0] === undefined ? null : winds.map(wind => wind?.speed ?? null);
}
export function frameOf(
  { spot, scale, y }: Paper,
  day: number,
  x: (hour: number) => number,
  { id, detail }: Pick<Frame, 'id' | 'detail'>
): Frame {
  const { lo, hi } = scale;
  const valley = valleyOf(spot, day);
  const { isotherms } = format();
  const base = { id, detail, x, y, ...edges(), lo, hi, floor: y(lo), strain: strainAt(spot), isotherms };
  return valley ? { ...base, valley } : base;
}

/** Days painted at rest, cached for scrubbing. */
const painted = new Cache<string, string>(30);
/** Everything the picture of a frame depends on. */
const keyOf = ({ id, detail, x, y, from, to, lo, hi, valley }: Frame): string =>
  [id, detail, f(x(from)), f(x(to)), f(y(lo)), f(y(hi)), lo, hi, limitsKey(), S.units.temp, valley].join('|');
function weatherOf(spot: Spot, day: number, frame: Frame, isStill: boolean): string {
  const air = airOfDay(spot, day);
  const place = placeOf(spot);
  const paint = (): string => paintDay(air, place, frame);
  return isStill ? painted.of(keyOf(frame), paint, [air, place]) : paint();
}

/** Days farther outside than this are not painted, px. */
const OUT = 30;
/** Least width of a night with a moon, px. */
const MOON_NIGHT = 14;
function night({ h }: Paper, { night: wide, isWeek }: Camera, left: number): string {
  const moon = wide > MOON_NIGHT ? circle('moon', left - wide / 2, 26, 6) : '';
  return rect('night', { x: left - wide, width: wide + 0.3, height: h }, { week: isWeek }) + moon;
}
const isRough = (spot: Spot, day: number): boolean => hourAt(spot, noonOf(day))?.rough ?? false;
/** Days with a rough forecast are paler, more so the farther ahead they are. */
const pale = ({ h }: Paper, day: number, left: number, right: number): string =>
  rect('far-ahead', { x: left, width: right - left, height: h }, { ahead: day - 1 });
/** `isStill`: nothing moves, so the paintings can be cached. */
export function days(paper: Paper, camera: Camera, id: string, isStill: boolean): string {
  const { spot, w } = paper;
  const { first, wide, isWeek, xOf } = camera;
  const detail = wide / dayWidth(w) > 0.5 ? 'full' : 'week';
  return Array.from({ length: DAYS }, (_, i) => {
    const day = first + i;
    const x = xOf(day);
    const [left, right] = edgesOf(x);
    if (right < -OUT || left > w + OUT) return '';
    const frame = frameOf(paper, day, x, { id: `${id}${day + 1}`, detail });
    return (
      (i > 0 ? night(paper, camera, left) : '') +
      weatherOf(spot, day, frame, isStill) +
      (isWeek && isRough(spot, day) ? pale(paper, day, left, right) : '')
    );
  }).join('');
}
