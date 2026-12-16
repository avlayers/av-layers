import type { GeoPoint, PinnedBuild } from '@av/client';
import type { WindDataSource } from '@av/client/wind';
import { WIND_HEIGHTS } from '@av/contracts/wind-data';
import { lonNear, metresPerPixel, tileLat, worldY } from '../map/mercator';
import { radiusM } from './glide-terrain';
import type { WindField } from './glide-wind';

type WindSource = Pick<WindDataSource, 'load' | 'loadHeights' | 'sample'>;
const levels = [10, ...WIND_HEIGHTS];
const half = 8, size = 2 * half + 1;

/** Copy one hour from the caller's source onto the same Mercator square as the terrain. */
export async function windField(source: WindSource, build: PinnedBuild, frame: string, at: GeoPoint, signal: AbortSignal, spanM = radiusM): Promise<WindField | null> {
  const stepM = spanM / half;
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
