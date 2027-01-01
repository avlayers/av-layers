/** The frames of a run for a moment. */
import { hourlyFrameCount, type PinnedBuild } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import { perObject } from '@av/air/cache';
import { HOUR_MS } from '@av/air/math';

interface Frame {
  readonly id: string;
  /** Epoch ms. */
  readonly at: number;
  /** Has map tiles. */
  readonly shown: boolean;
  /** In the hourly map (`hourlyFrameCount`); later frames are the less certain outlook. */
  readonly hourly: boolean;
}
/** The two frames around a moment. They are often the same. */
export interface Pair<T> {
  /** The nearest frame, the later one of two at the same distance. For the state of the air. */
  readonly now: T;
  /** The first frame at or after the moment. For rain and gusts, which refer to the time before a frame. */
  readonly next: T;
}
export type Moment = Pair<Frame>;
const isInterval = (layer: LayerId, { manifest }: PinnedBuild): boolean => {
  const support = manifest.descriptors.layers[layer]?.timeSupport;
  return support === 'interval-mean' || support === 'interval-maximum';
};
/** The one of the two that a layer uses. */
export const sideOf = <T>(layer: LayerId, { now, next }: Pair<T>, build: PinnedBuild): T =>
  isInterval(layer, build) ? next : now;
/** Longest step between two frames, ms. A longer gap has no data. */
const LONGEST_MS = 6 * HOUR_MS;

interface Schedule {
  readonly frames: readonly Frame[];
  /** Start of the interval of the first frame. */
  readonly from: number;
  /** Start of the interval of each frame, by id. */
  readonly since: ReadonlyMap<string, number>;
}
const scheduleOf = perObject(({ manifest }: PinnedBuild): Schedule => {
  const shown = renderedFrames(manifest).length;
  const hourly = hourlyFrameCount(manifest);
  return {
    frames: manifest.frames.map(({ id, validTime }, index) => ({
      id,
      at: Date.parse(validTime),
      shown: index < shown,
      hourly: index < hourly
    })),
    from: Date.parse(manifest.frames[0]?.intervalStart ?? ''),
    since: new Map(manifest.frames.map(({ id, intervalStart }) => [id, Date.parse(intervalStart)]))
  };
});
/** The interval starts strictly after its lower bound. */
export const inInterval = (build: PinnedBuild, id: string, ms: number): boolean =>
  ms > (scheduleOf(build).since.get(id) ?? -Infinity);
/** The frame that a layer reads at a moment; null outside (intervalStart, intervalEnd] of a value before the frame ([data](../../../../docs/data.md)). */
export function sideAt<T extends { readonly id: string }>(
  layer: LayerId,
  pair: Pair<T>,
  build: PinnedBuild,
  ms: number
): T | null {
  if (!isInterval(layer, build)) return pair.now;
  return inInterval(build, pair.next.id, ms) ? pair.next : null;
}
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
