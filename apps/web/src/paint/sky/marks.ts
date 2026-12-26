/**
 * Marks on the weather. On a day: wind, airspace and the values of the current hour. On three days: the wind and the top of the lift. On the
 * week: for each day the wind at noon and the highest top of the lift.
 */
import { compact, isFlyable, isWarning, type Spot } from '@av/pilot';
import { paintWind, rises, RULES, shapes, verdictOf, type Wind } from '@av/sky';
import { clamp } from '@av/sky/math';
import { circle, rect, words } from '@av/sky/svg';
import { liftStep, drawnScale } from '@av/tokens';
import { assess } from '../../core/assessment.ts';
import { dayLabel } from '../../core/clock.ts';
import { cursorOver } from '../../core/cursor.ts';
import { format, heightText } from '../../core/format.ts';
import { S } from '../../core/state.ts';
import { dayHours, DAYS } from '../../core/time.ts';
import { windBetween, type Moment } from '../moment.ts';
import { airOfDay, dayHeld, placeOf, strainAt } from '../place.ts';
import { timeLine } from '../sheet.ts';
import type { Camera } from './camera.ts';
import { edgesOf, frameOf } from './days.ts';
import { climbChip, climbRow, coverRow, warmthRow } from './edges.ts';
import { ladder } from './ladder.ts';
import { windHeights, type Paper } from './paper.ts';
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

/** Least distance between two wind marks, across and up, px. */
const APART = { hours: 30, heights: 30 };
/** The wind at every hour and height that has room. The first hours have the labels of the isotherms. */
function windsOf(paper: Paper, camera: Camera, id: string, day: number, isFree: (hour: number) => boolean): string {
  const { spot } = paper;
  const x = camera.xOf(day);
  const every = Math.ceil(APART.hours / (x(1) - x(0)));
  const hours = dayHours().filter((hour, i) => i > 1 && i % every === 0 && isFree(hour));
  return paintWind(airOfDay(spot, day), placeOf(spot), frameOf(paper, day, x, { id, detail: 'full' }), {
    hours,
    heights: windHeights(paper, APART.heights),
    style: S.map.mark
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

const WEEK_BARB = 18;
function windMark(spot: Spot, x: number, y: number, z: number, blow: Wind): string {
  const verdict = verdictOf(strainAt(spot)(z, blow.speed));
  const look = { halo: true, verdict: isWarning(verdict) && verdict, size: WEEK_BARB, south: spot.lat < 0 };
  return shapes.windMark(S.map.mark, x, y, blow, look);
}

interface Best {
  readonly hour: number;
  readonly top: number;
  readonly climb: number;
}
/** The highest top of the lift in an hour that can be flown. */
function bestOf(spot: Spot, day: number): Best | null {
  let best: Best | null = null;
  for (const hour of dayHours()) {
    const { call, facts } = assess(spot, day * 24 + hour);
    if (!isFlyable(call.verdict) || !facts || facts.top === null) continue;
    const { top, climb } = facts;
    if (rises(climb) && top > (best?.top ?? 0)) best = { hour, top, climb };
  }
  return best;
}
/** The hour of the wind in the week. */
const MIDDAY = 13;
/** Height of the number, and its distance from a wind mark, px. */
const NUMBER = drawnScale.sm;
const CLEAR = 9;
/** Baseline of the number: just above the top of the lift, or above a wind mark there. */
function numberLine(top: number, marks: readonly number[]): number {
  const line = top - 7;
  const mark = marks.find(at => line > at - CLEAR && line - NUMBER < at + CLEAR);
  return Math.max(NUMBER, mark === undefined ? line : mark - CLEAR);
}
/** The highest top of the lift of a day, above the hour that has it. */
function topNumber({ spot, y }: Paper, x: (hour: number) => number, best: Best, winds: readonly number[] = []): string {
  const text = compact(heightText(best.top, spot));
  const half = shapes.widthOf(text, 'sm') / 2;
  const [left, right] = edgesOf(x);
  const at = clamp(x(best.hour), left + half, right - half);
  const look = { size: 'sm', anchor: 'middle', lift: liftStep(best.climb) } as const;
  return words('number', at, numberLine(y(best.top), winds), text, look);
}
/** Days of which the middle is on the sheet. */
const daysOn = ({ w }: Paper, { first, xOf }: Camera): readonly number[] =>
  Array.from({ length: DAYS }, (_, i) => first + i).filter(day => {
    const middle = xOf(day)(MIDDAY);
    return middle > 0 && middle < w;
  });
/** Baseline of the name of a day, px. */
const NAME_Y = 40;
export function daysMarks(paper: Paper, camera: Camera, id: string): string {
  const { spot, h } = paper;
  const marks = daysOn(paper, camera).map(day => {
    const x = camera.xOf(day);
    const { short, number } = dayLabel(day);
    const about = { airs: airOfDay(spot, day).airs, x };
    const best = bestOf(spot, day);
    return (
      windsOf(paper, camera, `${id}${day}`, day, () => true) +
      coverRow(about) +
      warmthRow(h, about) +
      climbRow(about) +
      words('day-name', edgesOf(x)[0] + 4, NAME_Y, `${short} ${number}`, { size: 'xs' }) +
      (best ? topNumber(paper, x, best) : '')
    );
  });
  return marks.join('') + roofs(paper);
}
/** One day of the week: the wind on launch and high above it, and the highest top of the lift. */
function dayInWeek(paper: Paper, x: (hour: number) => number, day: number): string {
  const { spot, scale, y } = paper;
  const high = Math.min(scale.hi - 330, spot.alt + 1100);
  const heights = scale.flat
    ? [{ mark: spot.alt + 300, read: spot.alt + 300 }]
    : [
        { mark: spot.alt, read: spot.alt + RULES.overLaunch },
        { mark: high, read: high }
      ];
  const blows = heights.map(({ mark, read }) => {
    const blow = windBetween(spot, read, day * 24 + MIDDAY);
    return blow ? windMark(spot, x(MIDDAY), y(mark), read, blow) : '';
  });
  const best = bestOf(spot, day);
  if (!best) return blows.join('');
  const [left, right] = edgesOf(x);
  const marks = heights.map(({ mark }) => y(mark));
  const chip = climbChip((left + right) / 2, format().climb(best.climb), best.climb, right - left);
  return blows.join('') + topNumber(paper, x, best, marks) + chip;
}
export function weekMarks(paper: Paper, camera: Camera, day: number): string {
  const { xOf } = camera;
  const [left, right] = edgesOf(xOf(day));
  const frame = rect('open-day', { x: left - 1, y: 1, width: right - left + 2, height: paper.h - 2, round: 5 });
  const shown = daysOn(paper, camera).filter(one => dayHeld(paper.spot, one));
  const covers = shown.map(one => coverRow({ airs: airOfDay(paper.spot, one).airs, x: xOf(one) }));
  return covers.join('') + shown.map(one => dayInWeek(paper, xOf(one), one)).join('') + frame;
}
