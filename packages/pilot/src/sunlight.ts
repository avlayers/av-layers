/**
 * How much sun each piece of ground gets at one moment, with the shadows the mountains throw.
 * One pass over the grid from the sunny side to the far side, so it is fast enough to follow a finger on the clock.
 */
import type { Ground } from './glide.ts';
import { soft } from '@av/sky/math';

/** 0 in shadow, 255 facing the sun. `sun`: height above the horizon and the direction it stands in, degrees. */
export function sunlight(g: Ground, sun: { height: number; from: number }, out = new Uint8Array(g.n * g.n)): Uint8Array {
  const { n, cell, z } = g;
  if (sun.height <= 0) return out.fill(0);
  const R = Math.PI / 180,
    east = Math.sin(sun.from * R),
    south = -Math.cos(sun.from * R),
    up = Math.sin(sun.height * R),
    flat = Math.cos(sun.height * R);
  /* walk along the axis that points most towards the sun */
  const rows = Math.abs(south) >= Math.abs(east),
    major = rows ? south : east,
    minor = rows ? east : south,
    side = minor / Math.abs(major),
    A = rows ? n : 1,
    B = rows ? 1 : n;
  const drop = Math.tan(sun.height * R) * cell * Math.hypot(1, side),
    first = major < 0 ? 0 : n - 1,
    step = major < 0 ? 1 : -1;
  let near = new Float32Array(n).fill(-1e9),
    here = new Float32Array(n);
  for (let a = first, c = 0; c < n; a += step, c++) {
    for (let b = 0; b < n; b++) {
      const k = a * A + b * B,
        from = b + side,
        i = Math.floor(from),
        u = from - i;
      const roof = c === 0 ? -1e9 : (i < 0 || i > n - 1 ? -1e9 : i === n - 1 ? near[i] : near[i] * (1 - u) + near[i + 1] * u) - drop;
      here[b] = Math.max(z[k], roof);
      /* the slope itself: how squarely it faces the sun */
      const col = rows ? b : a,
        row = rows ? a : b,
        w = z[k - (col > 0 ? 1 : 0)],
        e = z[k + (col < n - 1 ? 1 : 0)],
        nn = z[k - (row > 0 ? n : 0)],
        s = z[k + (row < n - 1 ? n : 0)];
      const gx = (e - w) / (cell * ((col > 0 ? 1 : 0) + (col < n - 1 ? 1 : 0))),
        gy = (s - nn) / (cell * ((row > 0 ? 1 : 0) + (row < n - 1 ? 1 : 0)));
      const facing = (-gx * east * flat - gy * south * flat + up) / Math.sqrt(1 + gx * gx + gy * gy),
        lit = 1 - soft(0, 28, roof - z[k]);
      out[k] = facing <= 0 ? 0 : Math.round(255 * Math.min(1, facing) * lit);
    }
    [near, here] = [here, near];
  }
  return out;
}
