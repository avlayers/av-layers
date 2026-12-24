/** Soft random fields that are the same in every run: patches of cloud, showers, and small differences from place to place. */
import { mix } from '@av/sky/math';

const cell = (i: number, j: number, seed: number): number => {
  let n = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(seed, 1274126177);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
};
const eased = (share: number): number => share * share * (3 - 2 * share);
const patch = (x: number, y: number, seed: number): number => {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const u = eased(x - i);
  const v = eased(y - j);
  return mix(mix(cell(i, j, seed), cell(i + 1, j, seed), u), mix(cell(i, j + 1, seed), cell(i + 1, j + 1, seed), u), v);
};
/** 0 to 1, in patches of about one unit with smaller ones in them. */
export const noise = (x: number, y: number, seed: number): number =>
  patch(x, y, seed) * 0.55 +
  patch(x * 2.1 + 7, y * 2.1 + 3, seed + 9) * 0.3 +
  patch(x * 4.3, y * 4.3, seed + 17) * 0.15;
/** −1 to 1, in waves across the region. */
export const wobble = (x: number, y: number, seed: number): number =>
  Math.sin(x * 0.011 + seed * 1.7) * 0.5 + Math.sin(y * 0.013 - seed * 2.3 + x * 0.006) * 0.5;
/** 0 to 1, the same for the same pair. */
export const steady = (a: number, b: number): number => {
  const n = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return n - Math.floor(n);
};
