/**
 * Loads hours of the map in advance, so that time moves through them at once: the next and previous hours, the same hour on other days, nearest
 * first and on the side time was last moved to first. One or two hours load at a time, after the visible map, in the memory it leaves.
 * A failure ends it until the map or the hour changes.
 */
import { hasFailed, lackOf, valueOf, type Feed } from '@av/feed';
import { zoomOf } from '@av/pilot';
import {
  barHour,
  beforeDraw,
  clockNow,
  dayOf,
  DAYS,
  firstBarDay,
  isMapMoving,
  isSavingData,
  isMeteredLink,
  shownLayer,
  viewBox,
  viewScale,
  nextHour,
  render,
  S,
  scrubAxis,
  viewFeed,
  weekDays
} from '@av/state';
import { isLoading, isMapLoading, readMap } from './loading.ts';
import { drawnOverlays } from './overlays.ts';
import { heightKey, scrubPair, scrubReadings, xcKey } from './fields.ts';
import { mapHour, mapMoment, openTool } from './tools.ts';

/** The inputs shared by all hours of a map read. Changing one retires speculative loads. */
function mapInputs() {
  const metered = isMeteredLink();
  const layer = shownLayer();
  const key = [
    ...viewBox(),
    viewScale(),
    S.above,
    S.model,
    metered,
    layer,
    layer === 'xc' ? xcKey() : '',
    heightKey(),
    ...drawnOverlays()
  ].join();
  return { key, metered };
}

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
const COMPARISON: Reach = { forward: 1, back: 0, days: 1 };
const HOLD: Reach = { forward: 0, back: 0, days: 0 };
const NEXT_REACH: Reach = { forward: 1, back: 0, days: 0 };
/** Time and the map are still this long before more than the next hour loads, ms. */
export const SETTLE_MS = 300;

/**
 * The hours to load, nearest first, taking turns: forward, the same hour on another day, back. Pilots step back least, so back starts after the
 * first turn. Days follow the side of the last change of day.
 */
export function hoursAround(t: number, step: Step, dayStep: Step, { forward, back, days }: Reach): readonly number[] {
  const day = dayOf(t);
  const onBar = weekDays(day);
  const others: number[] = [];
  for (const side of [dayStep, -dayStep])
    for (let i = 1; i <= days; i++) {
      const other = day + side * i;
      if (onBar.includes(other)) others.push(other);
    }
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

type Axis = NonNullable<ReturnType<typeof scrubAxis>>;
/** The next selectable slot beyond the blend and the one opposite. A fast drag spends both slots in the forward direction. */
export function scrubHours(t: number, axis: Axis, direction: Step, fast: boolean, first: number): number[] {
  const other = direction === 1 ? -1 : 1;
  if (axis === 'day')
    return [t + direction * 24, t + other * 24].filter(h => dayOf(h) >= first && dayOf(h) < first + DAYS);
  const low = Math.floor(t);
  const high = Math.ceil(t);
  const forward = nextHour(direction > 0 ? high : low, direction, first);
  const second =
    fast && forward !== null ? nextHour(forward, direction, first) : nextHour(direction > 0 ? low : high, other, first);
  return [forward, second].filter(h => h !== null);
}

/** At most two neighbours during a drag, in priority order. */
let drag: number[] | undefined;
let position = NaN;
let slots = '';
let speed = 0;
let source: Feed | undefined;
let pageDraw = false;
beforeDraw(() => {
  pageDraw = true;
});
let step: Step = 1;
let dayStep: Step = 1;
/** The map and the layers that load ahead, and the hour they are around. */
let view = '';
let hour = NaN;
let previous = NaN;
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
  /* Warm both choices on opening. A pan on a metered link gets just the next hour. */
  if (!sameView) return metered && Number.isFinite(hour) ? NEXT_REACH : COMPARISON;
  /* Hold a day comparison. On returning to an earlier hour, the following hour is already warm. */
  if (dayOf(t) !== dayOf(hour) || (t === previous && t === hour - 1)) return HOLD;
  if (metered || Math.abs(t - hour) === 1 || !!drag) return NEXT_REACH;
  return { ...COMPARISON, back: 1 };
}

/* Measure speed between distinct map positions. Restart the estimate on a night gap or a pause. */
function follow(axis: Axis, t: number, metered: boolean) {
  const now = performance.now();
  const elapsed = now - changedAt;
  if (!drag || elapsed >= SETTLE_MS || dayOf(t) !== dayOf(position)) speed = 0;
  else if (position !== t) speed = Math.abs(t - position) / Math.max(1, elapsed);
  if (position !== t) {
    const direction = t < position ? -1 : 1;
    if (axis === 'day') dayStep = direction;
    else step = direction;
    changedAt = now;
    position = t;
  }
  const distance = (step > 0 ? Math.ceil(t) - t : t - Math.floor(t)) || 1;
  const order = scrubHours(t, axis, axis === 'day' ? dayStep : step, speed * SETTLE_MS >= distance, firstBarDay());
  if (metered || zoomOf(S.map.k) < WIDE_ZOOM || share < 1) order.splice(1);
  if (
    metered &&
    order.length &&
    dayOf(order[0]!) !== dayOf(t) &&
    !viewFeed().canCompare &&
    !inFlight.includes(order[0]!)
  )
    return [];
  return order;
}
const readAhead = (t: number) => (drag ? scrubReadings(t, true) : readMap(t));
function paused(feed: Feed) {
  if (source !== feed) {
    stop();
    source = feed;
    lost = feed.aheadLost;
  }
  return (
    document.hidden ||
    !feed.online ||
    isSavingData() ||
    isMapMoving() ||
    clockNow().lack?.state === 'loading' ||
    (scrubAxis() && (S.play || openTool()?.time?.() != null))
  );
}
function visiblePair(t: number) {
  const pair = scrubPair(t);
  return pair.length && !pair.some(r => valueOf(r)?.from.isStored) ? pair : null;
}

function checkRoom(now: Feed['aheadLost']) {
  if (now.room !== lost.room) {
    share = Math.max(share / 2, 1 / FREE_REACH.forward);
    grownIn = pass;
    if (drag) hasEnded = true;
  }
  if (now.any !== lost.any) done.clear();
  lost = now;
}
/** Follow selections from the first frame. Only a complete map starts new reads. */
export function lookAhead(enabled = true): void {
  const feed = viewFeed();
  const axis = scrubAxis();
  if (!enabled || paused(feed)) return stop();
  const t = mapHour();
  const { key, metered } = mapInputs();
  const order = axis ? follow(axis, mapMoment(), metered) : undefined;
  const turn = order ? [axis, Math.floor(position), Math.ceil(position), ...order].join() : '';
  if (!pageDraw && order) {
    if (view === key && t === hour && turn === slots) return;
    /* Release obsolete work on the next complete draw after a fractional reversal. */
    render();
  }
  pageDraw = false;
  const screen = order ? visiblePair(position) : readMap();
  if (!screen) return stop();
  const complete = order ? !screen.some(lackOf) : !isMapLoading(screen) && !screen.some(hasFailed);
  trackView(key, t, complete ? screen.map(valueOf) : shown, metered, turn, order);
  checkRoom(feed.aheadLost);
  if (hasEnded) return;
  if (complete) walk(t, metered, !!drag || performance.now() - changedAt >= SETTLE_MS);
  else feed.ahead(() => inFlight.forEach(readAhead), pass);
}
function settleAt(t: number, sameView: boolean, metered: boolean): void {
  if (!drag && t !== hour) {
    const direction = t < hour ? -1 : 1;
    if (dayOf(t) !== dayOf(hour)) dayStep = direction;
    /* A jump sets a new starting point. Only a step or drag predicts a backward scrub. */
    step = metered && Math.abs(t - hour) > 1 ? 1 : direction;
  }
  reach = reachFor(t, sameView, metered);
  /* A slow response counts as time at rest. Only a new selection restarts the clock. */
  changedAt = performance.now();
  settleTimer = setTimeout(() => isMapMoving() || scrubAxis() || render(), SETTLE_MS);
}
/** A change of run invalidates the hours around the screen even if the view has not moved. */
function trackView(
  wanted: string,
  t: number,
  values: readonly unknown[],
  metered: boolean,
  turn: string,
  order?: number[]
): void {
  const moved = wanted !== view || t !== hour || turn !== slots;
  const same = values.length === shown.length && values.every((value, i) => value === shown[i]);
  if (!moved && same) return;
  if (moved) {
    clearTimeout(settleTimer);
    if (!order) {
      settleAt(t, wanted === view, metered);
      position = t;
    }
    previous = wanted === view ? hour : NaN;
  }
  const around = order ?? hoursAround(t, step, dayStep, reach);
  inFlight = wanted === view && (order || drag || same) ? inFlight.filter(h => around.includes(h)) : [];
  [view, hour, shown, drag, slots] = [wanted, t, values, order, turn];
  viewFeed().ahead(() => null, ++pass);
  done.clear();
  hasEnded = false;
}
/** What loads ahead for a view that is left stops, and starts again once it rests. */
function stop(): void {
  drag = undefined;
  if (!view) return;
  clearTimeout(settleTimer);
  source?.ahead(() => null, ++pass);
  /* A pan or a move within the hour can draw only the map. Finish one screen draw to cancel the old pass,
     including loads beside a failed layer. */
  if (inFlight.length || hasEnded) render();
  [view, inFlight, shown] = ['', [], []];
}
/** On mobile, wait for the opening hour to settle and check memory even at the last hour of the week. */
export const openingReach = (settled: boolean, fits: boolean): Reach => (settled && fits ? COMPARISON : NEXT_REACH);

function restingOrder(t: number, mobile: boolean, isSettled: boolean) {
  const days = mobile
    ? openingReach(isSettled, viewFeed().canCompare || inFlight.some(h => barHour(h) === barHour(t))).days
    : reach.days;
  const window = {
    forward: reach.forward && Math.max(1, Math.floor(reach.forward * share)),
    back: Math.floor(reach.back * share),
    days: Math.floor(days * share)
  };
  return hoursAround(t, step, dayStep, window);
}
function walk(t: number, metered: boolean, isSettled: boolean): void {
  const mobile = metered && reach === COMPARISON;
  /* During contact finish the closer slot before starting the second one. */
  const most = drag || (metered && !mobile) ? 1 : 2;
  const order = drag ?? restingOrder(t, mobile, isSettled);
  const loading: number[] = [];
  for (const [i, h] of order.entries()) {
    if (!done.has(h)) {
      /* before time and the map have been still for a moment, only the next hour and what already loads */
      if (i && !isSettled && !inFlight.includes(h)) continue;
      const readings = viewFeed().ahead(() => readAhead(h), pass, !metered && dayOf(h) === dayOf(t));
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
  if (!drag && !loading.length && isSettled && grownIn !== pass) {
    share = Math.min(1, share * 2);
    grownIn = pass;
  }
}
