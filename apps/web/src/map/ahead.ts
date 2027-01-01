/**
 * Loads hours of the map in advance, so that time moves through them at once: the next and previous hours, the same hour on other days, nearest
 * first and on the side time was last moved to first. One or two hours load at a time, after everything on the screen, in the memory that the
 * screen leaves. A failure ends it until the map or the hour changes.
 */
import { hasFailed, valueOf, type Reading } from '@av/feed';
import {
  barHour,
  dayOf,
  firstHour,
  isMapMoving,
  isMeteredLink,
  isSavingData,
  lastHour,
  render,
  S,
  shownLayer,
  viewBox,
  viewFeed,
  weekDays
} from '@av/state';
import { heightKey, xcKey } from './fields.ts';
import { isLoading, isScreenLoading, readMap } from './loading.ts';
import { drawnOverlays } from './overlays.ts';
import { mapHour } from './tools.ts';

type Step = 1 | -1;
/** Beyond the ends of a day it is the last hour of the previous day or the first of the next, and null beyond those of the time bar. */
export function nextHour(t: number, step: Step): number | null {
  const hour = barHour(t) + step;
  const day = dayOf(t);
  if (hour >= firstHour() && hour <= lastHour()) return day * 24 + hour;
  const beside = day + step;
  if (!weekDays(day).includes(beside)) return null;
  return beside * 24 + (step > 0 ? firstHour() : lastHour());
}
/** Hours that load, at most, on each side and days. An hour whose data are in memory does not count, up to twice as many hours. */
interface Reach {
  readonly forward: number;
  readonly back: number;
  readonly days: number;
}
export const FREE_REACH: Reach = { forward: 6, back: 3, days: 6 };
/** On a link that can cost data. */
const METERED_REACH: Reach = { forward: 2, back: 1, days: 1 };
/** Hours that load at once, beyond the next one. */
const AT_ONCE = { free: 2, metered: 1 };
/** Time and the map are still this long before more than the next hour loads, ms. */
export const SETTLE_MS = 300;
type Queue = keyof Reach;

/** The hours to load, nearest first, taking turns: forward, back, the same hour on another day. */
export function hoursAround(t: number, step: Step, days: number): readonly (readonly [Queue, number])[] {
  const chain = (to: Step): number[] => {
    const hours: number[] = [];
    for (let h = nextHour(t, to); h !== null && hours.length < 24; h = nextHour(h, to)) hours.push(h);
    return hours;
  };
  const day = dayOf(t);
  const onBar = weekDays(day);
  const others = [step, -step].flatMap(side =>
    Array.from({ length: days }, (_, i) => day + side * (i + 1)).filter(other => onBar.includes(other))
  );
  const queues: Readonly<Record<Queue, readonly number[]>> = {
    forward: chain(step),
    back: chain(step === 1 ? -1 : 1),
    days: others.slice(0, days).map(other => other * 24 + barHour(t))
  };
  const order: [Queue, number][] = [];
  for (let i = 0; i < 24; i++)
    for (const queue of ['forward', 'back', 'days'] as const) {
      const h = queues[queue][i];
      if (h !== undefined) order.push([queue, h]);
    }
  return order;
}

let before = NaN;
let step: Step = 1;
/** The map and the layers that load ahead, and the hour they are around. */
let view = '';
let hour = NaN;
/** What the screen shows at that hour: other values come from another run. */
let shown: readonly unknown[] = [];
let pass = 0;
let changedAt = -Infinity;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
/** Hours of this pass that are complete, that had to load, that are loading. */
const done = new Set<number>();
const loaded = new Set<number>();
let inFlight: readonly number[] = [];
let hasEnded = false;
/** Hours loaded ahead that were removed since, as last seen. */
let lost = { any: 0, room: 0 };
/** Share of the reach in use: it halves each time the screen needs the memory, and grows back after a pass that loses nothing. */
let share = 1;
let grownIn = 0;

const sameValues = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((value, i) => value === b[i]);
const readAhead = (t: number): readonly Reading<unknown>[] => viewFeed().ahead(() => readMap(t), pass);

/** Runs in every frame of the map. Begins after everything on the screen has loaded, and not after a failure. */
export function lookAhead(): void {
  const t = mapHour();
  if (t !== before) {
    step = t < before ? -1 : 1;
    before = t;
  }
  if (isSavingData() || isMapMoving()) return;
  const layer = shownLayer();
  const wanted = [...viewBox(), S.model, layer, layer === 'xc' ? xcKey() : '', heightKey(), ...drawnOverlays()].join();
  const screen = readMap();
  const isComplete = !isScreenLoading() && !screen.some(hasFailed);
  const values = isComplete ? screen.map(valueOf) : shown;
  if (wanted !== view || t !== hour || !sameValues(values, shown)) {
    const hourOnly = wanted === view && sameValues(values, shown);
    const keep = hourOnly ? inFlight : [];
    [view, hour, shown] = [wanted, t, values];
    pass++;
    changedAt = performance.now();
    done.clear();
    loaded.clear();
    hasEnded = false;
    clearTimeout(settleTimer);
    /* a moving map draws again on its own */
    settleTimer = setTimeout(() => isMapMoving() || render(), SETTLE_MS);
    /* what still loads for the hours around this one goes on */
    const around = new Set(hoursAround(t, step, FREE_REACH.days).map(([, h]) => h));
    inFlight = keep.filter(h => around.has(h));
    for (const h of inFlight) loaded.add(h);
  }
  const now = viewFeed().aheadLost;
  if (now.room !== lost.room) share = Math.max(share / 2, 1 / FREE_REACH.forward);
  if (now.any !== lost.any) done.clear();
  lost = now;
  if (!isComplete) {
    viewFeed().ahead(() => inFlight.forEach(readMap), pass);
    return;
  }
  if (!hasEnded) walk(t, performance.now() - changedAt >= SETTLE_MS);
}
function walk(t: number, isSettled: boolean): void {
  const isMetered = isMeteredLink();
  const reach = isMetered ? METERED_REACH : FREE_REACH;
  const most = isMetered ? AT_ONCE.metered : AT_ONCE.free;
  const used: Record<Queue, number> = { forward: 0, back: 0, days: 0 };
  const seen: Record<Queue, number> = { forward: 0, back: 0, days: 0 };
  const loading: number[] = [];
  let isFirst = true;
  for (const [queue, h] of hoursAround(t, step, reach.days)) {
    const limit = Math.floor(reach[queue] * share) || Number(queue === 'forward');
    if (used[queue] >= limit || seen[queue]++ >= 2 * reach[queue]) continue;
    if (!done.has(h)) {
      /* before time and the map have been still for a moment, only the next hour and what already loads */
      if (!isFirst && !isSettled && !loaded.has(h)) break;
      const readings = readAhead(h);
      if (readings.some(hasFailed)) {
        hasEnded = true;
        break;
      }
      if (readings.some(isLoading)) {
        loaded.add(h);
        loading.push(h);
      } else done.add(h);
    }
    isFirst = false;
    if (loaded.has(h)) used[queue]++;
    if (loading.length >= most) break;
  }
  inFlight = loading;
  /* a pass that loads all it can without a loss gives the reach back, once */
  if (!loading.length && isSettled && grownIn !== pass) {
    share = Math.min(1, share * 2);
    grownIn = pass;
  }
}
