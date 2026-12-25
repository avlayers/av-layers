/**
 * The hours of a route on the time bar: the verdict and the mean lift of a start at each hour. A day takes a noticeable time to calculate,
 * so the open day comes first, the others follow one by one, and none is calculated while the line is dragged.
 */
import { LOADING, ready, type Reading } from '@av/feed';
import { barFrom, NO_BAR, NO_BARS, skyIn, tallFor, type Bar, type Bars } from '../core/bar.ts';
import { provideBars } from '../core/bars.ts';
import { dataVersion } from '../core/feed.ts';
import { render } from '../core/frames.ts';
import { limitsKey } from '../core/limits.ts';
import { S } from '../core/state.ts';
import { dayOf, HOURS } from '../core/time.ts';
import { awaited, flight, lineKey } from './flight.ts';

function barAt(start: number): Bar {
  const flown = flight(S.route.points, start);
  if (!flown) return NO_BAR;
  const depths = flown.stretches.map(({ ground, top }) => Math.max(0, (top ?? 0) - (ground ?? 0)));
  const room = depths.reduce((sum, one) => sum + one, 0) / depths.length;
  return barFrom(flown, tallFor(room), skyIn(flown.stretches[0]!.air?.hour ?? null));
}

const MAX_DAYS = 80;
const days = new Map<string, Bars>();
/** The last bars of each day, shown until new ones are ready. */
const shown = new Map<number, Bars>();
/** Days to calculate, by key. */
const waiting = new Map<string, number>();
const keyOf = (day: number): string => {
  const { points, speed, overGround } = S.route;
  return [lineKey(points), speed, overGround, S.model, limitsKey(), dataVersion(), day].join('|');
};
function make(day: number): Bars {
  const bars = HOURS.map(hour => barAt(day * 24 + hour));
  if (days.size > MAX_DAYS) days.clear();
  days.set(keyOf(day), bars);
  shown.set(day, bars);
  return bars;
}
/** Pause before the other days, so that the open day is on the screen first, ms. */
const PAUSE_MS = 30;
let timer: ReturnType<typeof setTimeout> | null = null;
function workIn(ms: number): void {
  timer ??= setTimeout(work, ms);
}
/** Calculates one day per task, so touches are handled between them. Days of an earlier line are skipped. */
function work(): void {
  timer = null;
  const [next] = waiting;
  if (!next) {
    render();
    return;
  }
  const [key, day] = next;
  waiting.delete(key);
  if (key === keyOf(day)) make(day);
  workIn(0);
}
function barsOn(day: number): Reading<Bars> {
  const key = keyOf(day);
  const cached = days.get(key);
  if (cached) return ready(cached);
  const { points } = S.route;
  if (!flight(points, S.t)) return awaited(points) ?? LOADING;
  const { isDragged } = S.route;
  if (!isDragged && day === dayOf(S.t)) return ready(make(day));
  if (!isDragged) {
    waiting.set(key, day);
    workIn(PAUSE_MS);
  }
  return ready(shown.get(day) ?? NO_BARS);
}
provideBars('route', barsOn, () => S.route.points.length > 1);
/** For a new line, whose hours have nothing to do with the last ones. */
export function forgetDays(): void {
  shown.clear();
  waiting.clear();
}
