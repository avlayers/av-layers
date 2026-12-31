/** The clock of the open place or of the centre of the map, and times as text. */
import { dayName, lightHours, type Clock } from '@av/feed';
import type { LatLon } from '@av/pilot';
import { dataVersion, feed, invalidate } from './feed.ts';
import { startHour } from './first.ts';
import { format } from './format.ts';
import { clockPlace, pickTime, pickupPlan, rememberState, S, type LinkedMoment } from './state.ts';
import {
  dayHours,
  dayOf,
  exactHour,
  heldToDay,
  hourOf,
  isOnBar,
  nearestHour,
  setDayHours,
  roundedHour
} from './time.ts';

let cached: { readonly key: string | LatLon; readonly clock: Clock; version: number } | null = null;
/** The next draw reads the time again. */
export const tick = (): void => {
  if (cached) cached.version = -1;
};
/** Restore a cancelled gesture against its original clock before applying any zone change. */
export function remembered(): () => void {
  const before = cached;
  const restore = rememberState();
  return () => {
    restore();
    cached = before;
    syncClock();
  };
}
/** The clock at the last `syncClock`, which `S.t` belongs to. */
export const clockNow = (): Clock => cached?.clock ?? feed().clock(clockPlace());
/** Choose once with the available clock, then again when the place has its own. */
export function setStartHour(first: boolean): void {
  syncClock();
  const clock = clockNow();
  S.t = startHour(clock, first);
  S.starting = clock.lack ? { first } : null;
}
/** A pickup stays on the departure clock across time zones, including edits to the departure. */
function pickupOrigin(): LatLon | null {
  const { linked } = S;
  if (!linked?.pickup || linked.pickup !== pickupPlan()) return null;
  if (linked.t !== S.t) S.linked = { ...linked, t: S.t, ms: msOf(S.t) };
  return linked.place;
}
/**
 * Changes to the clock of the place that is open now, with its daylight hours. Another place keeps the hour; a time zone that has loaded keeps
 * the moment. Every draw begins with it.
 */
export function syncClock(): void {
  const origin = pickupOrigin();
  const at = origin ?? clockPlace();
  const key = origin ?? `${at.lat.toFixed(1)},${at.lon.toFixed(1)}`;
  const same = cached?.key === key ? cached : null;
  if (same?.version === dataVersion()) return;
  const clock = feed().clock(at);
  const before = same?.clock ?? clock;
  const hasOtherHours = setDayHours(...lightHours(at, clock));
  const newDay = before !== clock && before.date(0) !== clock.date(0);
  if (S.starting && !clock.lack) {
    pickTime(startHour(clock, S.starting.first));
    S.paneHistory = S.paneHistory.map(opener => (opener.t === null ? opener : { ...opener, t: S.t }));
    invalidate();
  } else if (correctHour(!same || newDay)) invalidate();
  else if (hasOtherHours || before.zone !== clock.zone || newDay) {
    keepMoment(before, clock);
    invalidate();
  }
  cached = { key, clock, version: dataVersion() };
}

/** Shows a link at the nearest hour, or a route at its exact start. Returns whether the day is on the bar. */
export function showMoment(moment: Omit<LinkedMoment, 't' | 'zone'>): boolean {
  S.starting = null;
  const clock = feed().clock(moment.place);
  setDayHours(...lightHours(moment.place, clock));
  const shown = isOnBar(clock.t(moment.ms));
  if (shown) S.t = moment.isExact ? exactHour(clock, moment.ms) : roundedHour(clock, moment.ms);
  S.linked = { ...moment, t: S.t, zone: clock.zone };
  return shown;
}
/** The moment of the opened link if it cannot be shown, epoch ms. Until time zones are loaded, days are those of the device. */
export function missedMoment(): number | null {
  const { linked } = S;
  return linked && !isOnBar(feed().clock(linked.place).t(linked.ms)) ? linked.ms : null;
}
/** A time zone correction or a new day can bring a pickup into range. */
function correctHour(checkPickup: boolean): boolean {
  const { linked } = S;
  if (linked?.t !== S.t || (linked.pickup && linked.pickup !== pickupPlan())) return false;
  if (!(checkPickup && linked.pickup) && feed().clock(linked.place).zone === linked.zone) return false;
  return showMoment(linked);
}
/** The time of a moment by another clock. A day that is over is replaced by today. */
function moved(t: number, before: Clock, after: Clock): number {
  const there = after.t(before.ms(t));
  /* only a route starts between two full hours */
  const local = t >= 0 && there < 0 ? hourOf(there) : there;
  return Number.isInteger(t) ? Math.floor(local) : local;
}
/**
 * Keeps the shown moment and those of the panes below after midnight, in another time zone and with other hours. The hours belong to the
 * open pane, so only its time is held to them.
 */
function keepMoment(before: Clock, after: Clock): void {
  const t = moved(S.t, before, after);
  const { linked } = S;
  const isLinked = linked?.t === S.t;
  S.t = dayOf(t) * 24 + heldToDay(hourOf(t));
  if (isLinked) S.linked = { ...linked, t: S.t };
  S.paneHistory = S.paneHistory.map(opener =>
    opener.t === null ? opener : { ...opener, t: moved(opener.t, before, after) }
  );
}

export const nowT = (): number => clockNow().now;
/** Epoch ms of a time on the screen. */
export const msOf = (t: number): number => clockNow().ms(t);
/** Epoch ms of the full hour next to `t`. Forecasts have full hours only. */
export const fullHour = (t: number): number => msOf(nearestHour(t));
/** Epoch ms of the hours of a day by the clock of another place. */
export function hoursThere(place: LatLon, day: number): readonly number[] {
  const clock = feed().clock(place);
  const midnight = clock.day(clockNow().date(day)) * 24;
  return dayHours().map(hour => clock.ms(midnight + hour));
}

export const dayLabel = (day: number) => dayName(clockNow().date(day));
/** `Thu 13` */
export function dayText(day: number): string {
  const { short, number } = dayLabel(day);
  return `${short} ${number}`;
}
/** `Thu 13, 13:00` */
export const timeText = (t: number): string => `${dayText(dayOf(t))}, ${format().clock(t)}`;
/** Why the day of a moment is not shown. */
export function missedText(ms: number): string {
  const t = clockNow().t(ms);
  return `${dayText(dayOf(t))} ${t < 0 ? 'is over' : 'is not in the forecast yet'}`;
}
/** The day of a moment, empty for today, and its time. */
export function momentParts(ms: number): readonly [day: string, time: string] {
  const t = clockNow().t(ms);
  return [dayOf(t) === dayOf(nowT()) ? '' : dayLabel(dayOf(t)).short, format().clock(t)];
}
export const momentText = (ms: number): string => momentParts(ms).join(' ').trim();
