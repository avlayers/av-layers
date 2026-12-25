/** Heights the wind on the map can be asked for: above the ground, or above the sea. */
import type { WindHeight } from '@av/feed';
import { clamp } from '@av/sky/math';
import { S } from '../core/state.ts';

/** The ruler goes from one to the other, m; `least` is the lowest that can be picked. */
export const RANGE = {
  ground: { from: 0, to: 3000, least: 100, step: 50 },
  sea: { from: 600, to: 3800, least: 800, step: 100 }
} as const;
/** The way this pilot counts heights, in round steps. */
export function heightAbove(metres: number): WindHeight {
  const kind = S.above ? 'ground' : 'sea';
  const { to, least, step } = RANGE[kind];
  return { kind, metres: clamp(Math.round(metres / step) * step, least, to) };
}
/** One step up or down: from launch height over every round height to the top of the lift. */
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
/** Stands for the ground where no place is open, m. */
const USUAL_GROUND = 1000;
/** Counts heights from the ground instead of from the sea, or back. The same wind stays on the map. */
export function turnHeights(): void {
  S.above = !S.above;
  const { height } = S.map;
  if (!('metres' in height)) return;
  const ground = S.site?.alt ?? USUAL_GROUND;
  S.map.height = heightAbove(height.metres + (S.above ? -ground : ground));
}
