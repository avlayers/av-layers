export const clamp = (v: number, a = 0, b = 1): number => Math.max(a, Math.min(b, v));
export const mix = (a: number, b: number, k: number): number => a + (b - a) * k;
/** 0 below a, 1 above b, soft in between. */
export const soft = (a: number, b: number, v: number): number => {
  if (a === b) return v < a ? 0 : 1;
  const k = clamp((v - a) / (b - a));
  return k * k * (3 - 2 * k);
};
/** A value on a scale of whole steps, `by` steps on. */
export const stepped = (value: number, step: number, by: number): number => (Math.round(value / step) + by) * step;
/** Slow at both ends: how far a move has come, 0 to 1, after a share of its time. */
export const inOut = (u: number): number => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);
export const isNum = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v);
/** One decimal, no trailing zero: the only number format used inside paths. */
export const f = (v: number): string => {
  const r = Math.round(v * 10) / 10;
  return Object.is(r, -0) ? '0' : String(r);
};
/** Kilometres an hour in a metre a second. */
export const KMH = 3.6;
export const KNOTS = 1.943844;
/** Smallest angle between two directions, degrees. */
export const turn = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);
/** Radians in a degree. */
export const RAD = Math.PI / 180;
/** Wind that moves this far east and north in a second: its speed and the direction it comes from, degrees. */
export const polar = (east: number, north: number): { speed: number; from: number } => ({
  speed: Math.hypot(east, north),
  from: (Math.atan2(-east, -north) * 57.29578 + 360) % 360
});
/** And back: how far wind moves east and north in a second. */
export const vector = ({
  speed,
  from
}: {
  readonly speed: number;
  readonly from: number;
}): readonly [east: number, north: number] => [
  Math.sin((from + 180) * RAD) * speed,
  Math.cos((from + 180) * RAD) * speed
];
/** Steady pseudo-random number from a seed, so a cloud looks the same on every repaint. */
export const steady = (seed: number): number => {
  const s = Math.sin(seed * 127.1 + 11.7) * 43758.5453;
  return s - Math.floor(s);
};
/** The item with the least value, the first one of equals; null out of an empty list. */
export function leastBy<T>(items: readonly T[], valueOf: (item: T) => number): T | null {
  let best: T | null = null;
  let least = Infinity;
  for (const item of items) {
    const value = valueOf(item);
    if (value >= least) continue;
    least = value;
    best = item;
  }
  return best;
}
/** Compares by one value after another until two differ, least first. */
export const by =
  <T>(...values: readonly ((item: T) => number)[]) =>
  (a: T, b: T): number => {
    for (const value of values) {
      const difference = value(a) - value(b);
      if (difference) return difference;
    }
    return 0;
  };
/** 0 to 1, as if by chance, and the same for the same place. */
export function chance(column: number, row: number, salt: number): number {
  let n = Math.imul(column, 374761393) + Math.imul(row, 668265263) + Math.imul(salt, 1274126177);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
