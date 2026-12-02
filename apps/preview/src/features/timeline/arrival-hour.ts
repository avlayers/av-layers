import { localTimeFromMs, nearestFrameIndexForDay } from './day-scale';
import type { TimelineFrame } from './timeline-model';

/** The hour a site pick moves to: 13:00 local, when thermals usually peak. */
export const ARRIVAL_HOUR = 13;

/**
 * The frame a site pick moves to on the selected day: the one nearest 13:00, or the first from now when
 * that day is today and 13:00 has passed. -1 when the selected frame's day has no frames.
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

/** Minute of the local day, or null for an unreadable time. */
export function localMinuteOfDay(validTime: string, timeZone: string): number | null {
  const local = localTimeFromMs(Date.parse(validTime), timeZone);
  return local ? local.hour * 60 + local.minute : null;
}
