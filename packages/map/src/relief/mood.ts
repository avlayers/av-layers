/** Colours of light and air from the height of the sun: warm and low in the morning, white at noon, blue at dusk. */
import { mix, soft } from '@av/sky/math';
import { blend } from './camera.ts';
import type { Vec3 } from './gl.ts';
import type { Moment } from './scene.ts';

export interface Mood {
  readonly sun: Vec3;
  readonly sky: Vec3;
  /** The air that lies between, and the sky high up. */
  readonly air: Vec3;
  readonly high: Vec3;
  readonly glow: Vec3;
  /** How bright clouds are. */
  readonly lit: number;
}
export const scaled = ([a, b, c]: Vec3, by: number): Vec3 => [a * by, b * by, c * by];

const WHITE_SUN: Vec3 = [0.72, 0.67, 0.58];
const RED_SUN: Vec3 = [1.04, 0.7, 0.4];
const NIGHT = { sky: [0.22, 0.28, 0.42], air: [0.2, 0.27, 0.42], high: [0.07, 0.11, 0.24] } as const;
const CLEAR = { sky: [0.44, 0.5, 0.6], air: [0.77, 0.85, 0.93], high: [0.36, 0.6, 0.86] } as const;
const GREY = { sky: [0.68, 0.71, 0.76], air: [0.74, 0.78, 0.83], high: [0.62, 0.68, 0.75] } as const;
const WARM_AIR: Vec3 = [0.95, 0.8, 0.66];
const GLOW: Vec3 = [1, 0.95, 0.8];
const RED_GLOW: Vec3 = [1, 0.62, 0.3];

export function moodOf({ sun: { height }, dull, night, deck }: Moment): Mood {
  const day = soft(-6, 8, height);
  const warm = 1 - soft(4, 26, height);
  const dark = night ? 0.82 : 1;
  /* under a layer of its own cloud the picture darkens by that layer, not by the grey of the sky */
  const shine = deck ? 1 : 1 - dull * 0.85;
  const grey = deck ? 0 : dull * 0.18;
  return {
    sun: scaled(blend(WHITE_SUN, RED_SUN, warm), soft(-1, 5, height) * shine * dark),
    sky: scaled(blend(NIGHT.sky, blend(CLEAR.sky, GREY.sky, dull), day), dark),
    air: blend(NIGHT.air, blend(blend(CLEAR.air, WARM_AIR, warm * 0.55), GREY.air, dull), day),
    high: blend(NIGHT.high, blend(CLEAR.high, GREY.high, dull), day),
    glow: scaled(blend(GLOW, RED_GLOW, warm), (1 - dull) * soft(-3, 2, height)),
    lit: Math.max(0.5, mix(0.62, 1.02, soft(0, 20, height)) - grey)
  };
}
