/** Marks on the weather. On a day: wind, airspace and the time line. On the week: for each day the wind and the highest top of the lift. */
import { compact, isFlyable, isWarning, type Spot } from '@av/pilot';
import { paintWind, rises, RULES, shapes, verdictOf, type Wind } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { path, rect, words } from '@av/sky/svg';
import { liftStep, drawnScale } from '@av/tokens';
import { assess } from '../../core/assessment.ts';
import { format, heightText } from '../../core/format.ts';
import { S } from '../../core/state.ts';
import { dayHours, DAYS, offsetOf } from '../../core/time.ts';
import { windBetween, type Moment } from '../moment.ts';
import { airOfDay, dayHeld, placeOf, strainAt } from '../place.ts';
import { GUTTER, timeLine } from '../sheet.ts';
import { dayWidth, type Camera } from './camera.ts';
import { edgesOf, frameOf } from './days.ts';
import { climbChip, climbRow, coverRow, warmthRow } from './edges.ts';
import { ladder } from './ladder.ts';
import { windHeights, type Paper } from './paper.ts';
import { roofs } from './roofs.ts';

interface Now {
  readonly t: number;
  readonly day: number;
  readonly hour: number;
  readonly moment: Moment;
}
/** Least distance between two wind marks, across and up, px. */
const APART = { hours: 30, heights: 30 };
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
  const frame = frameOf(paper, day, x, { id, detail: 'full' });
  const every = Math.ceil(APART.hours / (x(1) - x(0)));
  /* the first ones have the labels of the isotherms */
  const hours = dayHours().filter((_, i) => i > 1 && i % every === 0);
  const air = airOfDay(spot, day);
  const winds = paintWind(air, placeOf(spot), frame, {
    hours: hours.filter(isFree),
    heights: windHeights(paper, APART.heights),
    style: S.map.mark
  });
  const about = { airs: air.airs, x };
  return (
    winds +
    roofs(paper) +
    coverRow(about) +
    warmthRow(paper.h, about) +
    timeLine(x(hour), paper.h) +
    climbRow(about) +
    ladder(paper, { x: x(hour), side, t, now: moment })
  );
}
/** While a day slides in, only the time line is shown, at its final position. */
export const slidingMarks = ({ w, h }: Paper, hour: number): string =>
  timeLine(GUTTER + (offsetOf(hour) * dayWidth(w)) / dayHours().length, h);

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
/** One day of the week: the wind on launch and high above it, and the highest top of the lift. */
function dayInWeek({ spot, scale, y }: Paper, x: (hour: number) => number, day: number): string {
  const high = Math.min(scale.hi - 330, spot.alt + 1100);
  const heights = scale.flat
    ? [{ mark: spot.alt + 300, read: spot.alt + 300 }]
    : [
        { mark: spot.alt, read: spot.alt + RULES.overLaunch },
        { mark: high, read: high }
      ];
  const winds = heights.map(({ mark, read }) => {
    const blow = windBetween(spot, read, day * 24 + MIDDAY);
    return blow ? windMark(spot, x(MIDDAY), y(mark), read, blow) : '';
  });
  const best = bestOf(spot, day);
  if (!best) return winds.join('');
  const text = compact(heightText(best.top, spot));
  const half = shapes.widthOf(text, 'sm') / 2;
  const [left, right] = edgesOf(x);
  const at = clamp(x(best.hour), left + half, right - half);
  const line = numberLine(
    y(best.top),
    heights.map(({ mark }) => y(mark))
  );
  const number = words('number', at, line, text, { size: 'sm', anchor: 'middle', lift: liftStep(best.climb) });
  const climb = climbChip((left + right) / 2, format().climb(best.climb), best.climb, right - left);
  return winds.join('') + number + climb;
}
export function weekMarks(paper: Paper, { first, xOf }: Camera, day: number): string {
  const [left, right] = edgesOf(xOf(day));
  const frame = rect('open-day', { x: left - 1, y: 1, width: right - left + 2, height: paper.h - 2, round: 5 });
  const shown = Array.from({ length: DAYS }, (_, i) => first + i).filter(one => dayHeld(paper.spot, one));
  const covers = shown.map(one => coverRow({ airs: airOfDay(paper.spot, one).airs, x: xOf(one) }));
  return covers.join('') + shown.map(one => dayInWeek(paper, xOf(one), one)).join('') + frame;
}
export const weekLine = ({ h }: Paper, x: number): string => path('time-line', `M${f(x)} 0V${h}`);
