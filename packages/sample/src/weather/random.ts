/** Smooth random fields that are the same in every run, for clouds, showers and small differences between places. */
import { cellRandom, mix4, smoothstep } from '@av/sky/math';

const patch = (x: number, y: number, seed: number): number => {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const at = (column: number, row: number): number => cellRandom(i + column, j + row, seed);
  return mix4(at(0, 0), at(1, 0), at(0, 1), at(1, 1), smoothstep(0, 1, x - i), smoothstep(0, 1, y - j));
};
/** 0 to 1, in patches of about one unit with smaller ones in them. */
export const noise = (x: number, y: number, seed: number): number =>
  patch(x, y, seed) * 0.55 +
  patch(x * 2.1 + 7, y * 2.1 + 3, seed + 9) * 0.3 +
  patch(x * 4.3, y * 4.3, seed + 17) * 0.15;
/** −1 to 1, in waves across the region. */
export const wobble = (x: number, y: number, seed: number): number =>
  Math.sin(x * 0.011 + seed * 1.7) * 0.5 + Math.sin(y * 0.013 - seed * 2.3 + x * 0.006) * 0.5;
