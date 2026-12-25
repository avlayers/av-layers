/** The heights at which a wing flies along a route, m above the sea. */

export interface FlyingHeights {
  /** The least height over the ground. */
  readonly floor: number;
  /** A climb starts at `low` and ends at `high`. */
  readonly low: number;
  readonly high: number;
}
/** Least height above the ground, m. */
export const LOW = 200;
/** A climb ends this far below the top of the lift, and starts at most this far below its end, m. */
const UNDER_TOP = 100;
const USED = 900;
/** Least height of a climb, m. */
const LEAST = 100;
export function flyingHeights(ground: number, top: number | null): FlyingHeights {
  const floor = ground + LOW;
  const high = Math.max(floor + LEAST, (top ?? ground) - UNDER_TOP);
  return { floor, low: Math.max(floor, high - USED), high };
}
export const meanHeight = ({ low, high }: FlyingHeights): number => (low + high) / 2;
