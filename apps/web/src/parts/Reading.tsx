/** The values below a finger that moves along a drawing, on a plate above it. */
import type { ComponentChildren } from 'preact';
import { f } from '@av/sky/math';
import { useBeat } from './hooks.ts';

type Point = readonly [x: number, y: number];
interface Touched {
  /** Positions on the screen, px. */
  readonly finger: Point;
  /** The exact place of the values, if the drawing does not mark it. */
  readonly ring?: Point;
  readonly values: () => ComponentChildren;
}
let touched: Touched | null = null;
/** Shows the values until the call with null. The next beat draws them. */
export function pointAt(now: Touched | null): void {
  touched = now;
}
/** Distance of the plate above the finger, px. */
const OVER = 46;
const px = (value: number): string => `${f(value)}px`;
export function Reading() {
  useBeat();
  if (!touched) return null;
  const { finger, ring, values } = touched;
  return (
    <>
      <div class="callout reading" style={{ '--x': px(finger[0]), '--y': px(finger[1] - OVER) }}>
        {values()}
      </div>
      {ring && <i class="reading-ring" style={{ '--x': px(ring[0]), '--y': px(ring[1]) }} />}
    </>
  );
}
