/** Which frames of a run stand for a moment. */
import type { PinnedBuild } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';

interface Frame {
  readonly id: string;
  /** Epoch ms. */
  readonly at: number;
  /** There are maps of it. */
  readonly shown: boolean;
}
/** What is known for the two frames around a moment. Mostly they are the same one. */
export interface Pair<T> {
  /** The air as it is: the nearest frame, the later one of two that are equally far. */
  readonly now: T;
  /** What falls and gusts in the time up to a frame: the first one that is not before the moment. */
  readonly next: T;
}
export type Moment = Pair<Frame>;
/** The one of the two that a layer is read from. */
export function sideOf<T>(layer: LayerId, { now, next }: Pair<T>, { manifest }: PinnedBuild): T {
  const support = manifest.descriptors.layers[layer]?.timeSupport;
  return support === 'interval-mean' || support === 'interval-maximum' ? next : now;
}
/** The longest step of a forecast. In a longer gap nothing is known, ms. */
const LONGEST_MS = 6 * 3_600_000;

interface Schedule {
  readonly frames: readonly Frame[];
  /** When the time of the first frame begins. */
  readonly from: number;
}
const schedules = new WeakMap<PinnedBuild, Schedule>();
function scheduleOf(build: PinnedBuild): Schedule {
  const held = schedules.get(build);
  if (held) return held;
  const { manifest } = build;
  const shown = new Set(renderedFrames(manifest).map(({ id }) => id));
  const schedule = {
    frames: manifest.frames.map(({ id, validTime }) => ({ id, at: Date.parse(validTime), shown: shown.has(id) })),
    from: Date.parse(manifest.frames[0]?.intervalStart ?? '')
  };
  schedules.set(build, schedule);
  return schedule;
}
/** Position of the first of rising frames that is not before a moment. */
function firstFrom(frames: readonly Frame[], ms: number): number {
  let low = 0;
  let high = frames.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (frames[middle]!.at < ms) low = middle + 1;
    else high = middle;
  }
  return low;
}
/** null before the run, after its end, and where it has a hole. */
export function momentIn(build: PinnedBuild, ms: number): Moment | null {
  const { frames, from } = scheduleOf(build);
  const i = firstFrom(frames, ms);
  const next = frames[i];
  const before = frames[i - 1];
  if (!next) return null;
  if (next.at === ms) return { now: next, next };
  if (!before) return ms > from ? { now: next, next } : null;
  if (next.at - before.at > LONGEST_MS) return null;
  return { now: ms - before.at < next.at - ms ? before : next, next };
}
