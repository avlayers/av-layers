/** XC days start at 03:00 solar time. The map passes its zone's central longitude. */
import { HOUR_MS, DAY_MS } from './time.js';
const ROLLOVER = 3, ZONES = 24;
/**
 * Solar hours at noon on the clock that keep its side of the date line. Adak's own clock has 9 in summer,
 * and Kiritimati by New Zealand's clock has 14 in winter. Uninhabited St Matthew Island has 8.
 */
const CLOCK_NOON = [9, 14] as const;
const offset = (lonDeg: number) => (lonDeg / 15 - ROLLOVER) * HOUR_MS;

/** A date on the map clock. */
export interface XcDay {
  /** Days since 1970-01-01. */
  readonly date: number;
  /** Noon of the date on the clock, epoch milliseconds. */
  readonly noonMs: number;
}

export function solarDayIndex(lonDeg: number, refMs: number): number {
  return Math.floor((refMs + offset(lonDeg)) / DAY_MS);
}

/** The solar day that shows `day` in a 15° zone, -12 to 12. Zones by the clock keep its side of the date line. */
export function xcDayIndex(zone: number, { date, noonMs }: XcDay): number {
  const solarHour = (((noonMs / HOUR_MS + zone) % ZONES) + ZONES) % ZONES;
  if (solarHour >= CLOCK_NOON[0] && solarHour <= CLOCK_NOON[1]) return solarDayIndex(zone * 15, noonMs);
  // Zones -12 and 12 are one meridian.
  return zone === -12 ? date - 1 : date;
}

/** The half-open UTC window and solar noon in epoch milliseconds. */
export function solarDayWindow(lonDeg: number, refMs: number) {
  const index = solarDayIndex(lonDeg, refMs);
  const startMs = index * DAY_MS - offset(lonDeg);
  return { index, startMs, endMs: startMs + DAY_MS, noonMs: startMs + (12 - ROLLOVER) * HOUR_MS };
}

/** The window of a solar day in a 15° zone, -12 to 12. */
export const zoneDayWindow = (zone: number, index: number) => solarDayWindow(zone * 15, index * DAY_MS - offset(zone * 15));
