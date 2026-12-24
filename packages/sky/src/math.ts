export const clamp = (v: number, a = 0, b = 1): number => Math.max(a, Math.min(b, v));
export const mix = (a: number, b: number, k: number): number => a + (b - a) * k;
/** 0 below a, 1 above b, soft in between. */
export const soft = (a: number, b: number, v: number): number => {
  if (a === b) return v < a ? 0 : 1;
  const k = clamp((v - a) / (b - a));
  return k * k * (3 - 2 * k);
};
export const isNum = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v);
/** One decimal, no trailing zero: the only number format used inside paths. */
export const f = (v: number): string => {
  const r = Math.round(v * 10) / 10;
  return Object.is(r, -0) ? '0' : String(r);
};
/** Smallest angle between two directions, degrees. */
export const turn = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);
/** Wind speed and the direction it comes from. */
export const polar = (u: number, v: number): { speed: number; from: number } => ({
  speed: Math.hypot(u, v),
  from: (Math.atan2(-u, -v) * 57.29578 + 360) % 360
});
/** Steady pseudo-random number from a seed, so a cloud looks the same on every repaint. */
export const steady = (seed: number): number => {
  const s = Math.sin(seed * 127.1 + 11.7) * 43758.5453;
  return s - Math.floor(s);
};
