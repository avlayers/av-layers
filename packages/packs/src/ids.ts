import type { GeographicBounds } from '@av/contracts/geometry';
import type { Pack, PackPoint } from './store';
import { distanceM, lonNear, withinGeographicBounds } from '@av/contracts/geometry';

/** Pack id for the saved route. */
export const ROUTE_PACK = 'route';
/** Pack id for a saved launch. */
export const launchPack = (point: { readonly lat: number; readonly lon: number }): string => `site:${point.lat},${point.lon}`;

/** Half the side of a saved launch's pack, and of the area inside it that holds full wind detail, in degrees of latitude. */
const LAUNCH_HALF = 0.25, DETAIL_HALF = 0.06;
const around = ({ lat, lon }: PackPoint, half: number): GeographicBounds => {
  const wide = half / Math.max(0.2, Math.cos(lat * Math.PI / 180));
  return [lonNear(lon - wide, 0), Math.max(-85, lat - half), lonNear(lon + wide, 0), Math.min(85, lat + half)];
};

export type SavedPack = Pick<Pack, 'id' | 'name' | 'bounds' | 'detail' | 'line'>;

export const areaKey = ({ bounds, detail, line }: SavedPack): string => JSON.stringify([bounds, detail, line]);

/** Full wind detail around a launch or turnpoint. */
export const detailArea = (point: PackPoint): GeographicBounds => around(point, DETAIL_HALF);
export const launchArea = (launch: PackPoint & { readonly name: string }): SavedPack =>
  ({ id: launchPack(launch), name: launch.name, bounds: around(launch, LAUNCH_HALF), detail: [detailArea(launch)] });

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

/** Both planners share twelve route profiles. Split the longest legs first, down to about a ten kilometre spacing. */
const MAX_ROUTE_POINTS = 12;
export const PROFILE_SPACING_M = 10_000;
const round5 = (value: number): number => Math.round(value * 1e5) / 1e5;
export const pointKey = (point: PackPoint): string => `${round5(point.lat)},${round5(point.lon)}`;

/** Every known launch and the route profiles inside the pack. */
export function pointsInBounds(bounds: GeographicBounds, launches: readonly PackPoint[], line?: readonly PackPoint[]): PackPoint[] {
  const seen = new Set<string>(), points: PackPoint[] = [];
  const add = ({ lat, lon }: PackPoint) => {
    const key = pointKey({ lat, lon });
    if (seen.has(key)) return;
    seen.add(key);
    points.push({ lat, lon });
  };
  for (const point of launches) if (withinGeographicBounds(point.lat, point.lon, bounds)) add(point);
  if (line) for (const point of routeProfiles(line, seen)) if (withinGeographicBounds(point.lat, point.lon, bounds)) add(point);
  return points;
}

/** Profiles to download and to read offline. The route is stored as a five-decimal polyline. */
export function routeProfiles(line: readonly PackPoint[], covered?: ReadonlySet<string>): PackPoint[] {
  const points = line.map(({ lat, lon }) => ({ lat: round5(lat), lon: round5(lon) }));
  const unique = new Map(line.map(p => [pointKey(p), p]));
  if (unique.size > MAX_ROUTE_POINTS) return routePoints([...unique.values()], covered);
  while (unique.size < MAX_ROUTE_POINTS) {
    const spans = points.slice(1).map((p, i) => distanceM(points[i]!, p));
    const longest = Math.max(...spans);
    if (!(longest > PROFILE_SPACING_M)) break;
    const i = spans.indexOf(longest), a = points[i]!, b = points[i + 1]!;
    const mid = { lat: round5((a.lat + b.lat) / 2), lon: round5(lonNear((a.lon + lonNear(b.lon, a.lon)) / 2, 0)) };
    points.splice(i + 1, 0, mid);
    unique.set(pointKey(mid), mid);
  }
  return [...unique.values()];
}

/** Keep the stride except where it would skip the end of a leg at the edge of the route. */
function routePoints(line: PackPoint[], covered?: ReadonlySet<string>): PackPoint[] {
  const last = line.length - 1, pinned = new Set([0, last]);
  for (const values of [line.map(p => round5(p.lat)), line.map(p => round5(lonNear(p.lon, line[0]!.lon)))]) {
    pinned.add(values.indexOf(Math.min(...values)));
    pinned.add(values.indexOf(Math.max(...values)));
  }
  const chosen = new Set(Array.from({ length: MAX_ROUTE_POINTS }, (_, i) => Math.round(i * last / (MAX_ROUTE_POINTS - 1))));
  for (const pin of pinned) {
    if (chosen.has(pin)) continue;
    let nearest = Infinity;
    for (const i of chosen) if (!pinned.has(i) && Math.abs(i - pin) < Math.abs(nearest - pin)) nearest = i;
    chosen.delete(nearest);
    chosen.add(pin);
  }
  // A selected turnpoint already saved as a launch leaves a slot for another, in route order.
  if (covered?.size) {
    for (const i of chosen) if (covered.has(pointKey(line[i]!))) chosen.delete(i);
    for (let i = 0; i < line.length && chosen.size < MAX_ROUTE_POINTS; i++) if (!covered.has(pointKey(line[i]!))) chosen.add(i);
  }
  return line.filter((_, i) => chosen.has(i));
}
