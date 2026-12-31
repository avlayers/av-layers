/** Heights of the terrain. */
import { bilinear, compass } from '@av/air/math';
import { metresPerUnit, step, type Pos } from './geo.ts';

/** Heights at world positions, m above the sea; null if they are not known or not loaded. */
export interface Relief {
  at(x: number, y: number): number | null;
}

/** Distance between two heights that is enough for launches, glides and routes, m. The map has the same tiles at its usual scale. */
export const GROUND_CELL = 80;
/** How far around a launch the ground of its pictures is read, m. */
export const GROUND_AROUND = 6500;

/** A regular grid of heights: `cols` by `rows` cells of `size` units. The centre of the first cell is half a cell inside of (`x0`, `y0`). @internal */
export function gridRelief(grid: {
  readonly x0: number;
  readonly y0: number;
  readonly size: number;
  readonly cols: number;
  readonly rows: number;
  readonly z: ArrayLike<number>;
}): Relief {
  const { x0, y0, size, cols, rows, z } = grid;
  return {
    at(x, y) {
      const u = (x - x0) / size - 0.5;
      const v = (y - y0) / size - 0.5;
      if (!(u >= -0.5 && v >= -0.5 && u <= cols - 0.5 && v <= rows - 0.5)) return null;
      return bilinear(z, cols, rows, u, v);
    }
  };
}

/** Heights along a line: `count` samples between `near` and `far` metres from `from`. Ends at the first unknown height. */
export function along(
  relief: Relief,
  from: Pos,
  degrees: number,
  near: number,
  far: number,
  count: number
): [metres: number, height: number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    const metres = near + ((far - near) * i) / (count - 1);
    const height = relief.at(...step(from, degrees, metres));
    if (height === null) break;
    out.push([metres, height]);
  }
  return out;
}

/** Lowest and highest ground within `radius` metres; null if a height is not known. */
export function range(relief: Relief, at: Pos, radius: number): { readonly low: number; readonly high: number } | null {
  const reach = Math.ceil(radius / metresPerUnit(at[1]));
  const stride = Math.max(1, reach >> 4);
  let low = Infinity;
  let high = -Infinity;
  for (let j = -reach; j <= reach; j += stride)
    for (let i = -reach; i <= reach; i += stride) {
      if (i * i + j * j > reach * reach) continue;
      const height = relief.at(at[0] + i, at[1] + j);
      if (height === null) return null;
      low = Math.min(low, height);
      high = Math.max(high, height);
    }
  return { low, high };
}

/** The direction of the slope and its steepness (0.1 is 10 m per 100 m); null if a height is not known. */
export function slope(relief: Relief, at: Pos): { readonly faces: number; readonly grade: number } | null {
  let sx = 0;
  let sy = 0;
  let weight = 0;
  const R = 4;
  for (let j = -R; j <= R; j++)
    for (let i = -R; i <= R; i++) {
      if (!i && !j) continue;
      const height = relief.at(at[0] + i, at[1] + j);
      if (height === null) return null;
      const w = 1 / Math.hypot(i, j);
      sx += height * i * w;
      sy += height * j * w;
      weight += i * i * w;
    }
  const units = metresPerUnit(at[1]);
  return { faces: compass(-sx, sy), grade: Math.hypot(sx, sy) / weight / units };
}

/** Search downhill for the foot of a slope. Keep the nearer point on nearly level ground. */
const FOOT_M = { near: 400, far: 5000, step: 150, minDrop: 5 } as const;
/** The lowest ground below `at` in the direction of the slope. */
export function footOf(relief: Relief, at: Pos, faces: number): { readonly at: Pos; readonly metres: number } | null {
  let foot: { at: Pos; metres: number } | null = null;
  let low = Infinity;
  for (let metres: number = FOOT_M.near; metres <= FOOT_M.far; metres += FOOT_M.step) {
    const p = step(at, faces, metres);
    const height = relief.at(...p);
    if (height === null) break;
    if (height < low - FOOT_M.minDrop) {
      low = height;
      foot = { at: p, metres };
    }
  }
  return foot;
}
