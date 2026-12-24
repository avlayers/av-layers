/** Which frame of a run stands for a moment. */
import type { PinnedBuild } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';

const HOUR_MS = 3_600_000;
/** Longest step of a forecast, hours. */
const LONGEST = 6;
interface Schedule {
  readonly ids: readonly string[];
  readonly times: readonly number[];
  readonly shown: ReadonlySet<string>;
}
const schedules = new WeakMap<PinnedBuild, Schedule>();
function scheduleOf(build: PinnedBuild): Schedule {
  const held = schedules.get(build);
  if (held) return held;
  const { frames } = build.manifest;
  const schedule = {
    ids: frames.map(({ id }) => id),
    times: frames.map(({ validTime }) => Date.parse(validTime)),
    shown: new Set(renderedFrames(build.manifest).map(({ id }) => id))
  };
  schedules.set(build, schedule);
  return schedule;
}

export interface Frame {
  readonly id: string;
  readonly at: number;
  /** Hours it stands for. */
  readonly span: number;
  /** There are maps of it. */
  readonly shown: boolean;
}
/** Position of the nearest of rising times. */
function nearest(times: readonly number[], ms: number): number {
  let low = 0;
  let high = times.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (times[middle]! < ms) low = middle + 1;
    else high = middle;
  }
  return low > 0 && ms - times[low - 1]! <= times[low]! - ms ? low - 1 : low;
}
/** The nearest frame, no further away than half its own step. */
export function frameAt(build: PinnedBuild, ms: number): Frame | null {
  const { ids, times, shown } = scheduleOf(build);
  if (!times.length) return null;
  const i = nearest(times, ms);
  const at = times[i]!;
  const steps = [at - (times[i - 1] ?? -Infinity), (times[i + 1] ?? Infinity) - at].filter(Number.isFinite);
  const span = Math.max(1, Math.round(Math.min(...steps, LONGEST * HOUR_MS) / HOUR_MS));
  if (Math.abs(at - ms) > (span * HOUR_MS) / 2) return null;
  return { id: ids[i]!, at, span, shown: shown.has(ids[i]!) };
}
