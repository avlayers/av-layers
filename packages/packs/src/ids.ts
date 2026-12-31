import type { GeographicBounds } from '@av/contracts/geometry';
import { lonNear } from '@av/contracts/geometry';

/** Pack id for the saved route. */
export const ROUTE_PACK = 'route';
/** Pack id for a saved launch. */
export const launchPack = (point: { readonly lat: number; readonly lon: number }): string => `site:${point.lat},${point.lon}`;

/** Margin around a route, and the longest side a route pack may have (250 km, the panel's limit), in degrees of latitude. */
const ROUTE_MARGIN = 0.1, ROUTE_MAX = 2.25;

/** Geographic box a route's pack takes (`west > east` across the antimeridian), or null when empty, polar, or longer than `ROUTE_MAX`. */
export function routePackBounds(route: readonly { readonly lat: number; readonly lon: number }[]): GeographicBounds | null {
  if (!route.length || !route.every(point => Number.isFinite(point.lat) && Number.isFinite(point.lon))) return null;
  const lats = route.map(point => point.lat), lons = route.map(point => lonNear(point.lon, 0)).sort((a, b) => a - b);
  const south = Math.min(...lats) - ROUTE_MARGIN, north = Math.max(...lats) + ROUTE_MARGIN;
  const cosMid = Math.cos((south + north) / 2 * Math.PI / 180);
  const wide = ROUTE_MARGIN / Math.max(0.2, cosMid);
  let maxGap = -1, gapAfter = 0;
  for (let i = 0; i < lons.length; i++) {
    const gap = i === lons.length - 1 ? lons[0]! + 360 - lons[i]! : lons[i + 1]! - lons[i]!;
    if (gap > maxGap) { maxGap = gap; gapAfter = i; }
  }
  const start = lons[(gapAfter + 1) % lons.length]!, span = 360 - maxGap + 2 * wide;
  if (!(south > -85 && north < 85 && north - south <= ROUTE_MAX && span * cosMid <= ROUTE_MAX)) return null;
  return [lonNear(start - wide, 0), south, lonNear(start + (360 - maxGap) + wide, 0), north];
}
