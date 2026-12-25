/** Colours of light and haze by the height of the sun. */
import { mix, RAD, smoothstep, towards } from '@av/sky/math';
import { blend } from './camera.ts';
import type { Vec3 } from './gl.ts';
import type { Moment } from './scene.ts';
import type { Sun } from './world.ts';

export interface Lighting {
  readonly sun: Vec3;
  readonly sky: Vec3;
  /** Haze, and the sky at the zenith. */
  readonly air: Vec3;
  readonly high: Vec3;
  readonly glow: Vec3;
  /** Brightness of clouds. */
  readonly lit: number;
}
export const scaled = ([a, b, c]: Vec3, by: number): Vec3 => [a * by, b * by, c * by];
/** The direction of the sun: east, up, south. */
export function towardsSun({ height, from }: Sun): Vec3 {
  const above = height * RAD;
  const [east, north] = towards(from, Math.cos(above));
  return [east, Math.sin(above), -north];
}

const WHITE_SUN: Vec3 = [0.72, 0.67, 0.58];
const RED_SUN: Vec3 = [1.04, 0.7, 0.4];
const NIGHT = { sky: [0.22, 0.28, 0.42], air: [0.2, 0.27, 0.42], high: [0.07, 0.11, 0.24] } as const;
const CLEAR = { sky: [0.44, 0.5, 0.6], air: [0.77, 0.85, 0.93], high: [0.36, 0.6, 0.86] } as const;
const GREY = { sky: [0.68, 0.71, 0.76], air: [0.74, 0.78, 0.83], high: [0.62, 0.68, 0.75] } as const;
const WARM_AIR: Vec3 = [0.95, 0.8, 0.66];
const GLOW: Vec3 = [1, 0.95, 0.8];
const RED_GLOW: Vec3 = [1, 0.62, 0.3];

export function lightingOf({ sun: { height }, overcast, night, deck }: Moment): Lighting {
  const day = smoothstep(-6, 8, height);
  const warm = 1 - smoothstep(4, 26, height);
  const dark = night ? 0.82 : 1;
  /* below a closed layer the shade comes from the layer, not from the grey of the sky */
  const shine = deck ? 1 : 1 - overcast * 0.85;
  const grey = deck ? 0 : overcast * 0.18;
  return {
    sun: scaled(blend(WHITE_SUN, RED_SUN, warm), smoothstep(-1, 5, height) * shine * dark),
    sky: scaled(blend(NIGHT.sky, blend(CLEAR.sky, GREY.sky, overcast), day), dark),
    air: blend(NIGHT.air, blend(blend(CLEAR.air, WARM_AIR, warm * 0.55), GREY.air, overcast), day),
    high: blend(NIGHT.high, blend(CLEAR.high, GREY.high, overcast), day),
    glow: scaled(blend(GLOW, RED_GLOW, warm), (1 - overcast) * smoothstep(-3, 2, height)),
    lit: Math.max(0.5, mix(0.62, 1.02, smoothstep(0, 20, height)) - grey)
  };
}
