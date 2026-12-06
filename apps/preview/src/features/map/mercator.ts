import type { Map as MapLibreMap } from 'maplibre-gl';

/** Web Mercator's latitude limit: `atan(sinh(π))` in degrees. */
export const MAX_LAT = 85.0511287798066;
const DEG = Math.PI / 180;

export function mercY(lat: number): number {
  const clamped = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
  return Math.asinh(Math.tan(clamped * DEG));
}

export function invMercY(my: number): number {
  return Math.atan(Math.sinh(my)) / DEG;
}

/** MapLibre's Earth radius (`LngLat.distanceTo`), the one radius every distance and scale here uses. */
export const EARTH_RADIUS_M = 6_371_008.8;
/** Ground metres per degree of latitude (and of longitude at the equator). */
export const METRES_PER_DEGREE = EARTH_RADIUS_M * DEG;

/** Great-circle distance in metres. */
export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const dLat = (b.lat - a.lat) * DEG, dLon = (b.lon - a.lon) * DEG;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Ground metres per CSS pixel at `lat` and `zoom` on MapLibre's 512 px world. */
export const metresPerPixel = (lat: number, zoom: number): number =>
  2 * Math.PI * EARTH_RADIUS_M * Math.cos(Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * DEG) / (512 * 2 ** zoom);

/** `lon` moved by whole turns to within 180° of `near`: the world copy under the camera, or a short leg across ±180°. `lonNear(lon, 0)` wraps it. */
export const lonNear = (lon: number, near: number): number => lon - 360 * Math.round((lon - near) / 360);

/** Pixel row of `lat` in a Mercator world `size` pixels square, north at 0. */
export const worldY = (lat: number, size: number): number => (1 - mercY(lat) / Math.PI) / 2 * size;
/** Latitude of pixel row `y` in a Mercator world `size` pixels (or tiles) square. */
export const tileLat = (y: number, size: number): number => invMercY(Math.PI * (1 - 2 * y / size));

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
