export const clamp = (v: number, a = 0, b = 1): number => Math.max(a, Math.min(b, v));
export const mix = (a: number, b: number, k: number): number => a + (b - a) * k;
/** The value of a list at ascending positions, interpolated. Outside of them the first and the last one continue. */
export function between(positions: readonly number[], values: readonly number[], at: number): number {
  let i = 0;
  while (i < positions.length - 1 && positions[i + 1]! < at) i++;
  const next = Math.min(positions.length - 1, i + 1);
  const share = clamp((at - positions[i]!) / (positions[next]! - positions[i]! || 1));
  return mix(values[i]!, values[next]!, share);
}
/** Between the four corners of a square: a and b above, c and d below; `right` and `down` from 0 to 1. */
export const mix4 = (a: number, b: number, c: number, d: number, right: number, down: number): number =>
  mix(mix(a, b, right), mix(c, d, right), down);
/** Keep bilinear samples 0.001 cell inside the last row and column. */
const EDGE_INSET = 1.001;
/** Interpolates a grid of `columns` by `rows` samples at whole numbers. Outside of it the values at its edge continue. */
export function bilinear(values: ArrayLike<number>, columns: number, rows: number, x: number, y: number): number {
  const u = clamp(x, 0, columns - EDGE_INSET);
  const v = clamp(y, 0, rows - EDGE_INSET);
  const [i, j] = [Math.floor(u), Math.floor(v)];
  const k = j * columns + i;
  return mix4(values[k]!, values[k + 1]!, values[k + columns]!, values[k + columns + 1]!, u - i, v - j);
}
/** 0 below a, 1 above b, soft in between. */
export const smoothstep = (a: number, b: number, v: number): number => {
  if (a === b) return v < a ? 0 : 1;
  const k = clamp((v - a) / (b - a));
  return k * k * (3 - 2 * k);
};
/**
 * The multiple of `step` that is `by` steps on from `value`, or without steps the nearest one. `value` counts as it is shown, in steps of
 * `shown`, so every step changes the text: up from 8650 the next multiples of 200 are 8800 and 9000, down 8600 and 8400.
 */
export function stepped(value: number, step: number, by = 0, shown = step): number {
  const at = (Math.round(value / shown) * shown) / step;
  const nearest = Math.round(at);
  /* on a multiple, apart from the error of the division */
  if (!by || Math.abs(at - nearest) < 1e-6) return (nearest + by) * step;
  return ((by > 0 ? Math.floor(at) : Math.ceil(at)) + by) * step;
}
/** Easing with a slow start and end. */
export const easeInOut = (u: number): number => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);
export const isNum = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v);
/** The number format of paths: one decimal, no trailing zero. */
export const f = (v: number): string => {
  const r = Math.round(v * 10) / 10;
  return Object.is(r, -0) ? '0' : String(r);
};
/** Km/h in 1 m/s, and metres in a foot. */
export { KPH_PER_MPS as KMH, METRES_PER_FOOT as FOOT } from '@av/soaring/velocity';
export { MINUTE_MS, HOUR_MS, DAY_MS } from '@av/contracts/time';
/** Smallest angle between two directions, degrees. */
export const angleBetween = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);
/** The nearest of eight directions: 0 north, 2 east, 4 south, 6 west. */
export const octant = (degrees: number): number => Math.round((((degrees % 360) + 360) % 360) / 45) % 8;
/** Radians in a degree. */
export const RAD = Math.PI / 180;
/** Direction of a vector, degrees clockwise from north. */
export const compass = (east: number, north: number): number => (Math.atan2(east, north) / RAD + 360) % 360;
/** A vector in a direction, degrees clockwise from north. */
export const towards = (degrees: number, length = 1): readonly [east: number, north: number] => [
  Math.sin(degrees * RAD) * length,
  Math.cos(degrees * RAD) * length
];
/** Speed, m/s, and the direction it comes from, degrees clockwise from north. */
export interface Wind {
  readonly speed: number;
  readonly from: number;
}
/** Wind from its components. */
export const polar = (east: number, north: number): Wind => ({
  speed: Math.hypot(east, north),
  from: compass(-east, -north)
});
/** The components of a wind to the east and north. */
export const vector = ({ speed, from }: Wind): readonly [east: number, north: number] => towards(from + 180, speed);
/** Pseudo-random number from 0 to 1, the same for the same seed. */
export const seededRandom = (seed: number): number => {
  const s = Math.sin(seed * 127.1 + 11.7) * 43758.5453;
  return s - Math.floor(s);
};
/** The mean of the known values; null without any. */
export function mean(values: readonly (number | null)[]): number | null {
  const known = values.filter(isNum);
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
}
/** The item with the least value; the first of equals; null for an empty list. */
export function minBy<T>(items: readonly T[], valueOf: (item: T) => number): T | null {
  let best: T | null = null;
  let min = Infinity;
  for (const item of items) {
    const value = valueOf(item);
    if (value >= min) continue;
    min = value;
    best = item;
  }
  return best;
}
/** Sorts by the first value that differs, least first. */
export const by =
  <T>(...values: readonly ((item: T) => number)[]) =>
  (a: T, b: T): number => {
    for (const value of values) {
      const difference = value(a) - value(b);
      if (difference) return difference;
    }
    return 0;
  };
/** Pseudo-random number from 0 to 1, the same for the same cell. */
export function cellRandom(column: number, row: number, salt: number): number {
  let n = Math.imul(column, 374761393) + Math.imul(row, 668265263) + Math.imul(salt, 1274126177);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
