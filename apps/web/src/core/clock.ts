/** The clock of the open place or of the centre of the map, and times as text. */
import { dayName, type Clock } from '@av/feed';
import type { LatLon } from '@av/pilot';
import { dataVersion, feed, invalidate } from './feed.ts';
import { format } from './format.ts';
import { lightHours } from './light.ts';
import { middle, pickupPlan, S, type LinkedMoment } from './state.ts';
import { dayHours, dayOf, DAYS, exactHour, heldToDay, hourOf, nearestHour, setDayHours, roundedHour } from './time.ts';

let cached: { readonly key: string | LatLon; readonly clock: Clock; readonly version: number } | null = null;
/** The next draw reads the time again. */
export const tick = (): void => {
  if (cached) cached = { ...cached, version: -1 };
};
/** The clock at the last `syncClock`, which `S.t` belongs to. */
export const clockNow = (): Clock => cached?.clock ?? feed().clock(middle());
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
  const at = origin ?? middle();
  const key = origin ?? `${at.lat.toFixed(1)},${at.lon.toFixed(1)}`;
  const same = cached?.key === key ? cached : null;
  if (same?.version === dataVersion()) return;
  const clock = feed().clock(at);
  cached = { key, clock, version: dataVersion() };
  const before = same?.clock ?? clock;
  const hasOtherHours = setDayHours(...lightHours(at, clock));
  const newDay = before.date(0) !== clock.date(0);
  const isCorrected = correctHour(!same || newDay);
  const isOther = hasOtherHours || before.zone !== clock.zone || newDay;
  if (isOther && !isCorrected) keepMoment(before, clock);
  if (isOther || isCorrected) {
    invalidate();
    cached = { key, clock, version: dataVersion() };
  }
}

/** Whether the day of a moment at a place is on the time bar. */
function isShowable({ ms, place }: Pick<LinkedMoment, 'ms' | 'place'>): boolean {
  const day = dayOf(feed().clock(place).t(ms));
  return day >= 0 && day < DAYS;
}
/** Shows the moment of a link: the nearest full hour, or for the start of a route the exact time. */
export function showMoment(moment: Omit<LinkedMoment, 't' | 'zone'>): void {
  const clock = feed().clock(moment.place);
  setDayHours(...lightHours(moment.place, clock));
  if (isShowable(moment)) S.t = moment.isExact ? exactHour(clock, moment.ms) : roundedHour(clock, moment.ms);
  S.linked = { ...moment, t: S.t, zone: clock.zone };
}
/** The moment of the opened link if it cannot be shown, epoch ms. Until time zones are loaded, days are those of the device. */
export const missedMoment = (): number | null => (S.linked && !isShowable(S.linked) ? S.linked.ms : null);
/** A time zone correction or a new day can bring a pickup into range. */
function correctHour(checkPickup: boolean): boolean {
  const { linked } = S;
  if (linked?.t !== S.t || (linked.pickup && linked.pickup !== pickupPlan())) return false;
  if (!(checkPickup && linked.pickup) && feed().clock(linked.place).zone === linked.zone) return false;
  showMoment(linked);
  return isShowable(linked);
}
/** Keeps the shown moment after midnight, in another time zone and with other hours. A day that is over is replaced by today. */
function keepMoment(before: Clock, after: Clock): void {
  const t = after.t(before.ms(S.t));
  const day = S.t >= 0 ? Math.max(0, dayOf(t)) : dayOf(t);
  /* only a route starts between two full hours */
  const hour = Number.isInteger(S.t) ? Math.floor(hourOf(t)) : hourOf(t);
  const { linked } = S;
  const isLinked = linked?.t === S.t;
  S.t = day * 24 + heldToDay(hour);
  if (isLinked) S.linked = { ...linked, t: S.t };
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
