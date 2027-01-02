/**
 * Loads hours of the map in advance, so that time moves through them at once: the next and previous hours, the same hour on other days, nearest
 * first and on the side time was last moved to first. Compact winds and the selected colour lead other overlays.
 * A failure ends it until the map or the hour changes.
 */
import { hasFailed, lackOf, valueOf, type Feed, type Reading } from '@av/feed';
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
  isWide,
  isWindShown,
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
import { heightKey, scrubPair, scrubReadings, windReading, xcKey } from './fields.ts';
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
/** Eight neighbours and the selected time fit the ten map winds retained by the feed. */
const COMPACT_REACH: Reach = { forward: 5, back: 1, days: 2 };
/** Wide maps cost more per hour. Reserve other days for comparisons, not each step through a day. */
const closeView = () => zoomOf(S.map.k) >= 10;
const COMPARISON: Reach = { forward: 1, back: 0, days: 1 };
const HOLD: Reach = { forward: 0, back: 0, days: 0 };
const NEXT_REACH: Reach = { forward: 1, back: 0, days: 0 };
/** Time and the map are still this long before more than the next hour loads, ms. */
export const SETTLE_MS = 300;

/**
 * The hours to load, nearest first, taking turns: forward, the same hour on another day, back. Pilots step back least, so back starts after the
 * first turn. Days follow the side of the last change of day.
 */
export function hoursAround(
  t: number,
  step: Step,
  dayStep: Step,
  { forward, back, days }: Reach,
  backAt = 1
): readonly number[] {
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
  for (let i = 0; i < Math.max(forward, days, back + backAt); i++) {
    if (i < forward && ahead !== null) {
      ahead = nextHour(ahead, step);
      if (ahead !== null) order.push(ahead);
    }
    if (i < days && i < others.length) order.push(others[i]! * 24 + barHour(t));
    if (i >= backAt && i < back + backAt && behind !== null) {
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
    return [t + direction * 24, t + (fast ? direction * 2 : other) * 24].filter(
      h => dayOf(h) >= first && dayOf(h) < first + DAYS
    );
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
let compact = false;
/** The gesture can begin on a compact grid and cross into a different model. */
let keepAxis: Axis | undefined;
let hasEnded = false;
/** Hours loaded ahead that were removed since, as last seen. */
let lost = { any: 0, room: 0 };
/** Share of the reach in use: it halves each time the screen needs the memory, and doubles once in a later pass that loads all it can. */
let share = 1;
let grownIn = 0;

let reach = NEXT_REACH;
function reachFor(t: number, sameView: boolean, metered: boolean): Reach {
  if (closeView()) return metered ? METERED_REACH : FREE_REACH;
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
  if (!drag || elapsed >= SETTLE_MS || (axis === 'hour' && dayOf(t) !== dayOf(position))) speed = 0;
  else if (position !== t) speed = Math.abs(t - position) / Math.max(1, elapsed);
  if (position !== t) {
    const direction = t < position ? -1 : 1;
    if (axis === 'day') dayStep = direction;
    else step = direction;
    changedAt = now;
    position = t;
  }
  const distance = axis === 'day' ? 24 : (step > 0 ? Math.ceil(t) - t : t - Math.floor(t)) || 1;
  const direction = axis === 'day' ? dayStep : step;
  // A day moves in whole steps. On the first one there is no speed sample yet.
  // Keep the previous day in memory and look through the next one if it is ready.
  const fast = (compact && axis === 'day') || speed * SETTLE_MS >= distance;
  const order = scrubHours(t, axis, direction, fast, firstBarDay());
  if ((metered && !compact) || !closeView() || share < 1) order.splice(1);
  return order;
}
const readAhead = (t: number) => (drag || compact ? scrubReadings(t, true) : readMap(t));
function paused(feed: Feed) {
  if (source !== feed) {
    stop();
    source = feed;
    // A new feed has no gesture history or memory pressure from the old one.
    hour = NaN;
    step = 1;
    dayStep = 1;
    share = 1;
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
function checkRoom(now: Feed['aheadLost']) {
  if (now.room !== lost.room) {
    share = Math.max(share / 2, 1 / FREE_REACH.forward);
    grownIn = pass;
    if (drag) hasEnded = true;
  }
  if (now.any !== lost.any) done.clear();
  lost = now;
}
function compactWind(t: number) {
  if (!isWindShown() || !closeView()) return false;
  const wind = windReading(t);
  return !!(wind.state === 'loading' ? wind.compact : valueOf(wind)?.compact);
}
function activeMap(t: number, pair: boolean) {
  if (pair) {
    const screen = scrubPair(t);
    if (!screen.length || screen.some(r => valueOf(r)?.from.isStored)) return null;
    return { screen, complete: !screen.some(lackOf) };
  }
  const screen = readMap();
  return { screen, complete: !isMapLoading(screen) && !screen.some(hasFailed) };
}
/**
 * On a phone or a mobile link the first neighbours start before the selected pair is whole, or a drag right after opening outruns them. Elsewhere they
 * wait: sharing the link delays the selected hour.
 */
const startsEarly = (screen: readonly Reading<unknown>[], metered: boolean): boolean =>
  compact && (metered || !isWide()) && !screen.some(hasFailed);
/** A compact pair counts as complete before launch verdicts and other overlays arrive. */
export function lookAhead(enabled = true): void {
  const feed = viewFeed();
  const axis = scrubAxis();
  if (!enabled || paused(feed)) return stop();
  const t = mapHour();
  const { key, metered } = mapInputs();
  compact = compactWind(t);
  const order = axis ? follow(axis, mapMoment(), metered) : undefined;
  const turn = order ? [axis, Math.floor(position), Math.ceil(position), ...order].join() : '';
  if (!pageDraw && order) {
    if (view === key && t === hour && turn === slots) return;
    /* Release obsolete work on the next complete draw after a fractional reversal. */
    render();
  }
  pageDraw = false;
  const visible = activeMap(order ? position : t, !!order || compact);
  if (!visible) return stop();
  const { screen, complete } = visible;
  trackView(key, t, complete ? screen.map(valueOf) : shown, metered, turn, order);
  checkRoom(feed.aheadLost);
  if (hasEnded) return;
  if (complete || startsEarly(screen, metered))
    walk(t, metered, !!drag || performance.now() - changedAt >= SETTLE_MS, complete);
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
    if (wanted !== view || (!drag && !order)) keepAxis = undefined;
    previous = wanted === view ? hour : NaN;
  }
  const around = order ?? hoursAround(t, step, dayStep, reach);
  inFlight = wanted === view && (order || drag || same) ? inFlight.filter(h => around.includes(h)) : [];
  [view, hour, shown, drag, slots] = [wanted, t, values, order, turn];
  viewFeed().ahead(keepNearby, ++pass, 'keep');
  done.clear();
  hasEnded = false;
}
/** Finish work on the active axis through small speed changes and reversals. This pass cannot start a request. */
function keepNearby() {
  if (compact && drag) keepAxis = scrubAxis() ?? undefined;
  if (keepAxis && share === 1) {
    const nearby =
      keepAxis === 'day'
        ? [-48, -24, 24, 48].map(delta => hour + delta)
        : hoursAround(hour, step, dayStep, { forward: 5, back: 4, days: 0 });
    nearby.forEach(h => scrubReadings(h, true));
  }
}
/** What loads ahead for a view that is left stops, and starts again once it rests. */
function stop(): void {
  drag = undefined;
  keepAxis = undefined;
  compact = false;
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
/** Queue the first hour and day behind the selected compact pair. Expand when it arrives. */
function plan(t: number, metered: boolean, settled: boolean, complete: boolean) {
  const room = compact ? viewFeed().canPrime : !metered || viewFeed().canCompare;
  if (compact && room && share === 1) {
    const limits = metered ? COMPACT_REACH : FREE_REACH;
    const wanted = drag ?? hoursAround(t, step, dayStep, complete ? limits : COMPARISON, 3);
    // Across a model boundary finish the nearer day before sharing its bandwidth.
    if (drag && scrubAxis() === 'day') return { wanted, most: 1 };
    return { wanted, most: drag || !complete ? 2 : 3 };
  }
  const mobile = metered && reach === COMPARISON;
  const order = drag ?? restingOrder(t, mobile, settled);
  const wanted = order.filter(
    (h, i) => inFlight.includes(h) || ((!i || settled) && (!(drag || compact) || room || dayOf(h) === dayOf(t)))
  );
  return { wanted, most: drag || (metered && !mobile) ? 1 : 2 };
}
function walk(t: number, metered: boolean, isSettled: boolean, complete: boolean): void {
  const { most, wanted } = plan(t, metered, isSettled, complete);
  const loading: number[] = [];
  for (const h of wanted) {
    if (!done.has(h)) {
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
