import { localTimeFromMs, nearestFrameIndexForDay } from './day-scale';
import type { TimelineFrame } from './timeline-model';

/** Keyboard time steps shared by the global shortcuts and the focused Clock, so a key means the same either way. */

/** The frame `step` frames from `index`, clamped to the run. */
export function stepFrameIndex(frames: readonly { validTime: string }[], index: number, step: number): number {
  if (!frames.length) return -1;
  return Math.max(0, Math.min(frames.length - 1, index + step));
}

/**
 * The frame at the same local clock `step` civil days away in `timeZone`, as the day chips pick it; a day without
 * frames is skipped, and past the run's ends the selection stays. -1 without a selection.
 */
export function stepDayIndex(frames: readonly TimelineFrame[], index: number, step: number, timeZone: string): number {
  const from = frames[index], local = from && localTimeFromMs(Date.parse(from.validTime), timeZone);
  if (!local || !step) return from ? index : -1;
  const days = new Map<string, number[]>();
  frames.forEach((frame, i) => {
    const day = localTimeFromMs(Date.parse(frame.validTime), timeZone)?.day;
    if (day) days.set(day, [...days.get(day) ?? [], i]);
  });
  // Calendar arithmetic on the date itself: 24 elapsed hours can stay on the same local day across a DST change.
  const [y, m, d] = local.day.split('-').map(Number) as [number, number, number];
  const keys = [...days.keys()], first = keys[0]!, last = keys.at(-1)!;
  for (let k = step; ; k += Math.sign(step)) {
    const day = new Date(Date.UTC(y, m - 1, d + k)).toISOString().slice(0, 10);
    if (day > last || day < first) return index;
    const indices = days.get(day);
    if (indices) return nearestFrameIndexForDay(frames, indices, timeZone, local.hour, local.minute);
  }
}
