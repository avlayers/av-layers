import type { WeekScale } from './week-scale';

/** Pointer state for one press on the rail: a scrub, a tap, or a touch held to peek at another day. */
interface Gesture {
  /** Captured pointer id; null between gestures. */
  pointer: number | null;
  /** A touch: it seeks only once it travels or lifts as a tap, and a held press can peek. */
  touch: boolean;
  /** Selected index when the pointer went down. */
  startIndex: number;
  /** Week scale frozen at pointer-down so nothing moves under the finger. */
  scale: WeekScale | null;
  originX: number;
  originY: number;
  lastX: number;
  /** True once the pointer travels far enough to count as a drag. */
  moved: boolean;
  /** True once the gesture changed the selected index. */
  changed: boolean;
  /** Unsnapped playhead instant while scrubbing. */
  scrubMs: number | null;
  /** Frame the held touch previews; -1 when not peeking. */
  peek: number;
  peekTimer: ReturnType<typeof setTimeout> | null;
  /** Bumped on every start and invalidation; callbacks compare it to detect a superseded gesture. */
  version: number;
}

/** Horizontal travel that turns a touch press into a scrub. */
const TOUCH_SLOP_PX = 4;

export function createGesture(): Gesture {
  return {
    pointer: null, touch: false, startIndex: -1, scale: null, originX: Number.NaN, originY: Number.NaN, lastX: Number.NaN,
    moved: false, changed: false, scrubMs: null, peek: -1, peekTimer: null, version: 0
  };
}

/** End the current gesture's per-pointer state. The caller closes the peek and cancels the pending scene. */
export function clearGesture(gesture: Gesture): void {
  if (gesture.peekTimer !== null) clearTimeout(gesture.peekTimer);
  Object.assign(gesture, createGesture(), { version: gesture.version + 1 });
}

/** A mouse drags from its first pixel; a touch from `TOUCH_SLOP_PX` sideways. */
export function pointerTravelled(gesture: Gesture, clientX: number): boolean {
  return gesture.moved || Math.abs(clientX - gesture.originX) >= (gesture.touch ? TOUCH_SLOP_PX : 1);
}
