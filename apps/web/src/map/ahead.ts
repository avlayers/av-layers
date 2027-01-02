/**
 * Loads hours of the map in advance, so that time moves through them at once: the next and previous hours, the same hour on other days, nearest
 * first and on the side time was last moved to first. One or two hours load at a time, after everything on the screen, in the memory that the
 * screen leaves. A failure ends it until the map or the hour changes.
 */
import { hasFailed, valueOf } from '@av/feed';
import { zoomOf } from '@av/pilot';
import {
  barHour,
  dayOf,
  isMapMoving,
  isMeteredLink,
  isSavingData,
  nextHour,
  render,
  S,
  viewFeed,
  weekDays
} from '@av/state';
import { isLoading, isScreenLoading, mapKey, readMap } from './loading.ts';
import { mapHour } from './tools.ts';

type Step = 1 | -1;
/** Distance from the selected hour. Cached neighbours count so reversing direction never pushes the window further out. */
interface Reach {
  readonly forward: number;
  readonly back: number;
  readonly days: number;
}
export const FREE_REACH: Reach = { forward: 6, back: 3, days: 6 };
/** On a link that can cost data. */
const METERED_REACH: Reach = { forward: 2, back: 1, days: 1 };
/** Wide maps cost more per hour. Reserve other days for comparisons, not each step through a day. */
const WIDE_ZOOM = 10;
const NEXT_REACH: Reach = { forward: 1, back: 0, days: 0 };
/** Hours that load at once, beyond the next one. */
const AT_ONCE = { free: 2, metered: 1 };
/** Time and the map are still this long before more than the next hour loads, ms. */
export const SETTLE_MS = 300;

/**
 * The hours to load, nearest first, taking turns: forward, the same hour on another day, back. Pilots step back least, so back starts after the
 * first turn. Days follow the side of the last change of day.
 */
export function hoursAround(t: number, step: Step, dayStep: Step, { forward, back, days }: Reach): readonly number[] {
  const day = dayOf(t);
  const onBar = weekDays(day);
  const others = [dayStep, -dayStep].flatMap(side =>
    Array.from({ length: days }, (_, i) => day + side * (i + 1)).filter(other => onBar.includes(other))
  );
  let ahead: number | null = t;
  let behind: number | null = t;
  const order: number[] = [];
  for (let i = 0; i < Math.max(forward, days, back + 1); i++) {
    if (i < forward && ahead !== null) {
      ahead = nextHour(ahead, step);
      if (ahead !== null) order.push(ahead);
    }
    if (i < days && i < others.length) order.push(others[i]! * 24 + barHour(t));
    if (i > 0 && i <= back && behind !== null) {
      behind = nextHour(behind, step === 1 ? -1 : 1);
      if (behind !== null) order.push(behind);
    }
  }
  return order;
}

/** First hour crossed while the pointer is down, so a drag stays within its day. */
let crossed: number | undefined;
let step: Step = 1;
let dayStep: Step = 1;
/** The map and the layers that load ahead, and the hour they are around. */
let view = '';
let hour = NaN;
/** What the screen shows at that hour: other values come from another run. */
let shown: readonly unknown[] = [];
let pass = 0;
let changedAt = -Infinity;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
/** Hours of this pass that are complete or loading. */
const done = new Set<number>();
let inFlight: readonly number[] = [];
let hasEnded = false;
/** Hours loaded ahead that were removed since, as last seen. */
let lost = { any: 0, room: 0 };
/** Share of the reach in use: it halves each time the screen needs the memory, and doubles once in a later pass that loads all it can. */
let share = 1;
let grownIn = 0;

let reach = NEXT_REACH;
function reachFor(t: number, sameView: boolean, metered: boolean): Reach {
  if (zoomOf(S.map.k) >= WIDE_ZOOM) return metered ? METERED_REACH : FREE_REACH;
  if (metered || (sameView && (Math.abs(t - hour) === 1 || (crossed !== undefined && crossed !== t))))
    return NEXT_REACH;
  /* After jumping within a day the previous hour is as useful as the next one. */
  return { forward: 1, back: Number(sameView && dayOf(t) === dayOf(hour)), days: 1 };
}
const sameValues = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((value, i) => value === b[i]);

/** Runs in every frame of the map. Begins after everything on the screen has loaded, and not after a failure. */
export function lookAhead(): void {
  const t = mapHour();
  if (isSavingData() || isMapMoving()) return stop();
  const metered = isMeteredLink();
  const wanted = mapKey(metered);
  const screen = readMap();
  /* Leave pending neighbours available to the drag without starting more work until release. */
  if (S.scrub) {
    if (wanted !== view) stop();
    else if (t !== hour) crossed ??= t;
    return;
  }
  const isComplete = !isScreenLoading(screen) && !screen.some(hasFailed);
  const values = isComplete ? screen.map(valueOf) : shown;
  trackView(wanted, t, values, metered);
  crossed = undefined;
  const now = viewFeed().aheadLost;
  if (now.room !== lost.room) [share, grownIn] = [Math.max(share / 2, 1 / FREE_REACH.forward), pass];
  if (now.any !== lost.any) done.clear();
  lost = now;
  if (!isComplete) {
    viewFeed().ahead(() => inFlight.forEach(readMap), pass);
    return;
  }
  if (!hasEnded) walk(t, metered, performance.now() - changedAt >= SETTLE_MS);
}
/** A change of run invalidates the hours around the screen even if the view has not moved. */
function trackView(wanted: string, t: number, values: readonly unknown[], metered: boolean): void {
  const moved = wanted !== view || t !== hour;
  const same = sameValues(values, shown);
  if (moved || !same) {
    if (t !== hour) {
      step = t < hour ? -1 : 1;
      if (dayOf(t) !== dayOf(hour)) dayStep = step;
    }
    if (moved) reach = reachFor(t, wanted === view, metered);
    const keep = wanted === view && same ? inFlight : [];
    [view, hour, shown] = [wanted, t, values];
    /* Retire the previous pass even at the ends of the time bar, where walk can be empty. */
    viewFeed().ahead(() => null, ++pass);
    changedAt = performance.now();
    done.clear();
    hasEnded = false;
    clearTimeout(settleTimer);
    /* a moving map draws again on its own */
    settleTimer = setTimeout(() => isMapMoving() || S.scrub || render(), SETTLE_MS);
    /* what still loads for the hours around this one goes on */
    const around = hoursAround(t, step, dayStep, reach);
    inFlight = keep.filter(h => around.includes(h));
  }
}
/** What loads ahead for a view that is left stops, and starts again once it rests. */
function stop(): void {
  crossed = undefined;
  if (!view) return;
  clearTimeout(settleTimer);
  viewFeed().ahead(() => null, ++pass);
  /* A pan or a move within the hour can draw only the map. Finish one screen draw to cancel the old pass,
     including loads beside a failed layer. */
  if (inFlight.length || hasEnded) render();
  [view, inFlight] = ['', []];
}
function walk(t: number, metered: boolean, isSettled: boolean): void {
  const most = metered ? AT_ONCE.metered : AT_ONCE.free;
  const window = {
    forward: Math.max(1, Math.floor(reach.forward * share)),
    back: Math.floor(reach.back * share),
    days: Math.floor(reach.days * share)
  };
  const loading: number[] = [];
  for (const [i, h] of hoursAround(t, step, dayStep, window).entries()) {
    if (!done.has(h)) {
      /* before time and the map have been still for a moment, only the next hour and what already loads */
      if (i && !isSettled && !inFlight.includes(h)) continue;
      const readings = viewFeed().ahead(() => readMap(h), pass, !metered && dayOf(h) === dayOf(t));
      if (readings.some(hasFailed)) {
        hasEnded = true;
        break;
      }
      if (readings.some(isLoading)) loading.push(h);
      else done.add(h);
    }
    if (loading.length >= most) break;
  }
  inFlight = loading;
  /* a pass that loads all it can without a loss gives the reach back, once */
  if (!loading.length && isSettled && grownIn !== pass) {
    share = Math.min(1, share * 2);
    grownIn = pass;
  }
}
