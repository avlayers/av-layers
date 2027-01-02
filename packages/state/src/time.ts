/** The hours of the app. `t` is in hours since midnight today at the place (`Clock` in @av/feed). */
import {
  DAYS,
  dayOf,
  heldTo,
  hourAtOffset as hourAt,
  hourOf,
  isInDay,
  lightHours,
  nearestHour,
  offsetOf as offsetIn,
  wholeHour as wholeIn,
  type Clock
} from '@av/feed';
import type { LatLon } from '@av/pilot';
import { clamp, HOUR_MS } from '@av/air/math';

const hoursFrom = (first: number, last: number): readonly number[] =>
  Array.from({ length: last - first + 1 }, (_, i) => first + i);
let hours = hoursFrom(6, 20);
/** The hours of every day on the time bar: those with daylight at the open place. */
export const dayHours = (): readonly number[] => hours;
export const firstHour = (): number => hours[0]!;
export const lastHour = (): number => hours.at(-1)!;
/** Set by the clock (clock.ts). Returns whether they changed. */
export function setDayHours(first: number, last: number): boolean {
  if (first === firstHour() && last === lastHour()) return false;
  hours = hoursFrom(first, last);
  return true;
}
export { DAYS };
export { dayOf, hourOf, nearestHour, noonOf } from '@av/feed';
/** The first day of the time bar: today, or `open` if that is in the past. */
export const firstDay = (open: number): number => Math.min(0, open);
export const weekDays = (open: number): readonly number[] => Array.from({ length: DAYS }, (_, i) => firstDay(open) + i);

/** Whether the day of a time is on the time bar. */
export function isOnBar(t: number): boolean {
  const day = dayOf(t);
  return day >= 0 && day < DAYS;
}
export const heldToDay = (hour: number): number => heldTo(hours, hour);
/** A time, limited to the days and the daytime of the time bar. */
const heldToBar = (t: number): number => clamp(dayOf(t), 0, DAYS - 1) * 24 + heldToDay(hourOf(t));
/** UTC forecast represented by a local hour, with the later UTC hour at half past. */
export const forecastHourMs = (clock: Clock, t: number): number =>
  Math.round(clock.ms(nearestHour(t)) / HOUR_MS) * HOUR_MS;
const forecastTime = (clock: Clock, ms: number): number => Math.ceil(clock.t(ms) - 0.5);
/** Arrival forecasts must fit the destination time bar without changing the forecast hour. */
export function canShowForecast(place: LatLon, clock: Clock, ms: number): boolean {
  const t = forecastTime(clock, ms);
  return isOnBar(t) && isInDay(lightHours(place, clock), hourOf(t)) && forecastHourMs(clock, t) === ms;
}
/**
 * The time on the time bar for a moment: the hour with its forecast, or exact. Forecasts have full UTC hours, which are at half past in some
 * zones. The hour before has the forecast of half past.
 */
export const roundedHour = (clock: Clock, ms: number): number => heldToBar(forecastTime(clock, ms));
export const exactHour = (clock: Clock, ms: number): number => heldToBar(clock.t(ms));
/** The nearest hour on the time bar, as an hour of its day. */
export const barHour = (t: number): number => heldToDay(nearestHour(hourOf(t)));
/** Beyond the ends of a day it is the last hour of the previous day or the first of the next, and null beyond those of the time bar. */
export function nextHour(t: number, step: 1 | -1, first = firstDay(dayOf(t))): number | null {
  const hour = barHour(t) + step;
  const day = dayOf(t);
  if (hour >= firstHour() && hour <= lastHour()) return day * 24 + hour;
  const beside = day + step;
  if (beside < first || beside >= first + DAYS) return null;
  return beside * 24 + (step > 0 ? firstHour() : lastHour());
}
/** Its index in the hours of a day. */
export const hourIndex = (t: number): number => barHour(t) - firstHour();
/** The hours of a day side by side, each one wide: the middle of an hour from the left edge of the day, and the hour at such a place. */
export const offsetOf = (hour: number): number => offsetIn(hours, hour);
export const hourAtOffset = (offset: number): number => hourAt(hours, offset);
/** The same as a time. */
export const wholeHour = (t: number): number => wholeIn(hours, t);
