/** The frames of a run for a moment. */
import type { PinnedBuild } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import { perObject } from '@av/sky/cache';
import { HOUR_MS } from '@av/sky/math';

interface Frame {
  readonly id: string;
  /** Epoch ms. */
  readonly at: number;
  /** Has map tiles. */
  readonly shown: boolean;
}
/** The two frames around a moment. They are often the same. */
export interface Pair<T> {
  /** The nearest frame, the later one of two at the same distance. For the state of the air. */
  readonly now: T;
  /** The first frame at or after the moment. For rain and gusts, which refer to the time before a frame. */
  readonly next: T;
}
export type Moment = Pair<Frame>;
/** The one of the two that a layer uses. */
export function sideOf<T>(layer: LayerId, { now, next }: Pair<T>, { manifest }: PinnedBuild): T {
  const support = manifest.descriptors.layers[layer]?.timeSupport;
  return support === 'interval-mean' || support === 'interval-maximum' ? next : now;
}
/** Longest step between two frames, ms. A longer gap has no data. */
const LONGEST_MS = 6 * HOUR_MS;

interface Schedule {
  readonly frames: readonly Frame[];
  /** Start of the interval of the first frame. */
  readonly from: number;
}
const scheduleOf = perObject(({ manifest }: PinnedBuild): Schedule => {
  const shown = new Set(renderedFrames(manifest).map(({ id }) => id));
  return {
    frames: manifest.frames.map(({ id, validTime }) => ({ id, at: Date.parse(validTime), shown: shown.has(id) })),
    from: Date.parse(manifest.frames[0]?.intervalStart ?? '')
  };
});
/** Index of the first frame at or after a moment. The frames are in ascending order. */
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
/** Null before the run, after its end, and in gaps. */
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

/** Frames for any moment in [start, end), including the nearest and interval frames across midnight. */
export function frameRange(build: PinnedBuild, start: number, end: number) {
  const { frames } = scheduleOf(build);
  const first = momentIn(build, start)?.now.at ?? start;
  const last = momentIn(build, end - 1)?.next.at ?? end - 1;
  return { from: firstFrom(frames, first), until: firstFrom(frames, last + 1) } as const;
}
export type FrameRange = ReturnType<typeof frameRange>;
