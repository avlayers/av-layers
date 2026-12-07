import { timeZoneOffsetMinutesAt, zoneDateKey } from '@av/client';
import type { TimelineFrame } from './timeline-model';

/** Local days for the timeline: civil day grouping and frame lookup by local clock time. */
interface LocalTime { day: string; hour: number; minute: number }
export interface DayGroup { day: string; indices: number[] }

export const DAY_MS = 86_400_000;

/** Civil date and clock of `ms` in IANA `timeZone`, using that instant's own offset. */
export function localTimeFromMs(ms: number, timeZone: string): LocalTime | null {
  if (!Number.isFinite(ms)) return null;
  const shifted = new Date(ms + timeZoneOffsetMinutesAt(ms, timeZone) * 60_000);
  const day = shifted.toISOString().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? { day, hour: shifted.getUTCHours(), minute: shifted.getUTCMinutes() } : null;
}

export function nearestFrameIndexForDay(frames: readonly TimelineFrame[], indices: readonly number[], timeZone: string, hour: number, minute: number): number {
  if (!indices.length) return -1;
  const target = hour * 60 + minute;
  let best = indices[0]!, bestDist = Infinity, bestMs = Infinity;
  for (const index of indices) {
    const frame = frames[index];
    if (!frame) continue;
    const ms = Date.parse(frame.validTime), local = localTimeFromMs(ms, timeZone);
    if (!local) continue;
    const dist = Math.abs(local.hour * 60 + local.minute - target);
    if (dist < bestDist || (dist === bestDist && ms < bestMs)) { best = index; bestDist = dist; bestMs = ms; }
  }
  return best;
}

/** Every local day from the first to the last frame, including empty gap days. */
export function localDayGroups(frames: readonly TimelineFrame[], timeZone: string): DayGroup[] {
  const present = new Map<string, number[]>();
  frames.forEach((frame, index) => {
    const day = zoneDateKey(Date.parse(frame.validTime), timeZone);
    if (!day) return;
    const indices = present.get(day);
    if (indices) indices.push(index);
    else present.set(day, [index]);
  });
  const keys = [...present.keys()].sort();
  const first = keys[0], last = keys.at(-1);
  if (!first || !last) return [];
  const start = Date.parse(`${first}T00:00:00Z`), end = Date.parse(`${last}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return [];
  const groups: DayGroup[] = [];
  for (let time = start; time <= end; time += DAY_MS) groups.push({ day: new Date(time).toISOString().slice(0, 10), indices: present.get(new Date(time).toISOString().slice(0, 10)) ?? [] });
  return groups;
}
