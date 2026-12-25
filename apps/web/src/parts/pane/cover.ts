/** The part of the map under the pane and the time bar, px. The map keeps its centre in the rest. */
export type Cover = readonly [below: number, beside: number];
let covers: Cover = [0, 0];
/** Less of the map than this above the pane cannot be used, px. */
const MIN_FREE = 40;
export const leavesNoMap = (below: number, screen: number): boolean => screen - below < MIN_FREE;
const listeners = new Set<(...cover: Cover) => void>();
export const onCover = (listener: (...cover: Cover) => void): void => {
  listeners.add(listener);
};
export const covered = (): Cover => covers;
export function cover(below: number, beside = 0): void {
  if (below === covers[0] && beside === covers[1]) return;
  covers = [below, beside];
  for (const listener of listeners) listener(below, beside);
}
