/** The visible part of the map. */
import type { Box } from '@av/pilot';
import { S } from './state.ts';

let box: Box | null = null;
let isMoving = false;
let step = 0;
/** Called by the map after every movement, with its extent and the distance between two samples, world units. */
export function setView(view: Box, moves: boolean, sampled: number): void {
  box = view;
  isMoving = moves;
  step = sampled;
}
export const isMapMoving = (): boolean => isMoving;
/** Distance between two places at which the map reads its colours and storms. */
export const viewStep = (): number => step;
/** Half of the assumed extent before the map is drawn, world units. */
const HALF = { x: 200, y: 300 };
export const viewBox = (): Box => {
  const { x, y } = S.map;
  return box ?? [x - HALF.x, y - HALF.y, x + HALF.x, y + HALF.y];
};
