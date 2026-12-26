/**
 * The hours of a route on the time bar: the verdict and the mean lift of a start at each hour. A day takes a noticeable time to calculate,
 * so the open day comes first, the others follow one by one, and none is calculated while the line is dragged.
 */
import { LOADING, ready, type Reading } from '@av/feed';
import { Cache } from '@av/sky/cache';
import { barFrom, NO_BAR, noBars, skyIn, tallFor, type Bar, type Bars } from '../core/bar.ts';
import { provideBars } from '../core/bars.ts';
import { clockNow } from '../core/clock.ts';
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';
import { dayHours, dayOf, firstHour, lastHour } from '../core/time.ts';
import { awaited, flight, flightKey } from './flight.ts';

function barAt(start: number): Bar {
  const flown = flight(S.route.points, start);
  if (!flown) return NO_BAR;
  const depths = flown.stretches.map(({ ground, top }) => Math.max(0, (top ?? 0) - (ground ?? 0)));
  const room = depths.reduce((sum, one) => sum + one, 0) / depths.length;
  return barFrom(flown, tallFor(room), skyIn(flown.stretches[0]!.air?.hour ?? null));
}

const days = new Cache<string, Bars>(40);
/** The last bars of each date with the same hours, shown until new ones are ready. */
const shown = new Map<string, Bars>();
const dateOf = (day: number): string => [clockNow().date(day), firstHour(), lastHour()].join();
/** Days to calculate, by key. */
const waiting = new Map<string, number>();
const keyOf = (day: number): string => `${flightKey(S.route.points, S.route.speed)}|${day}`;
function make(day: number): Bars {
  const bars = dayHours().map(hour => barAt(day * 24 + hour));
  shown.set(dateOf(day), bars);
  return days.put(keyOf(day), bars);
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
  return ready(shown.get(dateOf(day)) ?? noBars());
}
provideBars('route', { bars: barsOn, now: () => barAt(S.t), has: () => S.route.points.length > 1 });
/** For a new line, whose hours have nothing to do with the last ones. */
export function forgetDays(): void {
  shown.clear();
  waiting.clear();
}
