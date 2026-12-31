/** Hours and days. `t` is in hours since midnight today at the place (`Clock`), and `hours` are those of a day in ascending order. */
import { clamp } from '@av/air/math';

type Hours = readonly number[];
export const dayOf = (t: number): number => Math.floor(t / 24);
export const hourOf = (t: number): number => ((t % 24) + 24) % 24;
/** The hour that represents a whole day. */
export const MIDDAY = 13;
export const noonOf = (day: number): number => day * 24 + MIDDAY;
/** Whether a drawing of these hours has the time. */
export const isInDay = (hours: Hours, hour: number): boolean => hour >= hours[0]! - 0.5 && hour <= hours.at(-1)! + 0.5;
export const heldTo = (hours: Hours, hour: number): number => clamp(hour, hours[0]!, hours.at(-1)!);
/** The nearest full hour, the later one at half past. */
export const nearestHour = (t: number): number => Math.floor(t + 0.5);
/** The nearest of the hours of its day, as a time. */
export const wholeHour = (hours: Hours, t: number): number => dayOf(t) * 24 + heldTo(hours, nearestHour(hourOf(t)));
/** The hours of a day side by side, each one wide: the middle of an hour from the left edge of the day, and the hour at such a place. */
export const offsetOf = (hours: Hours, hour: number): number => hour - hours[0]! + 0.5;
export const hourAtOffset = (hours: Hours, offset: number): number => offset + hours[0]! - 0.5;
