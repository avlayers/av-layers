import type { GeographicBounds } from '@av/contracts/geometry';

/** Pack id for the saved route. */
export const ROUTE_PACK = 'route';
/** Pack id for a saved launch. */
export const launchPack = (point: { readonly lat: number; readonly lon: number }): string => `site:${point.lat},${point.lon}`;

/** Margin around a route, and the longest side a route pack may have (250 km, the panel's limit), in degrees of latitude. */
const ROUTE_MARGIN = 0.1, ROUTE_MAX = 2.25;

/** Geographic box a route's pack takes, or null when empty, across the antimeridian, or longer than `ROUTE_MAX`. */
export function routePackBounds(route: readonly { readonly lat: number; readonly lon: number }[]): GeographicBounds | null {
  if (!route.length) return null;
  const lats = route.map(point => point.lat), lons = route.map(point => point.lon);
  const south = Math.min(...lats) - ROUTE_MARGIN, north = Math.max(...lats) + ROUTE_MARGIN;
  const wide = ROUTE_MARGIN / Math.max(0.2, Math.cos((south + north) / 2 * Math.PI / 180));
  const west = Math.min(...lons) - wide, east = Math.max(...lons) + wide;
  if (!(south > -85 && north < 85 && west > -180 && east < 180 && north - south <= ROUTE_MAX && (east - west) * Math.cos((south + north) / 2 * Math.PI / 180) <= ROUTE_MAX)) return null;
  return [west, south, east, north];
}
