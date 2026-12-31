// The terrain around a launch, for the hill of its charts.

import type { GeoPoint } from '@av/client';
import { boxAround, GROUND_AROUND, GROUND_CELL, gridRelief, latLon, xy, type Relief } from '@av/pilot';

const CELLS = Math.round(2 * GROUND_AROUND / GROUND_CELL);
/** The finest zoom with at most this many tiles. Where that is below `coarsest`, the finest of all with as many as it needs. */
interface TileLimit {
  readonly tiles: number;
  readonly coarsest: number;
}
/** Terrain tiles for a hill at the edge of a chart, about 200 kB each. Below zoom 8 a hill loses its shape: 2% of the launches are that close to a corner of tiles. */
const LIMIT: TileLimit = { tiles: 2, coarsest: 8 };

/** Ground heights at points, m MSL; NaN where unknown. */
export type GroundAlong = (points: readonly GeoPoint[], signal: AbortSignal, limit?: TileLimit) => Promise<Float32Array>;

/** Null where a part of the ground is unknown. */
export async function launchRelief(launch: GeoPoint, groundAlong: GroundAlong, signal: AbortSignal): Promise<Relief | null> {
  const [x0, y0, x1] = boxAround(xy(launch.lat, launch.lon), GROUND_AROUND), size = (x1 - x0) / CELLS;
  const middle = (i: number) => (i + 0.5) * size;
  const points = Array.from({ length: CELLS * CELLS }, (_, i) => latLon([x0 + middle(i % CELLS), y0 + middle(Math.floor(i / CELLS))]));
  const z = await groundAlong(points, signal, LIMIT);
  return z.every(Number.isFinite) ? gridRelief({ x0, y0, size, cols: CELLS, rows: CELLS, z }) : null;
}
