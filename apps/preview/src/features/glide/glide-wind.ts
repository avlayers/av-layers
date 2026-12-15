import type { GeoPoint, PinnedBuild } from '@av/client';
import type { WindDataSource } from '@av/client/wind';
import { WIND_HEIGHTS } from '@av/contracts/wind-data';
import { lonNear, metresPerPixel, tileLat, worldY } from '../map/mercator';
import { radiusM } from './glide-terrain';

/** Components in m/s, one north-to-south square per AGL level, NaN where missing. */
export interface WindField {
  size: number;
  stepM: number;
  levels: readonly number[];
  east: Float32Array;
  north: Float32Array;
  maxWindMs: number;
}

const levels = [10, ...WIND_HEIGHTS];
const stepM = 1500, half = radiusM / stepM, size = 2 * half + 1;

/** Copy one hour from the caller's source onto the same Mercator square as the terrain. */
export async function windField(source: WindDataSource, build: PinnedBuild, frame: string, at: GeoPoint, signal: AbortSignal): Promise<WindField | null> {
  const world = 512 * metresPerPixel(at.lat, 0) / stepM, y = worldY(at.lat, world);
  const lons = Array.from({ length: size }, (_, i) => lonNear(at.lon + (i - half) / world * 360, 0));
  const lats = Array.from({ length: size }, (_, i) => tileLat(y + (i - half), world));
  const bounds = [lons[0]!, lats[size - 1]!, lons[size - 1]!, lats[0]!] as const;
  if (await source.load({ build, frame, bounds, height: 'surface', overview: true, signal }) !== 'ready') return null;
  await source.loadHeights(WIND_HEIGHTS, signal);
  signal.throwIfAborted();
  const east = new Float32Array(levels.length * size * size).fill(NaN);
  const north = new Float32Array(east.length).fill(NaN);
  let maxSquared = -1, i = 0;
  for (const height of ['surface', ...WIND_HEIGHTS] as const) {
    for (const lat of lats) for (const lon of lons) {
      const { u, v, status } = source.sample(lat, lon, height);
      if (status === 'valid' && u !== null && v !== null) {
        east[i] = u;
        north[i] = v;
        maxSquared = Math.max(maxSquared, east[i]! ** 2 + north[i]! ** 2);
      }
      i++;
    }
  }
  // Alpine profiles can lack 20 m while bracketing it at 10 and 100 m. Leave unbounded gaps empty.
  const n = size * size, middle = levels.indexOf(20) * n, high = levels.indexOf(100) * n;
  for (let j = 0; j < n; j++) {
    if (Number.isFinite(east[middle + j])) continue;
    for (const component of [east, north]) {
      component[middle + j] = component[j]! + (component[high + j]! - component[j]!) * (20 - 10) / (100 - 10);
    }
  }
  return maxSquared < 0 ? null : { size, stepM, levels, east, north, maxWindMs: Math.sqrt(maxSquared) };
}

// Exact rows and columns need no neighbour, which may be missing or past the edge.
function plane(values: Float32Array, i: number, width: number, x: number, y: number) {
  const top = x ? values[i]! * (1 - x) + values[i + 1]! * x : values[i]!;
  if (!y) return top;
  const bottom = x ? values[i + width]! * (1 - x) + values[i + width + 1]! * x : values[i + width]!;
  return top * (1 - y) + bottom * y;
}

/** Interpolate east/south offsets and height above local ground. Hold surface wind down to zero. */
export function sampleWind(field: WindField, xM: number, yM: number, aglM: number, out: { eastMs: number; northMs: number }): boolean {
  const { size, stepM, levels, east, north } = field;
  const middle = (size - 1) / 2, x = xM / stepM + middle, y = yM / stepM + middle;
  if (!(x >= 0 && y >= 0 && x <= size - 1 && y <= size - 1 && aglM >= 0 && aglM <= levels[levels.length - 1]!)) return false;
  const col = Math.floor(x), row = Math.floor(y), fx = x - col, fy = y - row;
  let low = 0;
  while (low + 1 < levels.length && levels[low + 1]! <= aglM) low++;
  const i = (low * size + row) * size + col;
  let u = plane(east, i, size, fx, fy), v = plane(north, i, size, fx, fy);
  if (aglM > levels[low]!) {
    const t = (aglM - levels[low]!) / (levels[low + 1]! - levels[low]!);
    const j = i + size * size;
    u += (plane(east, j, size, fx, fy) - u) * t;
    v += (plane(north, j, size, fx, fy) - v) * t;
  }
  if (!Number.isFinite(u) || !Number.isFinite(v)) return false;
  out.eastMs = u;
  out.northMs = v;
  return true;
}
