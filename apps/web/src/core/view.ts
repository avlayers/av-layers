/** The visible part of the map. */
import type { Box } from '@av/pilot';
import { S } from './state.ts';

let box: Box | null = null;
let isMoving = false;
/** Called by the map after every movement, with its extent in world units. */
export function setView(view: Box, moves: boolean): void {
  box = view;
  isMoving = moves;
}
export const isMapMoving = (): boolean => isMoving;
/** Half of the assumed extent before the map is drawn, world units. */
const HALF = { x: 200, y: 300 };
export const viewBox = (): Box => {
  const { x, y } = S.map;
  return box ?? [x - HALF.x, y - HALF.y, x + HALF.x, y + HALF.y];
};
