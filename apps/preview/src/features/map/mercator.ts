import type { Map as MapLibreMap } from 'maplibre-gl';
import { EARTH_RADIUS_M, MERCATOR_MAX_LAT as MAX_LAT, mercY, invMercY } from '@av/contracts/geometry';

// The distance helpers' owner is contracts' geometry; this map module keeps its importers' path.
export { MERCATOR_MAX_LAT as MAX_LAT, mercY, invMercY, tileLat, worldY, distanceM, EARTH_RADIUS_M, lonNear, METRES_PER_DEGREE } from '@av/contracts/geometry';

const DEG = Math.PI / 180;

/** Ground metres per CSS pixel at `lat` and `zoom` on MapLibre's 512 px world. */
export const metresPerPixel = (lat: number, zoom: number): number =>
  2 * Math.PI * EARTH_RADIUS_M * Math.cos(Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * DEG) / (512 * 2 ** zoom);

export interface FastMercatorProjector {
  readonly cx: number;
  readonly cy: number;
  readonly cLon: number;
  readonly cMy: number;
  readonly kx: number;
  readonly ky: number;
}

/** Fits a linear lon/Mercator-Y to screen map around the centre; null when the view is not flat Mercator. */
export function calibrateMercatorProjector(map: MapLibreMap, centerLon: number, centerLat: number): FastMercatorProjector | null {
  const clampedLat = Math.max(-80, Math.min(80, centerLat));
  const cMy = mercY(clampedLat);
  const dLon = 0.25;
  const dMy = 0.04;
  const nLat = invMercY(cMy + dMy);
  const p0 = map.project([centerLon, clampedLat]);
  const pX = map.project([centerLon + dLon, clampedLat]);
  const pY = map.project([centerLon, nLat]);
  if (Math.abs(pX.y - p0.y) > 0.35 || Math.abs(pY.x - p0.x) > 0.35) return null;

  const kx = (pX.x - p0.x) / dLon;
  const ky = (p0.y - pY.y) / dMy;
  if (!Number.isFinite(kx) || !Number.isFinite(ky) || kx <= 0 || ky <= 0) return null;

  // Probe diagonal midpoint to catch globe curvature or linear-latitude test mocks cleanly.
  const testMy = cMy - dMy * 1.5;
  const testLat = invMercY(testMy);
  const testLon = centerLon - dLon * 1.5;
  const pDiag = map.project([testLon, testLat]);
  const estX = p0.x + (testLon - centerLon) * kx;
  const estY = p0.y + (cMy - testMy) * ky;
  if (Math.abs(pDiag.x - estX) > 0.45 || Math.abs(pDiag.y - estY) > 0.45) return null;

  return { cx: p0.x, cy: p0.y, cLon: centerLon, cMy, kx, ky };
}
