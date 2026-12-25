/** The hours a screen shows. `t` counts hours from today's midnight at the place (see Clock in @av/feed). */
import type { Clock } from '@av/feed';
import { clamp } from '@av/sky/math';

export const FIRST_HOUR = 6;
export const LAST_HOUR = 20;
export const HOURS: readonly number[] = Array.from({ length: LAST_HOUR - FIRST_HOUR + 1 }, (_, i) => FIRST_HOUR + i);
/** Days on the bar of time and in every week. */
export const DAYS = 7;
/** The first of them while `open` is the day on the screen: today, or that day when it has gone by. */
export const firstDay = (open: number): number => Math.min(0, open);
export const weekDays = (open: number): readonly number[] => Array.from({ length: DAYS }, (_, i) => firstDay(open) + i);

export const dayOf = (t: number): number => Math.floor(t / 24);
/** The middle of a day in the air: the hour that speaks for all of it. */
export const noonOf = (day: number): number => day * 24 + 13;
export const hourOf = (t: number): number => ((t % 24) + 24) % 24;
export const heldToDay = (hour: number): number => Math.max(FIRST_HOUR, Math.min(LAST_HOUR, hour));
/** The full hour whose forecast frame is nearest. Frames lie on full UTC hours, so at half past it is the hour before. */
export const nearestHour = (t: number): number => Math.ceil(t - 0.5);
/** The hour on the time bar for a moment, limited to daytime. */
export function shownHour(clock: Clock, ms: number): number {
  const t = nearestHour(clock.t(ms));
  return clamp(dayOf(t), 0, DAYS - 1) * 24 + heldToDay(hourOf(t));
}
/** The hour a moment between two belongs to. */
export const wholeHour = (t: number): number => dayOf(t) * 24 + heldToDay(Math.round(hourOf(t)));
