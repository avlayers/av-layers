/**
 * How much sun each piece of ground gets at one moment, with the shadows the mountains throw.
 * One pass over the grid from the sunny side to the far side, so it is fast enough to follow a finger on the clock.
 */
import type { Ground } from './glide.ts';
import { soft } from '@av/sky/math';

/** Nothing stands between a cell and the sun. */
const OPEN = -1e9;
const RAD = Math.PI / 180;

/** The shadow line over a place in the row before, between its cells. */
function lineAt(row: Float32Array, at: number): number {
  const i = Math.floor(at);
  const last = row.length - 1;
  if (i < 0 || i > last) return OPEN;
  return i === last ? row[i] : row[i] * (1 - at + i) + row[i + 1] * (at - i);
}
/** Rise per metre at cell `k`, the `at`th of `n` in its line, from its neighbours `stride` away. */
function gradeAt({ z, n, cell }: Ground, k: number, at: number, stride: number): number {
  const before = at > 0 ? 1 : 0;
  const after = at < n - 1 ? 1 : 0;
  return (z[k + after * stride] - z[k - before * stride]) / (cell * (before + after));
}

/** 0 in shadow, 255 facing the sun. `sun`: height above the horizon and the direction it stands in, degrees. */
export function sunlight(
  ground: Ground,
  sun: { readonly height: number; readonly from: number },
  out = new Uint8Array(ground.n * ground.n)
): Uint8Array {
  const { n, cell, z } = ground;
  if (sun.height <= 0) return out.fill(0);
  const east = Math.sin(sun.from * RAD);
  const south = -Math.cos(sun.from * RAD);
  const up = Math.sin(sun.height * RAD);
  const flat = Math.cos(sun.height * RAD);
  /* walk along the axis that points most towards the sun, line by line, from the sunny side */
  const rows = Math.abs(south) >= Math.abs(east);
  const major = rows ? south : east;
  const aside = (rows ? east : south) / Math.abs(major);
  const drop = Math.tan(sun.height * RAD) * cell * Math.hypot(1, aside);
  let near = new Float32Array(n).fill(OPEN);
  let here = new Float32Array(n);
  for (let step = 0; step < n; step++) {
    const line = major < 0 ? step : n - 1 - step;
    for (let i = 0; i < n; i++) {
      const row = rows ? line : i;
      const column = rows ? i : line;
      const k = row * n + column;
      const roof = lineAt(near, i + aside) - drop;
      here[i] = Math.max(z[k], roof);
      /* the slope itself: how squarely it faces the sun */
      const gx = gradeAt(ground, k, column, 1);
      const gy = gradeAt(ground, k, row, n);
      const facing = (-gx * east * flat - gy * south * flat + up) / Math.sqrt(1 + gx * gx + gy * gy);
      out[k] = facing <= 0 ? 0 : Math.round(255 * Math.min(1, facing) * (1 - soft(0, 28, roof - z[k])));
    }
    [near, here] = [here, near];
  }
  return out;
}
