/** Values on the map as numbers: samples on an even grid, and the highest and lowest ones in view. */
export interface Value {
  readonly x: number;
  readonly y: number;
  readonly v: number;
}

/** Evenly spaced points, fixed to the map, so they move with it. */
export function spread(
  [x0, y0, x1, y1]: readonly [number, number, number, number],
  perPixel: number,
  gap: number,
  each: (x: number, y: number) => void
): void {
  /* a power of two, so a zoom doubles or halves the grid */
  const step = 2 ** Math.ceil(Math.log2(gap * perPixel));
  for (let j = Math.floor(y0 / step); j <= y1 / step; j++)
    for (let i = Math.floor(x0 / step); i <= x1 / step; i++) each((i + (j % 2 ? 0.5 : 0)) * step, (j + 0.5) * step);
}

/** The highest or lowest samples, best first, at least `apart` from each other. */
export function peaks(
  samples: readonly Value[],
  high: boolean,
  apart: number,
  most: number,
  floor = -Infinity
): Value[] {
  const list = samples
    .filter(s => Number.isFinite(s.v) && (!high || s.v > floor))
    .sort((a, b) => (high ? b.v - a.v : a.v - b.v));
  const first = list[0];
  const last = list.at(-1);
  const out: Value[] = [];
  if (!first || !last || Math.abs(first.v - last.v) < 1e-6) return []; /* a flat field has no highs and lows */
  const near = first.v + (last.v - first.v) * 0.3;
  for (const s of list) {
    if (out.length >= most || (high ? s.v < near : s.v > near)) break;
    if (out.every(o => Math.hypot(o.x - s.x, o.y - s.y) >= apart)) out.push(s);
  }
  return out;
}
