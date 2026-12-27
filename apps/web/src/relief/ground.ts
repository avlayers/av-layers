/** The two squares of the ground in the 3D view: a fine one around the subject, and a wide one to the horizon. */
import { FINE, WIDE, type World } from '@av/map/relief';
import type { Area } from '../core/view.ts';

/** Side, and distance between two samples of a layer, world units. */
const PARTS = { fine: { side: FINE, step: 4 }, wide: { side: WIDE, step: 16 } } as const;
export type Part = keyof typeof PARTS;
export const areaOf = (world: World, part: Part): Area => {
  const { side, step } = PARTS[part];
  return { box: world.box(side), step };
};
