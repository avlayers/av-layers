/** XC days begin at 03:00 local solar time. The reach map supplies a zone centre, the solver an exact longitude. */
const ROLLOVER_HOUR = 3;
const HOUR_MS = 3_600_000, DAY_MS = 24 * HOUR_MS;
const offsetMs = (lonDeg: number) => (lonDeg / 15 - ROLLOVER_HOUR) * HOUR_MS;

export function solarDayIndex(lonDeg: number, refMs: number): number {
  return Math.floor((refMs + offsetMs(lonDeg)) / DAY_MS);
}

/** UTC milliseconds for solar noon and the half-open interval containing refMs. */
export function solarDayWindow(lonDeg: number, refMs: number) {
  const index = solarDayIndex(lonDeg, refMs);
  const startMs = index * DAY_MS - offsetMs(lonDeg);
  return { index, startMs, noonMs: startMs + (12 - ROLLOVER_HOUR) * HOUR_MS, endMs: startMs + DAY_MS };
}
