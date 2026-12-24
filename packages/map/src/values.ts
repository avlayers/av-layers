/** Numbers out of a coloured layer: samples on an even grid, and the highest and lowest places in view. */
export interface Value {
  readonly x: number;
  readonly y: number;
  readonly v: number;
}

/** Points spread evenly over a view, tied to the map and not to the screen, so they do not swim while you drag. */
export function spread(
  [x0, y0, x1, y1]: readonly [number, number, number, number],
  perPixel: number,
  gap: number,
  each: (x: number, y: number) => void
): void {
  /* world step: the next power of two, so zooming halves or doubles the grid instead of sliding it */
  const step = 2 ** Math.ceil(Math.log2(gap * perPixel));
  for (let j = Math.floor(y0 / step); j <= y1 / step; j++)
    for (let i = Math.floor(x0 / step); i <= x1 / step; i++) each((i + (j % 2 ? 0.5 : 0)) * step, (j + 0.5) * step);
}

/** Highest or lowest points of a grid of samples, at least `apart` from each other, best first. */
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
  if (!first || !last || Math.abs(first.v - last.v) < 1e-6) return []; /* one flat value has no highs or lows */
  const near = first.v + (last.v - first.v) * 0.3;
  for (const s of list) {
    if (out.length >= most || (high ? s.v < near : s.v > near)) break;
    if (out.every(o => Math.hypot(o.x - s.x, o.y - s.y) >= apart)) out.push(s);
  }
  return out;
}
