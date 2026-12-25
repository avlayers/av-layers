/** The hours of the app. `t` is in hours since midnight today at the place (`Clock` in @av/feed). */
import type { Clock } from '@av/feed';
import { clamp } from '@av/sky/math';

export const FIRST_HOUR = 6;
export const LAST_HOUR = 20;
export const HOURS: readonly number[] = Array.from({ length: LAST_HOUR - FIRST_HOUR + 1 }, (_, i) => FIRST_HOUR + i);
/** Days on the time bar and in every week. */
export const DAYS = 7;
/** The first day of the time bar: today, or `open` if that is in the past. */
export const firstDay = (open: number): number => Math.min(0, open);
export const weekDays = (open: number): readonly number[] => Array.from({ length: DAYS }, (_, i) => firstDay(open) + i);

export const dayOf = (t: number): number => Math.floor(t / 24);
/** The hour that represents a whole day. */
export const noonOf = (day: number): number => day * 24 + 13;
export const hourOf = (t: number): number => ((t % 24) + 24) % 24;
export const heldToDay = (hour: number): number => Math.max(FIRST_HOUR, Math.min(LAST_HOUR, hour));
/** The nearest full hour, the earlier one at half past. Forecasts have full UTC hours. */
export const nearestHour = (t: number): number => Math.ceil(t - 0.5);
/**
 * A time with the same weather as `t`. Between two full hours the rain is that of the later one, and the air that of the nearest one, so the
 * weather changes only at full and at half hours.
 */
export const weatherTime = (t: number): number => {
  const hour = Math.floor(t);
  if (t === hour) return t;
  return t - hour < 0.5 ? hour + 0.25 : hour + 1;
};
/** A time, limited to the days and the daytime of the time bar. */
const heldToBar = (t: number): number => clamp(dayOf(t), 0, DAYS - 1) * 24 + heldToDay(hourOf(t));
/** The time on the time bar for a moment: the nearest full hour, or exact. */
export const shownHour = (clock: Clock, ms: number): number => heldToBar(nearestHour(clock.t(ms)));
export const exactHour = (clock: Clock, ms: number): number => heldToBar(clock.t(ms));
/** The nearest hour on the time bar, as an hour of its day. */
export const barHour = (t: number): number => heldToDay(nearestHour(hourOf(t)));
/** The same as a time. */
export const wholeHour = (t: number): number => dayOf(t) * 24 + barHour(t);
