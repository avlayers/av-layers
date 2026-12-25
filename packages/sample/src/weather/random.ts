/** Smooth random fields that are the same in every run, for clouds, showers and small differences between places. */
import { cellRandom, mix } from '@av/sky/math';

const eased = (share: number): number => share * share * (3 - 2 * share);
const patch = (x: number, y: number, seed: number): number => {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const u = eased(x - i);
  const v = eased(y - j);
  return mix(
    mix(cellRandom(i, j, seed), cellRandom(i + 1, j, seed), u),
    mix(cellRandom(i, j + 1, seed), cellRandom(i + 1, j + 1, seed), u),
    v
  );
};
/** 0 to 1, in patches of about one unit with smaller ones in them. */
export const noise = (x: number, y: number, seed: number): number =>
  patch(x, y, seed) * 0.55 +
  patch(x * 2.1 + 7, y * 2.1 + 3, seed + 9) * 0.3 +
  patch(x * 4.3, y * 4.3, seed + 17) * 0.15;
/** −1 to 1, in waves across the region. */
export const wobble = (x: number, y: number, seed: number): number =>
  Math.sin(x * 0.011 + seed * 1.7) * 0.5 + Math.sin(y * 0.013 - seed * 2.3 + x * 0.006) * 0.5;
/** 0 to 1, always the same for the same pair. */
export const steady = (a: number, b: number): number => {
  const n = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return n - Math.floor(n);
};
