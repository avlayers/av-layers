/**
 * Marks on the weather. On a day: wind and the values of the current hour. On three days, for each of them: the greatest climb rate, the
 * highest top of the lift, the wind at midday, and a few hours on the ground.
 */
import type { Spot } from '@av/pilot';
import { paintWind, rises, shapes } from '@av/sky';
import { by, clamp, minBy } from '@av/sky/math';
import { placed, words } from '@av/sky/svg';
import { liftStep } from '@av/tokens';
import { assess } from '../../core/assessment.ts';
import { dayText } from '../../core/clock.ts';
import { cursorOver } from '../../core/cursor.ts';
import { format, heightText } from '../../core/format.ts';
import { strainNow } from '../../core/limits.ts';
import { dayHours, MIDDAY } from '../../core/time.ts';
import { momentOf } from '../moment.ts';
import { airOfDay, placeOf } from '../place.ts';
import { ring, timeLine } from '../sheet.ts';
import type { Camera, Shot } from './camera.ts';
import { climbChip, climbRow, coverRow, groundNumber, warmthRow } from './edges.ts';
import { isInLift } from './ladder.ts';
import { hourStep, windHeights, type Paper } from './paper.ts';
import type { Area } from './roofs.ts';

/** The line of the current time, with a gap at every text that it crosses. */
export function lineAt({ h }: Paper, x: number, texts: readonly Area[]): string {
  const crossed = texts.filter(([left, , right]) => x > left && x < right).toSorted(by(([, top]) => top));
  const starts = [0, ...crossed.map(([, , , bottom]) => bottom)];
  return starts.map((from, i) => timeLine(x, crossed[i]?.[1] ?? h, from)).join('');
}
/** The place of the values above the chart: the current time, and the height of the last touch or of the launch. */
export const cursor = ({ spot, y }: Paper, x: number): string => ring(x, y(cursorOver(spot)));

/** Up to this hour the wind is on the right of the time line, later on the left. */
const TURNS_AT = 13.2;
export const sideAt = (hour: number): 1 | -1 => (hour > TURNS_AT ? -1 : 1);
/** Columns this close to the time line are left out, on the free side and on the side with the wind of the hour, px. */
const FREE = { beside: 26, ladder: 70 };
/** The wind of a day, at every hour and height that has room. The first hours have the labels of the isotherms. */
export function dayWinds(paper: Paper, camera: Camera, { day, hour }: Pick<Shot, 'day' | 'hour'>): string {
  const { spot } = paper;
  const x = camera.xOf(day);
  const now = { x: x(hour), side: sideAt(hour), now: momentOf(spot, day * 24 + hour) };
  const isFree = (at: number): boolean => {
    const away = (x(at) - now.x) * now.side;
    return away <= -FREE.beside || away >= FREE.ladder;
  };
  const every = hourStep(x(1) - x(0));
  const hours = dayHours().filter((at, i) => i > 1 && i % every === 0 && isFree(at));
  return paintWind(
    airOfDay(spot, day),
    placeOf(spot),
    { x, y: paper.y, strain: strainNow() },
    {
      hours,
      heights: windHeights(paper),
      half: format().halfFeather,
      hasRoom: (...at) => !isInLift(paper, now, at)
    }
  );
}
/** Clouds and climb rates above the hours of a day, and temperatures below them. */
export function dayRows({ spot, h }: Paper, { xOf }: Camera, day: number): string {
  const about = { airs: airOfDay(spot, day).airs, x: xOf(day) };
  return coverRow(about) + warmthRow(h, about) + climbRow(about);
}

interface Best {
  /** The highest top of the lift, and its hour. */
  readonly hour: number;
  readonly top: number;
  /** The greatest climb rate. */
  readonly climb: number;
}
/** The best lift of a day. */
function bestOf(spot: Spot, day: number): Best | null {
  const lifts = dayHours().flatMap((hour): readonly Best[] => {
    const { top = null, climb = null } = assess(spot, day * 24 + hour).facts ?? {};
    return top !== null && rises(climb) ? [{ hour, top, climb }] : [];
  });
  const highest = minBy(lifts, ({ top }) => -top);
  return highest && { ...highest, climb: Math.max(...lifts.map(({ climb }) => climb)) };
}
/** The hours with a number on three days, and those with wind: on a wide day, px, before and after midday too. */
const HOURS = [9, 12, 15, 18];
const WINDY = { wide: 200, hours: [MIDDAY - 3, MIDDAY, MIDDAY + 3] };
/** In winter a day does not have all of them. */
const inDay = (hours: readonly number[]): readonly number[] => hours.filter(hour => dayHours().includes(hour));
/** Least distance of the wind at midday from the number of the highest top, px. */
const WIND_BESIDE = 16;
/** Baseline of the name of a day, and its distance and that of the climb rate from the edges of the day, px. */
const NAME = { y: 18, beside: 4 };
/** Baseline of the highest top of the lift: above the clouds on it, and below the name of the day, px. */
const topAt = ({ y }: Paper, { top }: Best): number => Math.max(NAME.y + 16, y(top) - 11);
/** The number of the highest top, and its place in the day. */
function topOf(paper: Paper, { within, wide }: Camera, best: Best) {
  const text = heightText(best.top, paper.spot);
  const half = shapes.widthOf(text, 'sm') / 2;
  return { text, half, x: clamp(within(best.hour), half, wide - half), y: topAt(paper, best) };
}
/** Height of a text above its baseline, and the free space around it, px. */
const TEXT = { high: 11, around: 3 };
const areaOf = (left: number, right: number, y: number): Area => [
  left - TEXT.around,
  y - TEXT.high - TEXT.around,
  right + TEXT.around,
  y + TEXT.around
];
/** The areas of the names and of the highest tops of some days. */
export const textsOn = (paper: Paper, camera: Camera, days: readonly number[]): readonly Area[] =>
  days.flatMap(day => {
    const left = camera.leftOf(day);
    const start = left + NAME.beside;
    const name = areaOf(start, start + shapes.widthOf(dayText(day), 'sm'), NAME.y);
    const best = bestOf(paper.spot, day);
    if (!best) return [name];
    const { half, x, y } = topOf(paper, camera, best);
    return [name, areaOf(left + x - half, left + x + half, y)];
  });
function dayBeside(paper: Paper, camera: Camera, day: number): string {
  const { spot, y } = paper;
  const { within, wide } = camera;
  const best = bestOf(spot, day);
  const isFree = (z: number): boolean => !best || Math.abs(y(z) - topAt(paper, best)) > WIND_BESIDE;
  const winds = paintWind(
    airOfDay(spot, day),
    placeOf(spot),
    { x: within, y, strain: strainNow() },
    {
      hours: wide < WINDY.wide ? [MIDDAY] : inDay(WINDY.hours),
      heights: windHeights(paper).filter(isFree),
      half: format().halfFeather
    }
  );
  const name = words('day-name', NAME.beside, NAME.y, dayText(day), { size: 'sm' });
  const hours = inDay(HOURS)
    .map(hour => groundNumber(within(hour), paper.h, String(hour)))
    .join('');
  if (!best) return winds + name + hours;
  const climb = format().climb(best.climb);
  const chip = climbChip(wide - NAME.beside - shapes.widthOf(climb, 'xs') / 2 - 4, climb, best.climb, wide);
  const { text, x, y: base } = topOf(paper, camera, best);
  const look = { size: 'sm', anchor: 'middle', lift: liftStep(best.climb) } as const;
  return winds + name + hours + chip + words('number', x, base, text, look);
}
export const marksOn = (paper: Paper, camera: Camera, days: readonly number[]): string =>
  days.map(day => placed({ x: camera.leftOf(day) }, dayBeside(paper, camera, day))).join('');
