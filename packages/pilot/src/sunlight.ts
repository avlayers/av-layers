/**
 * How much sun each piece of ground gets at one moment, with the shadows the mountains throw.
 * One pass over the grid from the sunny side to the far side, so it is fast enough to follow a finger on the clock.
 */
import type { Ground } from './glide.ts';
import { soft } from '@av/sky/math';

/** 0 in shadow, 255 facing the sun. `sun`: height above the horizon and the direction it stands in, degrees. */
export function sunlight(
  g: Ground,
  sun: { height: number; from: number },
  out = new Uint8Array(g.n * g.n)
): Uint8Array {
  const { n, cell, z } = g;
  if (sun.height <= 0) return out.fill(0);
  const R = Math.PI / 180;
  const east = Math.sin(sun.from * R);
  const south = -Math.cos(sun.from * R);
  const up = Math.sin(sun.height * R);
  const flat = Math.cos(sun.height * R);
  /* walk along the axis that points most towards the sun */
  const rows = Math.abs(south) >= Math.abs(east);
  const major = rows ? south : east;
  const minor = rows ? east : south;
  const side = minor / Math.abs(major);
  const A = rows ? n : 1;
  const B = rows ? 1 : n;
  const drop = Math.tan(sun.height * R) * cell * Math.hypot(1, side);
  const first = major < 0 ? 0 : n - 1;
  const step = major < 0 ? 1 : -1;
  let near = new Float32Array(n).fill(-1e9);
  let here = new Float32Array(n);
  for (let a = first, c = 0; c < n; a += step, c++) {
    for (let b = 0; b < n; b++) {
      const k = a * A + b * B;
      const from = b + side;
      const i = Math.floor(from);
      const u = from - i;
      const roof =
        c === 0
          ? -1e9
          : (i < 0 || i > n - 1 ? -1e9 : i === n - 1 ? near[i] : near[i] * (1 - u) + near[i + 1] * u) - drop;
      here[b] = Math.max(z[k], roof);
      /* the slope itself: how squarely it faces the sun */
      const col = rows ? b : a;
      const row = rows ? a : b;
      const w = z[k - (col > 0 ? 1 : 0)];
      const e = z[k + (col < n - 1 ? 1 : 0)];
      const nn = z[k - (row > 0 ? n : 0)];
      const s = z[k + (row < n - 1 ? n : 0)];
      const gx = (e - w) / (cell * ((col > 0 ? 1 : 0) + (col < n - 1 ? 1 : 0)));
      const gy = (s - nn) / (cell * ((row > 0 ? 1 : 0) + (row < n - 1 ? 1 : 0)));
      const facing = (-gx * east * flat - gy * south * flat + up) / Math.sqrt(1 + gx * gx + gy * gy);
      const lit = 1 - soft(0, 28, roof - z[k]);
      out[k] = facing <= 0 ? 0 : Math.round(255 * Math.min(1, facing) * lit);
    }
    [near, here] = [here, near];
  }
  return out;
}
