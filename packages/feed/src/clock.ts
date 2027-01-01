import { DAY_MS, HOUR_MS, MINUTE_MS } from '@av/air/math';
import type { Reading } from './reading.ts';
import { aheadOf } from './zone.ts';

/**
 * Local time at a place. `t` is in hours since the local midnight at the start of today: 26.5 is 02:30 tomorrow, −3 is 21:00 yesterday.
 * Views use `t` and the feed uses epoch ms. Time zones and daylight saving time are handled only here and in `zone-name.ts`.
 */
export interface Clock {
  readonly zone: string;
  /** The state of an unknown time zone. The clock then has the one of the device. */
  readonly lack?: Reading<never>;
  readonly now: number;
  /** Preserve sub-minute arrivals when sampling weather. Only the display clock rounds down to minutes. */
  ms(t: number): number;
  t(ms: number): number;
  /** The date of a day, counted from today, as `YYYY-MM-DD`. */
  date(day: number): string;
  /** The day of a date, counted from today. */
  day(date: string): number;
}

/** The midnight at the start of the day of a moment, in hours of the clock. */
export const midnightOf = (clock: Clock, ms: number): number => Math.floor(clock.t(ms) / 24) * 24;

export function clockAt(zone: string, nowMs: number): Clock {
  /* the local clock time, written as if it were UTC; `first` is the midnight at the start of today */
  const shown = (ms: number): number => ms + aheadOf(ms, zone);
  const dayOf = (wall: number): number => Math.floor(wall / DAY_MS);
  const nowOffset = aheadOf(nowMs, zone);
  const first = dayOf(nowMs + nowOffset) * DAY_MS;
  const t = (ms: number): number => Math.floor((shown(ms) - first) / MINUTE_MS) / 60;
  return {
    zone,
    now: t(nowMs),
    t,
    ms(at) {
      const wall = first + Math.round(at * HOUR_MS);
      const guess = wall - nowOffset;
      const a = wall - aheadOf(guess, zone);
      const b = a === guess ? a : wall - aheadOf(a, zone);
      const c = b === a ? wall - aheadOf(a - 2 * HOUR_MS, zone) : a;
      const early = Math.min(a, b, c);
      const late = Math.max(a, b, c);
      /* an hour that occurs twice is the first one; an hour that is skipped is the moment before the change on the same day */
      if (shown(early) === wall) return early;
      return shown(late) === wall || dayOf(shown(early)) !== dayOf(wall) ? late : early;
    },
    date: day => new Date(first + day * DAY_MS).toISOString().slice(0, 10),
    day: date => (Date.parse(date) - first) / DAY_MS
  };
}

/** The clock of the device, for a place whose time zone is not known. */
export const deviceClock = (nowMs: number, lack: Reading<never>): Clock => ({
  ...clockAt(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', nowMs),
  lack
});

/** The hour of the day at a moment. */
export const hourOfDay = (clock: Clock, ms: number): number => ((clock.t(ms) % 24) + 24) % 24;

const names = (length: 'short' | 'long') => new Intl.DateTimeFormat('en-GB', { weekday: length, timeZone: 'UTC' });
const SHORT = names('short');
const LONG = names('long');
interface DayName {
  /** `Thu`, `Thursday`, and the day of the month. */
  readonly short: string;
  readonly long: string;
  readonly number: number;
  readonly isWeekend: boolean;
}
export function dayName(date: string): DayName {
  const at = new Date(`${date}T12:00:00Z`);
  const isWeekend = at.getUTCDay() % 6 === 0;
  return { short: SHORT.format(at), long: LONG.format(at), number: at.getUTCDate(), isWeekend };
}
