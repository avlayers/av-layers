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
/** The hour on the time bar for a moment, limited to daytime. */
export function shownHour(clock: Clock, ms: number): number {
  const t = nearestHour(clock.t(ms));
  return clamp(dayOf(t), 0, DAYS - 1) * 24 + heldToDay(hourOf(t));
}
/** The nearest full hour within the hours of the day. */
export const wholeHour = (t: number): number => dayOf(t) * 24 + heldToDay(Math.round(hourOf(t)));
