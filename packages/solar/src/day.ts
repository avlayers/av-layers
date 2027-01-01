/** Sunrise and sunset. Apart from position.ts, so callers of solarPosition alone do not carry the horizon search. */
import { CROSSING_TOLERANCE_MS, EXTREMUM_TOLERANCE_MS, HORIZON_MAX_RANGE_MS, HORIZON_STEP_MS } from './parameters.js';
import { solarPosition } from './position.js';

/** How long after local midnight the sunset is searched for, ms: near 65° N in June it falls up to two hours after midnight. */
const SUNSET_SEARCH_MS = 26 * 3_600_000;

/** The sunrise of the local day `startMs` to `endMs` and the sunset after it, which can fall on the next date. Null where the sun does not rise that day and set. */
export function sunriseSunsetOfDay(latDeg: number, lonDeg: number, startMs: number, endMs: number): { sunrise: number; sunset: number } | null {
  const sun = sunriseSunsetInRange(latDeg, lonDeg, startMs, startMs + SUNSET_SEARCH_MS);
  return sun && sun.sunrise < endMs ? sun : null;
}

/**
 * Return both horizon crossings within one local day, with one-second precision.
 */
export function sunriseSunsetInRange(
  latDeg: number,
  lonDeg: number,
  startMs: number,
  endMs: number
): { sunrise: number; sunset: number } | null {
  if (
    ![startMs, endMs, latDeg, lonDeg].every(Number.isFinite) ||
    endMs <= startMs || endMs - startMs > HORIZON_MAX_RANGE_MS ||
    Math.abs(latDeg) > 90 ||
    !Number.isFinite(new Date(startMs).getTime()) ||
    !Number.isFinite(new Date(endMs).getTime())
  ) {
    return null;
  }
  const above = (ms: number) => solarPosition(latDeg, lonDeg, ms).isDaylight;
  const elevation = (ms: number) => solarPosition(latDeg, lonDeg, ms).elevationDeg;
  const refine = (a: number, b: number, rising: boolean) => {
    while (b - a > CROSSING_TOLERANCE_MS) {
      const mid = (a + b) / 2;
      if (above(mid) === rising) b = mid;
      else a = mid;
    }
    return Math.round((a + b) / 2);
  };
  const step = HORIZON_STEP_MS;
  const sample = (time: number) => {
    const { elevationDeg, isDaylight } = solarPosition(latDeg, lonDeg, time);
    return { time, elevation: elevationDeg, isDaylight };
  };
  const samples = [sample(startMs - step), sample(startMs)];
  for (let t = startMs + step; t < endMs; t += step) samples.push(sample(t));
  samples.push(sample(endMs), sample(endMs + step));
  const sampledCount = samples.length;
  for (let i = 1; i < sampledCount - 1; i++) {
    const previous = samples[i - 1]!, current = samples[i]!, next = samples[i + 1]!;
    const maximum = current.elevation >= previous.elevation && current.elevation > next.elevation;
    const minimum = current.elevation <= previous.elevation && current.elevation < next.elevation;
    if (!maximum && !minimum) continue;
    let a = previous.time, b = next.time;
    while (b - a > EXTREMUM_TOLERANCE_MS) {
      const left = a + (b - a) / 3, right = b - (b - a) / 3;
      if ((elevation(left) < elevation(right)) === maximum) a = left;
      else b = right;
    }
    const extremum = (a + b) / 2;
    if (extremum > startMs && extremum < endMs) samples.push(sample(extremum));
  }
  samples.sort((a, b) => a.time - b.time);
  let sunrise: number | null = null;
  let sunset: number | null = null;
  let prev = samples[1]!.isDaylight;
  for (let i = 2; i < samples.length - 1; i++) {
    const now = samples[i]!.isDaylight;
    if (now && !prev && sunrise === null) sunrise = refine(samples[i - 1]!.time, samples[i]!.time, true);
    if (!now && prev) sunset = refine(samples[i - 1]!.time, samples[i]!.time, false);
    prev = now;
  }
  return sunrise !== null && sunset !== null && sunset > sunrise ? { sunrise, sunset } : null;
}
