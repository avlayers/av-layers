/** The heights for the wind on the map, above the ground or above the sea. */
import type { WindHeight } from '@av/feed';
import { clamp } from '@av/sky/math';
import { S } from '../core/state.ts';

/** Range of the ruler, its lowest height that can be selected, and its step, m. */
export const RANGE = {
  ground: { from: 0, to: 3000, least: 100, step: 50 },
  sea: { from: 600, to: 3800, least: 800, step: 100 }
} as const;
/** The nearest step to a height, in the reference the pilot uses. */
export function heightAbove(metres: number): WindHeight {
  const kind = S.above ? 'ground' : 'sea';
  const { to, least, step } = RANGE[kind];
  return { kind, metres: clamp(Math.round(metres / step) * step, least, to) };
}
/** The next height up or down: launch height, the steps of the ruler, the top of the lift. */
export function heightBeside(height: WindHeight, by: 1 | -1): WindHeight {
  const { to, least, step } = RANGE[S.above ? 'ground' : 'sea'];
  if (!('metres' in height)) {
    const isLaunch = height.kind === 'launch';
    if (isLaunch === by > 0) return heightAbove(isLaunch ? least : to);
    return height;
  }
  const metres = height.metres + by * step;
  if (metres < least) return { kind: 'launch' };
  return metres > to ? { kind: 'top' } : heightAbove(metres);
}
/** Height of the ground without an open place, m. */
const USUAL_GROUND = 1000;
/** Switches between heights above the ground and above the sea. The wind on the map stays the same. */
export function turnHeights(): void {
  S.above = !S.above;
  const { height } = S.map;
  if (!('metres' in height)) return;
  const ground = S.site?.alt ?? USUAL_GROUND;
  S.map.height = heightAbove(height.metres + (S.above ? -ground : ground));
}
