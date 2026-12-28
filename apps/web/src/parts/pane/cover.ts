import { NO_SIDES, type Size } from '@av/map';

/**
 * What of the map is under the pane and the time bar, px. The map has its centre in the middle of what `below` and `beside` leave. In the wide
 * layout it stays in place `behind` the list and the pane.
 */
export type Cover = Required<Pick<Size, 'below' | 'beside' | 'behind'>>;
export const NOTHING: Cover = { below: 0, beside: 0, behind: NO_SIDES };
let covers = NOTHING;
/** Less of the map than this above the pane cannot be used, px. */
const MIN_FREE = 40;
export const leavesNoMap = (below: number, screen: number): boolean => screen - below < MIN_FREE;
const listeners = new Set<(cover: Cover) => void>();
export const onCover = (listener: (cover: Cover) => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const covered = (): Cover => covers;
export function cover(next: Cover): void {
  const { below, beside, behind } = covers;
  const isSame = (['left', 'right', 'down'] as const).every(side => next.behind[side] === behind[side]);
  if (isSame && next.below === below && next.beside === beside) return;
  covers = next;
  for (const listener of listeners) listener(next);
}
