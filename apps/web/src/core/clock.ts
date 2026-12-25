/** The clock of the open place or of the centre of the map, and times as text. */
import { dayName, type Clock } from '@av/feed';
import type { LatLon } from '@av/pilot';
import { dataVersion, feed, invalidate } from './feed.ts';
import { format } from './format.ts';
import { middle, S } from './state.ts';
import { dayOf, DAYS, heldToDay, hourOf, HOURS, nearestHour, shownHour } from './time.ts';

let cached: { readonly key: string; readonly clock: Clock; readonly version: number } | null = null;
/** The next call of `clockNow` reads the time again. */
export const tick = (): void => {
  if (cached) cached = { ...cached, version: -1 };
};
export function clockNow(): Clock {
  const at = middle();
  const key = `${at.lat.toFixed(1)},${at.lon.toFixed(1)}`;
  const same = cached?.key === key ? cached : null;
  if (same?.version === dataVersion()) return same.clock;
  const clock = feed().clock(at);
  cached = { key, clock, version: dataVersion() };
  const before = same?.clock;
  const isCorrected = correctHour();
  const isOther = !!before && (before.zone !== clock.zone || before.date(0) !== clock.date(0));
  if (isOther && !isCorrected) keepMoment(before, clock);
  if (isOther || isCorrected) {
    invalidate();
    cached = { key, clock, version: dataVersion() };
  }
  return clock;
}

/** A requested moment, and the hour and the time zone it is shown in. */
interface Requested {
  readonly ms: number;
  readonly place: LatLon;
  readonly t: number;
  readonly zone: string;
}
let requested: Requested | null = null;
/**
 * Shows a moment at a place. Until time zones are loaded the hour follows the clock of the device. Returns false and changes nothing if the
 * day is over or not on the time bar yet.
 */
export function showMoment(ms: number, place: LatLon): boolean {
  const clock = feed().clock(place);
  const day = dayOf(clock.t(ms));
  if (day < 0 || day >= DAYS) return false;
  S.t = shownHour(clock, ms);
  requested = { ms, place, t: S.t, zone: clock.zone };
  return true;
}
/** Corrects the hour once the time zone of the place is known, unless the pilot has changed the hour. */
function correctHour(): boolean {
  if (requested?.t !== S.t || feed().clock(requested.place).zone === requested.zone) return false;
  return showMoment(requested.ms, requested.place);
}
/** Keeps the shown moment after midnight and in another time zone. A day that is over is replaced by today. */
function keepMoment(before: Clock, after: Clock): void {
  const t = after.t(before.ms(S.t));
  const day = S.t >= 0 ? Math.max(0, dayOf(t)) : dayOf(t);
  S.t = day * 24 + heldToDay(Math.floor(hourOf(t)));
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
  return HOURS.map(hour => clock.ms(midnight + hour));
}
/** Whether the current time is now, within an hour. */
export const isNow = (): boolean => dayOf(S.t) === dayOf(nowT()) && Math.abs(S.t - nowT()) < 0.9;

export const dayLabel = (day: number) => dayName(clockNow().date(day));
/** `Thu 13` */
function dayText(ms: number): string {
  const { short, number } = dayLabel(dayOf(clockNow().t(ms)));
  return `${short} ${number}`;
}
/** Why the day of a moment is not shown. */
export const missedText = (ms: number): string =>
  `${dayText(ms)} ${clockNow().t(ms) < 0 ? 'is over' : 'is not in the forecast yet'}`;
/** The time of a moment, with the day unless it is today. */
export function momentText(ms: number): string {
  const t = clockNow().t(ms);
  const hour = format().clock(hourOf(t));
  return dayOf(t) === dayOf(nowT()) ? hour : `${dayLabel(dayOf(t)).short} ${hour}`;
}
