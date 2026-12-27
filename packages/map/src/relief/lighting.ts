/** Colours of light and haze by the height of the sun. */
import { mix, RAD, smoothstep, towards } from '@av/sky/math';
import { landLight, light3d } from '@av/tokens';
import { blend } from './camera.ts';
import type { Vec3 } from './gl.ts';
import type { Conditions } from './scene.ts';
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
/** The same, for a colour: at most 1. */
export const tinted = (color: Vec3, by: number): Vec3 => {
  const [a, b, c] = scaled(color, by);
  return [Math.min(1, a), Math.min(1, b), Math.min(1, c)];
};
/** The direction of the sun: east, up, south. */
export function towardsSun({ height, from }: Sun): Vec3 {
  const above = height * RAD;
  const [east, north] = towards(from, Math.cos(above));
  return [east, Math.sin(above), -north];
}

export function lightingOf({ sun: { height }, overcast, isDark, layers }: Conditions): Lighting {
  const { sun, glow, night, clear, overcast: closed, warmAir } = light3d;
  const day = smoothstep(-6, 8, height);
  const warm = 1 - smoothstep(4, 26, height);
  const dark = isDark ? landLight.dark : 1;
  /* below a layer the shade comes from the layer, not from the grey of the sky */
  const shine = layers.length ? 1 : 1 - overcast * 0.85;
  const grey = layers.length ? 0 : overcast * 0.18;
  return {
    sun: scaled(blend(sun.high, sun.low, warm), smoothstep(-1, 5, height) * shine * dark),
    sky: scaled(blend(night.sky, blend(clear.sky, closed.sky, overcast), day), dark),
    air: blend(night.air, blend(blend(clear.air, warmAir, warm * 0.55), closed.air, overcast), day),
    high: blend(night.high, blend(clear.high, closed.high, overcast), day),
    glow: scaled(blend(glow.high, glow.low, warm), (1 - overcast) * smoothstep(-3, 2, height)),
    lit: Math.max(0.5, mix(0.62, 1.02, smoothstep(0, 20, height)) - grey)
  };
}
