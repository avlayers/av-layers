/**
 * Sunlight on the terrain at a moment, including the shadows of mountains. One pass over the grid from the sunny side, fast enough to run
 * while the time is dragged.
 */
import { smoothstep } from '@av/sky/math';
import type { Ground } from './glide.ts';

/** Full sun. */
const OPEN = -1e9;
const RAD = Math.PI / 180;

/** The height of the shadow at a cell, interpolated in the row before. */
function lineAt(row: Float32Array, at: number): number {
  const i = Math.floor(at);
  const last = row.length - 1;
  if (i < 0 || i > last) return OPEN;
  return i === last ? row[i] : row[i] * (1 - at + i) + row[i + 1] * (at - i);
}
/** Gradient at cell `k`, the `at`th of `n` in its line, from its neighbours `stride` away. */
function gradeAt({ z, n, cell }: Ground, k: number, at: number, stride: number): number {
  const before = at > 0 ? 1 : 0;
  const after = at < n - 1 ? 1 : 0;
  return (z[k + after * stride] - z[k - before * stride]) / (cell * (before + after));
}

/** 0 in shadow, 255 facing the sun. `sun` is its height above the horizon and its direction, degrees. */
export function sunlight(ground: Ground, sun: { readonly height: number; readonly from: number }): Uint8Array {
  const { n, cell, z } = ground;
  const out = new Uint8Array(n * n);
  if (sun.height <= 0) return out;
  const east = Math.sin(sun.from * RAD);
  const south = -Math.cos(sun.from * RAD);
  const up = Math.sin(sun.height * RAD);
  const flat = Math.cos(sun.height * RAD);
  /* walk along the axis closest to the direction of the sun, line by line, from the sunny side */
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
      /* the angle between the slope and the sun */
      const gx = gradeAt(ground, k, column, 1);
      const gy = gradeAt(ground, k, row, n);
      const facing = (-gx * east * flat - gy * south * flat + up) / Math.sqrt(1 + gx * gx + gy * gy);
      out[k] = facing <= 0 ? 0 : Math.round(255 * Math.min(1, facing) * (1 - smoothstep(0, 28, roof - z[k])));
    }
    [near, here] = [here, near];
  }
  return out;
}
