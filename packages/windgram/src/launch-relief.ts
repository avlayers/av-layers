// The terrain around a launch, for the hill of its charts.

import type { GeoPoint } from '@av/client';
import { boxAround, GROUND_CELL, gridRelief, latLon, xy, type Relief } from '@av/pilot';

/** How far around a launch the ground is read, m. */
const AROUND_M = 6500;
const CELLS = Math.round(2 * AROUND_M / GROUND_CELL);

/** Ground heights at points, m MSL; NaN where unknown. */
export type GroundAlong = (points: readonly GeoPoint[], signal: AbortSignal) => Promise<Float32Array>;

/** Null where a part of the ground is unknown. */
export async function launchRelief(launch: GeoPoint, groundAlong: GroundAlong, signal: AbortSignal): Promise<Relief | null> {
  const [x0, y0, x1] = boxAround(xy(launch.lat, launch.lon), AROUND_M), size = (x1 - x0) / CELLS;
  const middle = (i: number) => (i + 0.5) * size;
  const points = Array.from({ length: CELLS * CELLS }, (_, i) => latLon([x0 + middle(i % CELLS), y0 + middle(Math.floor(i / CELLS))]));
  const z = await groundAlong(points, signal);
  return z.every(Number.isFinite) ? gridRelief({ x0, y0, size, cols: CELLS, rows: CELLS, z }) : null;
}
