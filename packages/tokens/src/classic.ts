/** Top of lift on the classic style. Loaded with the style, so other styles do not carry the published palette. */
import { LIFT_COLORS, LIFT_EDGES } from '@av/contracts/lift-palette';
import type { Scale } from './scales.ts';

/** The published palette from its second edge, 300 m: its first colour is dark and would read as strong lift. */
const STEPS = LIFT_EDGES.slice(1, LIFT_COLORS.length);
/**
 * Above the sea and above the ground alike. Half opaque at full layer opacity (`drawn.layer.opacity` 0.8). Its edges are about 1000 ft
 * apart: the numbered ones read 5k to 20k in feet.
 */
export const classicTop: Scale = {
  steps: STEPS,
  colors: LIFT_COLORS.slice(1),
  opacities: STEPS.map(() => 0.625),
  numbered: [1500, 3050, 4550, 6100]
};
