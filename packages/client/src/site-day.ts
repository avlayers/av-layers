/** Solar bounds and scheduled forecast times for one local calendar day. */
import { MINUTE_MS } from '@av/contracts/time';
import { solarPosition, sunriseSunsetOfDay } from '@av/solar';
import { frameStepMs, localMs, nextDay, timeZoneOffsetMinutesAt, zoneClock } from './client-time.ts';
import type { GeoPoint, PinnedBuild } from './client-types.ts';

/** `sun`: the day's sunrise and the sunset after it, which can fall on the next date; null where the sun does not rise or set. */
export function siteDay(day: string, timeZone: string, point: GeoPoint) {
  const start = localMs(day, 0, timeZone), end = localMs(nextDay(day), 0, timeZone);
  const sun = sunriseSunsetOfDay(point.lat, point.lon, start, end);
  const isUp = (ms: number) => solarPosition(point.lat, point.lon, ms).isDaylight;
  // Before sunrise the sun is up only when the last day's sunset falls after this midnight.
  const lateDusk = sun !== null && isUp(start);
  const daylight = (ms: number) => ms >= start && ms < end && (sun ? (ms < sun.sunrise ? lateDusk && isUp(ms) : ms <= sun.sunset) : isUp(ms));
  return { start, end, daylight, sun };
}

/** Match a local clock across dates. Keep its original UTC offset on a fold, skip a missing wall time. */
export function comparisonInstant(day: string, selectedMs: number, timeZone: string): number {
  const local = zoneClock(selectedMs, timeZone);
  if (!local) return NaN;
  if (local.day === day) return selectedMs;
  const wall = Date.parse(day + 'T00:00:00Z') + local.minute * MINUTE_MS;
  const sameOffset = wall - timeZoneOffsetMinutesAt(selectedMs, timeZone) * MINUTE_MS;
  if (zoneClock(sameOffset, timeZone)?.minute === local.minute) return sameOffset;
  const target = localMs(day, local.minute, timeZone), clock = zoneClock(target, timeZone);
  return clock?.day === day && clock.minute === local.minute ? target : NaN;
}

/** Count daylight slots across both horizon edges and gaps, anchored to the published cadence. */
export function expectedDaylight(day: ReturnType<typeof siteDay>, build: PinnedBuild): number {
  const { manifest } = build, frames = manifest.frames, first = frames[0];
  if (!first) return 0;
  let expected = 0;
  const count = (anchor: number, start: number, end: number, step: number) => {
    const from = anchor + Math.ceil((Math.max(day.start, start) - anchor) / step) * step;
    for (let ms = from; ms < Math.min(day.end, end); ms += step) if (day.daylight(ms)) expected++;
  };
  const firstMs = Date.parse(first.validTime);
  count(firstMs, day.start, firstMs, frameStepMs(manifest, first));
  for (const [i, frame] of frames.entries()) {
    const next = frames[i + 1], at = Date.parse(frame.validTime);
    if (at >= day.end) break;
    const end = next ? Date.parse(next.validTime) : day.end;
    if (end > day.start) count(at, at, end, frameStepMs(manifest, next ?? frame));
  }
  return expected;
}
