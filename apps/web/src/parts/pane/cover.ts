/** What the pane and the bar of time cover of the map; it keeps its middle in the rest. */
export type Cover = readonly [below: number, beside: number];
let covers: Cover = [0, 0];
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
