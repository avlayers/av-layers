/**
 * The bar of time over a route: each hour is a start, and a hill where the whole flight from it stays clean, as high as its lift.
 * Flying a line fifteen times takes a moment, so days are worked out one after another, the one on the screen first, and not at all while
 * a finger pulls the line.
 */
import { LOADING, ready, type Reading } from '@av/feed';
import { ROUTE_REASONS } from '@av/pilot';
import { NO_BAR, NO_BARS, tallFor, wetOf, type Bar, type Bars } from '../core/bar.ts';
import { OUTLOOK, ownHours } from '../core/bars.ts';
import { render } from '../core/run.ts';
import { S } from '../core/state.ts';
import { dayOf, HOURS } from '../core/time.ts';
import { feedVersion, limitsKey } from '../core/world.ts';
import { awaited, flight, lineKey } from './flight.ts';

function barFrom(start: number): Bar {
  const flown = flight(S.route.points, start);
  if (!flown || flown.verdict === 'unknown') return NO_BAR;
  const { stretches, verdict, reason } = flown;
  const rooms = stretches.map(({ ground, top }) => (ground === null || top === null ? 0 : Math.max(0, top - ground)));
  const room = rooms.reduce((sum, one) => sum + one, 0) / rooms.length;
  return {
    verdict,
    soft: flown.soft || dayOf(start) >= OUTLOOK,
    height: verdict === 'no' ? 0 : tallFor(room),
    sky: wetOf(stretches[0]!.air?.hour ?? null),
    sign: reason && verdict !== 'ok' ? ROUTE_REASONS[reason].icon : null,
    name: reason ? ROUTE_REASONS[reason].name : ''
  };
}

let isPulling = false;
export const setPulling = (is: boolean): void => {
  isPulling = is;
};
const MOST_DAYS = 80;
const days = new Map<string, Bars>();
/** The last bars of each day: they stand while new ones are worked out. */
const shown = new Map<number, Bars>();
/** Days that wait for their turn, by key. */
const waiting = new Map<string, number>();
const keyOf = (day: number): string => {
  const { points, speed, overGround } = S.route;
  return [lineKey(points), speed, overGround, S.model, limitsKey(), feedVersion(), day].join('|');
};
function make(day: number): Bars {
  const bars = HOURS.map(hour => barFrom(day * 24 + hour));
  if (days.size > MOST_DAYS) days.clear();
  days.set(keyOf(day), bars);
  shown.set(day, bars);
  return bars;
}
/** Before the first of them: the open day is on the screen by then, ms. */
const PAUSE_MS = 30;
let timer: ReturnType<typeof setTimeout> | null = null;
function workIn(ms: number): void {
  timer ??= setTimeout(work, ms);
}
/** One day, then a pause for the finger, then the next. A day whose line has changed meanwhile is left out. */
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
  const held = days.get(key);
  if (held) return ready(held);
  const { points } = S.route;
  if (!flight(points, S.t)) return awaited(points) ?? LOADING;
  if (!isPulling && day === dayOf(S.t)) return ready(make(day));
  if (!isPulling) {
    waiting.set(key, day);
    workIn(PAUSE_MS);
  }
  return ready(shown.get(day) ?? NO_BARS);
}
ownHours('route', barsOn, () => S.route.points.length > 1);
/** A new line: bars of the old one say nothing about it. */
export function forgetDays(): void {
  shown.clear();
  waiting.clear();
}
