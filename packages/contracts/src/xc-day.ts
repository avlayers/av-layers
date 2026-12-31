/** XC days start at 03:00 solar time. The map passes its zone's central longitude. */
import { HOUR_MS, DAY_MS } from './time.js';
const ROLLOVER = 3;
const offset = (lonDeg: number) => (lonDeg / 15 - ROLLOVER) * HOUR_MS;

export function solarDayIndex(lonDeg: number, refMs: number): number {
  return Math.floor((refMs + offset(lonDeg)) / DAY_MS);
}

/** The half-open UTC window and solar noon in epoch milliseconds. */
export function solarDayWindow(lonDeg: number, refMs: number) {
  const index = solarDayIndex(lonDeg, refMs);
  const startMs = index * DAY_MS - offset(lonDeg);
  return { index, startMs, endMs: startMs + DAY_MS, noonMs: startMs + (12 - ROLLOVER) * HOUR_MS };
}
