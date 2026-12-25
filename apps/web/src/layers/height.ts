/** The heights for the wind on the map, above the ground or above the sea. */
import { LOWEST_WIND, type WindHeight } from '@av/feed';
import { clamp } from '@av/sky/math';
import { S } from '../core/state.ts';

/** Range of the ruler, its lowest height that can be selected, and its step, m. */
export const RANGE = {
  ground: { from: 0, to: 3000, min: LOWEST_WIND.metres, step: 50 },
  sea: { from: 600, to: 3800, min: 800, step: 100 }
} as const;
/** What the pilot measures heights from. */
export const reference = (): keyof typeof RANGE => (S.above ? 'ground' : 'sea');
/** The nearest step to a height in this reference. */
export function heightAbove(metres: number): WindHeight {
  const kind = reference();
  const { to, min, step } = RANGE[kind];
  return { kind, metres: clamp(Math.round(metres / step) * step, min, to) };
}
/** The lowest height is above the ground in both references. */
export const isLowest = (height: WindHeight): boolean =>
  height.kind === 'ground' && height.metres === LOWEST_WIND.metres;
/** The next height up or down: the lowest one, the steps of the ruler, the top of the lift. */
export function heightBeside(height: WindHeight, by: 1 | -1): WindHeight {
  const { to, min, step } = RANGE[reference()];
  if (height.kind === 'top') return by > 0 ? height : heightAbove(to);
  if (isLowest(height) && reference() === 'sea') return by > 0 ? heightAbove(min) : height;
  const metres = height.metres + by * step;
  if (metres < min) return LOWEST_WIND;
  return metres > to ? { kind: 'top' } : heightAbove(metres);
}
/** Height of the ground without an open place, m. */
const USUAL_GROUND = 1000;
/** Switches between heights above the ground and above the sea. The wind on the map stays the same. */
export function turnHeights(): void {
  S.above = !S.above;
  const { height } = S.map;
  if (height.kind === 'top' || isLowest(height)) return;
  const ground = S.site?.alt ?? USUAL_GROUND;
  S.map.height = heightAbove(height.metres + (S.above ? -ground : ground));
}
