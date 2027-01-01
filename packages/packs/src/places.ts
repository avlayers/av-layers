// The places both apps pass to `Packs.sync`, shaped alike: a difference would drop the other app's launch packs and points.
import type { GeoPoint } from '@av/client';
import type { Site } from '@av/client/sites';
import { lonNear } from '@av/contracts/geometry';
import { ROUTE_KEY, ROUTE_OFFLINE_KEY, storedRoute } from '@av/versions';

/** A place the pilot saved, as `SAVED_PLACES_KEY` stores it. */
export interface SavedPlace {
  readonly name: string;
  /** 5 decimals, the precision `site=` carries. */
  readonly lat: number;
  readonly lon: number;
  /** True for a pilot-saved point that is not a catalog launch. */
  readonly own?: true;
  /** Terrain-estimated sectors (`Site.wind`) of a point with no launch; 0 for flat ground, absent until estimated. */
  readonly wind?: number;
}

/** Half a 5-decimal grid step plus float slack: matches a raw click against its rounded saved coordinates. */
const SPOT_EPS = 5.5e-6;
/** The longest saved name, in UTF-16 units. */
export const MAX_NAME = 60;

const round5 = (value: number): number => Math.round(value * 1e5) / 1e5;

/** Stable 5-decimal key for a point, longitude wrapped to [-180, 180]. */
export const spotKey = (point: GeoPoint): string => `${round5(point.lat).toFixed(5)},${round5(lonNear(point.lon, 0)).toFixed(5)}`;

/** Whether two coordinates refer to the same saved place (within 5e-6°). */
export function sameSavedSpot(a: GeoPoint, b: GeoPoint): boolean {
  return Math.abs(a.lat - b.lat) <= SPOT_EPS && Math.abs(lonNear(a.lon - b.lon, 0)) <= SPOT_EPS;
}

/** Default name for a newly starred point without a launch; single place to swap in nearest-town naming later. */
export function defaultName(point: GeoPoint): string {
  return `${point.lat.toFixed(3)}°, ${lonNear(point.lon, 0).toFixed(3)}°`;
}

/** A stored entry as a saved place, rounded and wrapped, or null when it has no name or no valid point. */
export function normalizePlace(raw: unknown): SavedPlace | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const lat = item.lat, lon = item.lon;
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85) return null;
  const rounded = { lat: round5(lat), lon: round5(lonNear(lon, 0)) };
  const given = typeof item.name === 'string' ? item.name.trim().slice(0, MAX_NAME) : '';
  if (!given) return null;
  // A coordinate title follows the rounded point, so a click on a rounding boundary does not keep the unrounded thousandth.
  const name = given === defaultName({ lat, lon }) ? defaultName(rounded) : given;
  const wind = typeof item.wind === 'number' && Number.isInteger(item.wind) && item.wind >= 0 && item.wind <= 0xffff ? item.wind : undefined;
  return {
    name, lat: rounded.lat, lon: rounded.lon,
    ...(item.own === true ? { own: true as const } : {}),
    ...(wind !== undefined ? { wind } : {})
  };
}

/** Launches opened lately, as `RECENT_SITES_KEY` stores them: name and coordinates, unrounded; none from bad JSON. */
export function parseSites(text: string | null): Site[] {
  try {
    const stored: unknown = JSON.parse(text ?? '[]');
    return !Array.isArray(stored) ? [] : stored.filter(site => typeof site?.name === 'string' && site.name && Number.isFinite(site.lat) && Number.isFinite(site.lon) && Math.abs(site.lat) <= 85 && Math.abs(site.lon) <= 180)
      .map(site => ({ name: site.name as string, lat: site.lat as number, lon: site.lon as number }));
  } catch { return []; }
}

/** How many launches opened lately are kept. */
export const RECENT_SITES = 8;
/** `list` with `site` first, as stored: name and coordinates. */
export const withSite = (list: readonly Site[], site: Site): Site[] => [{ name: site.name, lat: site.lat, lon: site.lon }, ...list.filter(other => !sameSavedSpot(other, site))];

/**
 * The route kept offline, encoded as the planner stores routes: its pack follows this route, not the one on screen.
 * `1` (an older app's, here or in another tab) meant the planner's stored route: it becomes that route when read, which
 * the planner does before it stores another.
 */
export function keptRoute(read: (key: string) => string | null, write: (key: string, value: string | null) => void): string | null {
  const kept = read(ROUTE_OFFLINE_KEY);
  if (kept !== '1') return kept;
  const route = storedRoute(read(ROUTE_KEY))?.line ?? null;
  write(ROUTE_OFFLINE_KEY, route);
  return route;
}
