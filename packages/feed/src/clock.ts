import { aheadOf } from './zone.ts';

/**
 * Time at a place. `t` counts hours from the local midnight that began today: 26.5 is half past two tomorrow, −3 is nine last night.
 * Screens work in `t`, the feed in epoch ms; only this file knows about zones and the days a clock is put forward or back.
 */
export interface Clock {
  readonly zone: string;
  readonly now: number;
  ms(t: number): number;
  t(ms: number): number;
  /** The date of a day counted from today, `YYYY-MM-DD`. */
  date(day: number): string;
  /** The other way round: which day a date is, counted from today. */
  day(date: string): number;
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

export function clockAt(zone: string, nowMs: number): Clock {
  /* what the clocks there show, written as if it were UTC; `first` is the midnight that began today */
  const shown = (ms: number): number => ms + aheadOf(ms, zone);
  const dayOf = (wall: number): number => Math.floor(wall / DAY_MS);
  const first = dayOf(shown(nowMs)) * DAY_MS;
  const t = (ms: number): number => Math.floor((shown(ms) - first) / MINUTE_MS) / 60;
  return {
    zone,
    now: t(nowMs),
    t,
    ms(at) {
      const wall = first + Math.round((at * HOUR_MS) / MINUTE_MS) * MINUTE_MS;
      const a = wall - aheadOf(wall, zone);
      const b = wall - aheadOf(a, zone);
      const early = Math.min(a, b);
      const late = Math.max(a, b);
      /* an hour that comes twice means the first; one that is jumped over, the moment before the jump on the same day */
      if (shown(early) === wall) return early;
      return shown(late) === wall || dayOf(shown(early)) !== dayOf(wall) ? late : early;
    },
    date: day => new Date(first + day * DAY_MS).toISOString().slice(0, 10),
    day: date => (Date.parse(date) - first) / DAY_MS
  };
}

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
