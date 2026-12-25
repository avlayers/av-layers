/** The wind relative to a slope. */
import { angleBetween } from './math.ts';

/** Where a wind at launch comes from: up the slope, across it, or over the ridge. */
export type Side = 'front' | 'side' | 'behind';
/** Angles to the direction of the slope from which a wind is across, and from which it comes from behind, degrees. */
const ACROSS = 60;
const BEHIND = 101.5;
/** `faces` is the direction of the slope, null without one. */
export function sideOf(from: number, faces: number | null): Side {
  const angle = faces === null ? 0 : angleBetween(from, faces);
  if (angle > BEHIND) return 'behind';
  return angle < ACROSS ? 'front' : 'side';
}
