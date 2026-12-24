/** The hours a screen shows. `t` counts hours from today's midnight at the place (see Clock in @av/feed). */
export const FIRST_HOUR = 6;
export const LAST_HOUR = 20;
export const HOURS: readonly number[] = Array.from({ length: LAST_HOUR - FIRST_HOUR + 1 }, (_, i) => FIRST_HOUR + i);
/** Days on the bar of time, today included. */
export const DAYS = 7;

export const dayOf = (t: number): number => Math.floor(t / 24);
export const hourOf = (t: number): number => ((t % 24) + 24) % 24;
export const heldToDay = (hour: number): number => Math.max(FIRST_HOUR, Math.min(LAST_HOUR, hour));
