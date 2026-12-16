import { sunriseSunsetInRange } from '@av/solar';
import { localTimeFromMs, nearestFrameIndexForDay } from './day-scale';
import { localMs, nextDay } from './hour-scale';
import type { TimelineFrame } from './timeline-model';

/** The hour a site pick moves to: 13:00 local, when thermals usually peak. */
export const ARRIVAL_HOUR = 13;

/**
 * The frame a site pick moves to on the selected day: the one nearest 13:00, or the first from now when
 * that day is today and 13:00 has passed. -1 when the selected frame's day has no frames.
 * @internal
 */
export function arrivalFrameIndex(frames: readonly TimelineFrame[], selected: number, timeZone: string, nowMs: number): number {
  const at = frames[selected], day = at ? localTimeFromMs(Date.parse(at.validTime), timeZone)?.day : undefined;
  if (!day) return -1;
  const indices = frames.flatMap((frame, index) => localTimeFromMs(Date.parse(frame.validTime), timeZone)?.day === day ? [index] : []);
  const now = localTimeFromMs(nowMs, timeZone);
  if (now?.day === day && now.hour * 60 + now.minute > ARRIVAL_HOUR * 60) {
    // Never an hour that has passed: the first frame from now, else the day's last.
    return indices.find(index => Date.parse(frames[index]!.validTime) >= nowMs) ?? indices.at(-1)!;
  }
  return nearestFrameIndexForDay(frames, indices, timeZone, ARRIVAL_HOUR, 0);
}

const HOUR_MS = 3_600_000;

/**
 * The hour a first visit opens on at a place (`lat`, `lon`, its `timeZone`): 13:00 today before then, 13:00 tomorrow
 * once under 2.5 h of daylight is left, else null (now). Rounded to the whole UTC hour, so a half-hour zone meets an hourly frame.
 */
export function firstVisitTime(lat: number, lon: number, timeZone: string, nowMs: number): string | null {
  const today = localTimeFromMs(nowMs, timeZone)?.day;
  if (!today) return null;
  const tomorrow = nextDay(today), arrival = (day: string) => localMs(day, ARRIVAL_HOUR * 60, timeZone);
  const sun = sunriseSunsetInRange(lat, lon, localMs(today, 0, timeZone), localMs(tomorrow, 0, timeZone));
  const target = sun && nowMs > sun.sunset - 2.5 * HOUR_MS ? arrival(tomorrow) : nowMs < arrival(today) ? arrival(today) : null;
  return target === null ? null : new Date(Math.round(target / HOUR_MS) * HOUR_MS).toISOString().replace('.000Z', 'Z');
}
