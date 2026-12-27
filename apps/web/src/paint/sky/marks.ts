/**
 * Marks on the weather. On a day: wind, airspace and the values of the current hour. On three days, for each of them: the greatest climb rate,
 * the highest top of the lift, the wind at midday, and a few hours on the ground.
 */
import { compact, isFlyable, type Spot } from '@av/pilot';
import { paintWind, rises, shapes } from '@av/sky';
import { clamp, minBy } from '@av/sky/math';
import { circle, words } from '@av/sky/svg';
import { liftStep } from '@av/tokens';
import { assess } from '../../core/assessment.ts';
import { dayLabel } from '../../core/clock.ts';
import { cursorOver } from '../../core/cursor.ts';
import { format, heightText } from '../../core/format.ts';
import { dayHours, DAYS } from '../../core/time.ts';
import type { Moment } from '../moment.ts';
import { airOfDay, placeOf } from '../place.ts';
import { timeLine } from '../sheet.ts';
import type { Camera } from './camera.ts';
import { edgesOf, frameOf } from './days.ts';
import { climbChip, climbRow, coverRow, groundNumber, warmthRow } from './edges.ts';
import { ladder } from './ladder.ts';
import { hourStep, windHeights, type Paper } from './paper.ts';
import { roofs } from './roofs.ts';

export interface Now {
  readonly t: number;
  readonly day: number;
  readonly hour: number;
  readonly moment: Moment;
}
/** The line of the current time. */
export const lineAt = ({ h }: Paper, x: number): string => timeLine(x, h);
/** The place of the values above the chart: the current time, and the height of the last touch or of the launch. */
export const cursor = ({ spot, y }: Paper, x: number): string =>
  circle('cursor', x, y(cursorOver(spot) ?? spot.alt), 5);

/** The wind at every hour and height that has room. The first hours have the labels of the isotherms. */
function windsOf(paper: Paper, camera: Camera, id: string, day: number, isFree: (hour: number) => boolean): string {
  const { spot } = paper;
  const x = camera.xOf(day);
  const every = hourStep(x(1) - x(0));
  const hours = dayHours().filter((hour, i) => i > 1 && i % every === 0 && isFree(hour));
  return paintWind(airOfDay(spot, day), placeOf(spot), frameOf(paper, day, x, { id, detail: 'full' }), {
    hours,
    heights: windHeights(paper)
  });
}
/** Up to this hour the wind is on the right of the time line, later on the left. */
const TURNS_AT = 13.2;
/** Columns this close to the time line are left out, on the free side and on the side with the wind of the hour, px. */
const FREE = { beside: 26, ladder: 70 };
export function dayMarks(paper: Paper, camera: Camera, id: string, { t, day, hour, moment }: Now): string {
  const { spot } = paper;
  const x = camera.xOf(day);
  const side = hour > TURNS_AT ? -1 : 1;
  const isFree = (at: number): boolean => {
    const away = (x(at) - x(hour)) * side;
    return away <= -FREE.beside || away >= FREE.ladder;
  };
  const about = { airs: airOfDay(spot, day).airs, x };
  return (
    windsOf(paper, camera, id, day, isFree) +
    roofs(paper) +
    coverRow(about) +
    warmthRow(paper.h, about) +
    climbRow(about) +
    ladder(paper, { x: x(hour), side, t, now: moment })
  );
}

interface Best {
  /** The highest top of the lift, and its hour. */
  readonly hour: number;
  readonly top: number;
  /** The greatest climb rate. */
  readonly climb: number;
}
/** The best lift of a day in the hours that can be flown, or on a day without such an hour in all of them. */
function bestOf(spot: Spot, day: number): Best | null {
  const lifts = dayHours().flatMap(hour => {
    const { call, facts } = assess(spot, day * 24 + hour);
    const { top = null, climb = null } = facts ?? {};
    return top !== null && rises(climb) ? [{ hour, top, climb, isUsable: isFlyable(call.verdict) }] : [];
  });
  const usable = lifts.filter(({ isUsable }) => isUsable);
  const own = usable.length ? usable : lifts;
  const highest = minBy(own, ({ top }) => -top);
  return highest && { ...highest, climb: Math.max(...own.map(({ climb }) => climb)) };
}
/** The hours with a number on three days. */
const HOURS = [9, 12, 15, 18];
/** The hour of the wind on three days, and the least distance of its marks from the number, px. */
const MIDDAY = 13;
const WIND_BESIDE = 16;
/** Baseline of the name of a day, and its distance and that of the climb rate from the edges of the day, px. */
const NAME = { y: 15, beside: 4 };
/** Baseline of the highest top of the lift: above the clouds on it, and below the name of the day, px. */
const topAt = ({ y }: Paper, { top }: Best): number => Math.max(NAME.y + 16, y(top) - 11);
function topNumber(paper: Paper, x: (hour: number) => number, best: Best): string {
  const text = compact(heightText(best.top, paper.spot));
  const half = shapes.widthOf(text, 'sm') / 2;
  const [left, right] = edgesOf(x);
  const at = clamp(x(best.hour), left + half, right - half);
  const look = { size: 'sm', anchor: 'middle', lift: liftStep(best.climb) } as const;
  return words('number', at, topAt(paper, best), text, look);
}
function dayBeside(paper: Paper, camera: Camera, id: string, day: number): string {
  const { spot, y } = paper;
  const x = camera.xOf(day);
  const [left, right] = edgesOf(x);
  const { short, number } = dayLabel(day);
  const best = bestOf(spot, day);
  const isFree = (z: number): boolean => !best || Math.abs(y(z) - topAt(paper, best)) > WIND_BESIDE;
  const winds = paintWind(airOfDay(spot, day), placeOf(spot), frameOf(paper, day, x, { id, detail: 'days' }), {
    hours: [MIDDAY],
    heights: windHeights(paper).filter(isFree)
  });
  const name = words('day-name', left + NAME.beside, NAME.y, `${short} ${number}`, { size: 'sm' });
  const hours = HOURS.map(hour => groundNumber(x(hour), paper.h, String(hour))).join('');
  if (!best) return winds + name + hours;
  const climb = format().climb(best.climb);
  const chip = climbChip(right - NAME.beside - shapes.widthOf(climb, 'xs') / 2 - 4, climb, best.climb, right - left);
  return winds + name + hours + chip + topNumber(paper, x, best);
}
/** Days of which the middle is on the sheet. */
const daysOn = ({ w }: Paper, { first, xOf }: Camera): readonly number[] =>
  Array.from({ length: DAYS }, (_, i) => first + i).filter(day => {
    const middle = xOf(day)(MIDDAY);
    return middle > 0 && middle < w;
  });
export const daysMarks = (paper: Paper, camera: Camera, id: string): string =>
  daysOn(paper, camera)
    .map(day => dayBeside(paper, camera, `${id}${day}`, day))
    .join('');
