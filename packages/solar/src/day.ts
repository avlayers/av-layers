import { sunriseSunsetInRange } from './position.js';

/** How long after local midnight the sunset is searched for, ms: near 65° N in June it falls up to two hours after midnight. */
const SUNSET_SEARCH_MS = 26 * 3_600_000;

/** The sunrise of the local day `startMs` to `endMs` and the sunset after it, which can fall on the next date. Null where the sun does not rise that day and set. */
export function sunriseSunsetOfDay(latDeg: number, lonDeg: number, startMs: number, endMs: number): { sunrise: number; sunset: number } | null {
  const sun = sunriseSunsetInRange(latDeg, lonDeg, startMs, startMs + SUNSET_SEARCH_MS);
  return sun && sun.sunrise < endMs ? sun : null;
}
