/**
 * Marks on the weather. On a day: wind and the values of the current hour. On three days, for each of them: the greatest climb rate, the
 * highest top of the lift, the wind at midday, and a few hours on the ground.
 */
import { paintWind, shapes } from '@av/sky';
import type { Rough } from '@av/air';
import { by, clamp, minBy } from '@av/air/math';
import { placed, words } from '@av/sky/svg';
import type { Camera, Shot } from './camera.ts';
import { CHIP, climbChip, climbRow, coverRow, GROUND_ROW, groundNumber, warmthRow } from './edges.ts';
import { isInLift } from './ladder.ts';
import { momentOf } from './moment.ts';
import { hourStep, windHeights, type Paper } from './paper.ts';
import type { Area } from './roofs.ts';
import { ring, timeLine } from './parts.ts';
import { MIDDAY } from '@av/feed';
import { climbText } from './texts.ts';
import { heightText, type View } from './view.ts';

/** The line of the current time down to the numbers on the ground, with a gap at every text that it crosses. */
export function lineAt({ h }: Paper, x: number, texts: readonly Area[]): string {
  const crossed = texts.filter(([left, , right]) => x > left && x < right).toSorted(by(([, top]) => top));
  const starts = [0, ...crossed.map(([, , , bottom]) => bottom)];
  return starts.map((from, i) => timeLine(x, crossed[i]?.[1] ?? h - GROUND_ROW, from)).join('');
}
/** The place of the values above the chart: the current time, and their height. */
export const cursor = ({ y, hits }: Paper, x: number, z: number): string => ring(x, y(z), hits);

/** Up to this hour the wind is on the right of the time line, later on the left. */
const TURNS_AT = 13.2;
export const sideAt = (hour: number): 1 | -1 => (hour > TURNS_AT ? -1 : 1);
/** Columns this close to the time line are left out, on the free side and on the side with the wind of the hour, px. */
const FREE = { beside: 26, ladder: 70 };
/** The wind of a day, at every hour and height that has room. The first hours have the labels of the isotherms. */
export function dayWinds(paper: Paper, camera: Camera, { day, hour }: Pick<Shot, 'day' | 'hour'>): string {
  const { view } = paper;
  const x = camera.xOf(day);
  const now = { x: x(hour), side: sideAt(hour), now: momentOf(view, day * 24 + hour) };
  const isFree = (at: number): boolean => {
    const away = (x(at) - now.x) * now.side;
    return away <= -FREE.beside || away >= FREE.ladder;
  };
  const every = hourStep(x(1) - x(0));
  const hours = view.hours.filter((at, i) => i > 1 && i % every === 0 && isFree(at));
  return paintWind(
    view.airOn(day),
    view.place,
    { x, y: paper.y, strain: view.strain },
    {
      hours,
      heights: windHeights(paper),
      half: view.format.halfFeather,
      hasRoom: (...at) => !isInLift(paper, now, at)
    }
  );
}
/** Clouds and climb rates above the hours of a day, and temperatures below them. */
export function dayRows({ view, spot, h }: Paper, { xOf }: Camera, { day, hour }: Pick<Shot, 'day' | 'hour'>): string {
  const about = { airs: view.airOn(day).airs, x: xOf(day), now: hour };
  return coverRow(about) + warmthRow(view.format, h, spot.alt, about) + climbRow(view.format, about);
}

interface Best {
  /** The highest top of the lift, and its hour. */
  readonly hour: number;
  readonly top: number;
  /** The greatest climb rate. */
  readonly climb: number;
  readonly rough: Rough | null;
}
/** The best lift of a day. */
function bestOf({ hours, factsAt }: View, day: number): Best | null {
  const lifts = hours.flatMap((hour): readonly Best[] => {
    const facts = factsAt(day * 24 + hour);
    if (!facts || facts.top === null || !facts.climb) return [];
    return [{ hour, top: facts.top, climb: facts.climb, rough: facts.hour.rough }];
  });
  const highest = minBy(lifts, ({ top }) => -top);
  return highest && { ...highest, climb: Math.max(...lifts.map(({ climb }) => climb)) };
}
/** The hours with a number where three hours have no room for one, and the least space between two numbers, px. */
const FEW = { hours: [9, 15], gap: 6 };
/** The hours with a number on three days, and those with wind: on a wide day, px, before and after midday too. */
const HOURS = [9, 12, 15, 18];
const WINDY = { wide: 200, hours: [MIDDAY - 3, MIDDAY, MIDDAY + 3] };
/** In winter a day does not have all of them. */
const inDay = ({ hours }: View, some: readonly number[]): readonly number[] =>
  some.filter(hour => hours.includes(hour));
/** Least distance of the wind at midday from the number of the highest top, px. */
const WIND_BESIDE = 16;
/** Baseline of the name of a day, and its distance and that of the climb rate from the edges of the day, px. */
const NAME = { y: 18, beside: 4 };
/** Baseline of the highest top of the lift: above the clouds on it, and below the name of the day, px. */
const topAt = ({ y }: Paper, { top }: Best): number => Math.max(NAME.y + 16, y(top) - 11);
/** The number of the highest top, and its place in the day. */
function topOf(paper: Paper, { within, wide }: Camera, best: Best) {
  const text = heightText(paper.view, best.top, best);
  const half = shapes.widthOf(text, 'sm') / 2;
  return { text, half, x: clamp(within(best.hour), half, wide - half), y: topAt(paper, best) };
}
/** The greatest climb rate in the corner of the day. */
function chipOf({ view }: Paper, { wide }: Camera, best: Best) {
  const climb = climbText(view.format, best.climb, best);
  const half = shapes.widthOf(climb, 'xs') / 2 + CHIP.beside;
  return { climb, half, x: wide - NAME.beside - half - 1 };
}
/** Height of a text above its baseline, and the free space around it, px. */
const TEXT = { high: 11, around: 3 };
const areaOf = (left: number, right: number, y: number): Area => [
  left - TEXT.around,
  y - TEXT.high - TEXT.around,
  right + TEXT.around,
  y + TEXT.around
];
/** The name of a day, with its mark where both fit before the climb rate, the mark alone where only it does. */
function nameOf(paper: Paper, camera: Camera, day: number, best: Best | null): string {
  const name = paper.view.dayText(day);
  const mark = paper.view.dayMark?.(day);
  const chip = best && chipOf(paper, camera, best);
  const room = (chip ? chip.x - chip.half : camera.wide) - 2 * NAME.beside;
  return (mark && [`${name} · ${mark}`, mark].find(text => shapes.widthOf(text, 'sm') <= room)) || name;
}
/** The areas of the names and of the highest tops of some days. */
export const textsOn = (paper: Paper, camera: Camera, days: readonly number[]): readonly Area[] =>
  days.flatMap(day => {
    const left = camera.leftOf(day);
    const start = left + NAME.beside;
    const best = bestOf(paper.view, day);
    const name = areaOf(start, start + shapes.widthOf(nameOf(paper, camera, day, best), 'sm'), NAME.y);
    if (!best) return [name];
    const { half, x, y } = topOf(paper, camera, best);
    const chip = chipOf(paper, camera, best);
    const top = areaOf(left + x - half, left + x + half, y);
    return [name, top, [left + chip.x - chip.half, 0, left + chip.x + chip.half, CHIP.y + CHIP.height + 1]];
  });
function dayBeside(paper: Paper, camera: Camera, day: number): string {
  const { view, y } = paper;
  const { within, wide } = camera;
  const best = bestOf(view, day);
  const isFree = (z: number): boolean => !best || Math.abs(y(z) - topAt(paper, best)) > WIND_BESIDE;
  const winds = paintWind(
    view.airOn(day),
    view.place,
    { x: within, y, strain: view.strain },
    {
      hours: wide < WINDY.wide ? [MIDDAY] : inDay(view, WINDY.hours),
      heights: windHeights(paper).filter(isFree),
      half: view.format.halfFeather
    }
  );
  const name = words('day-name', NAME.beside, NAME.y, nameOf(paper, camera, day, best), { size: 'sm' });
  const half = shapes.widthOf('12', 'xs') / 2;
  const isNarrow = within(3) - within(0) < 2 * half + FEW.gap;
  const hours = inDay(view, isNarrow ? FEW.hours : HOURS)
    .filter(hour => within(hour) + half <= wide)
    .map(hour => groundNumber(within(hour), paper.h, String(hour)))
    .join('');
  if (!best) return winds + name + hours;
  const { climb, x: chipX } = chipOf(paper, camera, best);
  const chip = climbChip(chipX, climb, best.climb, wide);
  const { text, x, y: base } = topOf(paper, camera, best);
  return winds + name + hours + chip + words('number', x, base, text, { size: 'sm', anchor: 'middle' });
}
export const marksOn = (paper: Paper, camera: Camera, days: readonly number[]): string =>
  days.map(day => placed({ x: camera.leftOf(day) }, dayBeside(paper, camera, day))).join('');
