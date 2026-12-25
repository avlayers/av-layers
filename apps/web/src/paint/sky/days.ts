/** The weather of the days that are on the paper, with the nights between them. */
import type { Spot } from '@av/pilot';
import { paintDay, type Day, type Frame, type Place } from '@av/sky';
import { f } from '@av/sky/math';
import { DAYS, FIRST_HOUR, HOURS, LAST_HOUR, noonOf } from '../../core/time.ts';
import { hourAt, landingWind } from '../../core/world.ts';
import { dayOf, placeOf, skyLimits } from '../place.ts';
import { SKY_LOW } from '../text.ts';
import { dayWidth, type Camera } from './camera.ts';
import type { Paper } from './paper.ts';

/** First and last edge of a day, h. */
const FROM = FIRST_HOUR - 0.5;
const TO = LAST_HOUR + 0.5;
export const edgesOf = (x: (hour: number) => number): readonly [left: number, right: number] => [x(FROM), x(TO)];

/** Wind on the landing field for each hour, m/s; null where no landing is known. */
function valleyOf(spot: Spot, day: number): readonly (number | null)[] | null {
  const winds = HOURS.map(hour => landingWind(spot, day * 24 + hour));
  return winds[0] === undefined ? null : winds.map(wind => wind?.speed ?? null);
}
/** What @av/sky needs to know to paint a day on this paper. */
export function frameOf(
  { spot, scale, y }: Paper,
  day: number,
  x: (hour: number) => number,
  { id, detail }: Pick<Frame, 'id' | 'detail'>
): Frame {
  const { lo, hi } = scale;
  const valley = valleyOf(spot, day);
  const base = { id, detail, x, y, from: FROM, to: TO, lo, hi, floor: y(lo), limits: skyLimits() };
  return valley ? { ...base, valley } : base;
}

interface Painted {
  readonly air: Day;
  readonly place: Place;
  readonly art: string;
}
/** Days painted at rest, kept while time moves over them. */
const painted = new Map<string, Painted>();
const MOST_PAINTED = 60;
/** Everything of a frame that shows in the picture. */
const printOf = ({ id, detail, x, y, from, to, lo, hi, limits, valley }: Frame): string =>
  [id, detail, f(x(from)), f(x(to)), f(y(lo)), f(y(hi)), lo, hi, Object.values(limits), valley].join('|');
function weatherOf(spot: Spot, day: number, frame: Frame, isStill: boolean): string {
  const air = dayOf(spot, day);
  const place = placeOf(spot);
  if (!isStill) return paintDay(air, place, frame);
  const print = printOf(frame);
  const held = painted.get(print);
  if (held?.air === air && held.place === place) return held.art;
  const art = paintDay(air, place, frame);
  if (painted.size > MOST_PAINTED) painted.clear();
  painted.set(print, { air, place, art });
  return art;
}

/** Further out than this a day is not painted, px. */
const OUT = 30;
/** A night this wide has room for a moon, px. */
const MOON_NIGHT = 14;
function night({ h }: Paper, { night: wide, isWeek }: Camera, left: number): string {
  const moon = `<circle cx="${f(left - wide / 2)}" cy="26" r="6" fill="#f3e6b3"/>`;
  return `<rect x="${f(left - wide)}" width="${f(wide + 0.3)}" height="${h}" fill="#1b3049" fill-opacity="${isWeek ? 0.86 : 1}"/>${wide > MOON_NIGHT ? moon : ''}`;
}
/** A day that is only a rough idea is paler, and more so the further ahead it lies. */
const isRough = (spot: Spot, day: number): boolean => hourAt(spot, noonOf(day))?.rough ?? false;
function haze({ h }: Paper, day: number, left: number, right: number): string {
  const pale = 0.05 * (day - 1);
  return `<rect x="${f(left)}" width="${f(right - left)}" height="${h}" fill="${SKY_LOW}" fill-opacity="${pale.toFixed(2)}"/>`;
}
/** `isStill`: the camera rests, so what is painted now can be kept. */
export function days(paper: Paper, camera: Camera, id: string, isStill: boolean): string {
  const { spot, w } = paper;
  const { first, wide, isWeek, xOf } = camera;
  const detail = wide / dayWidth(w) > 0.5 ? 2 : 0;
  return Array.from({ length: DAYS }, (_, i) => {
    const day = first + i;
    const x = xOf(day);
    const [left, right] = edgesOf(x);
    if (right < -OUT || left > w + OUT) return '';
    const frame = frameOf(paper, day, x, { id: `${id}${day + 1}`, detail });
    return (
      (i > 0 ? night(paper, camera, left) : '') +
      weatherOf(spot, day, frame, isStill) +
      (isWeek && isRough(spot, day) ? haze(paper, day, left, right) : '')
    );
  }).join('');
}
