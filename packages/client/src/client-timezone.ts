import tzLookup from '@photostructure/tz-lookup';
import { distanceM, METRES_PER_DEGREE, normalizeLon } from '@av/contracts/geometry';
import { formatPlaceTime, isUtcZone, longitudeOffsetHours, shortTimeZoneNameAt, timeZoneOffsetMinutesAt, type PlaceTimeStyle } from './client-time.ts';
import { SITE_ZONE_OVERRIDES } from './site-zones.ts';

export { shortTimeZoneNameAt, timeZoneOffsetMinutesAt };
import type { GeoPoint } from './client-types.ts';

const OVERRIDE_RADIUS_M = 1_000;
const OVERRIDE_LAT_DEG = OVERRIDE_RADIUS_M / METRES_PER_DEGREE;

interface SiteTimeZoneResolution {
  readonly timeZone: string;
  readonly isUtcFallback: boolean;
}

/** Fixed solar UTC offset IANA identifier (`Etc/GMT±N`) from longitude. */
function timeZoneForLongitude(lon: number): string {
  const offsetHours = longitudeOffsetHours(lon);
  return offsetHours === 0 ? 'Etc/UTC' : `Etc/GMT${offsetHours > 0 ? '-' : '+'}${Math.abs(offsetHours)}`;
}

/** Raw `@photostructure/tz-lookup` zone without border-launch overrides. */
export function baseCivilZone(lat: number, lon: number): string | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90) return null;
  try { return tzLookup(lat, normalizeLon(lon)) || null; } catch { return null; }
}

function siteZoneOverride(lat: number, lon: number): string | null {
  let best = OVERRIDE_RADIUS_M;
  let match: string | null = null;
  for (const [zone, coords] of Object.entries(SITE_ZONE_OVERRIDES)) {
    let y = 0;
    let x = 0;
    for (let i = 0; i < coords.length; i += 2) {
      y += coords[i]!;
      x += coords[i + 1]!;
      const slat = y / 1e3;
      if (Math.abs(lat - slat) > OVERRIDE_LAT_DEG) continue;
      const d = distanceM({ lat, lon }, { lat: slat, lon: x / 1e3 });
      if (d <= best) {
        best = d;
        match = zone;
      }
    }
  }
  return match;
}

/**
 * Resolves the civil IANA time zone for `(lat, lon)`, checking exact border-launch overrides
 * within 1 km before `@photostructure/tz-lookup`, and returning `{ timeZone: 'UTC', isUtcFallback: true }`
 * over international waters.
 */
export function resolveSiteTimeZone(lat: number, lon: number): SiteTimeZoneResolution {
  const timeZone = civilZone(lat, lon);
  return !timeZone || timeZone.startsWith('Etc/') ? { timeZone: 'UTC', isUtcFallback: true } : { timeZone, isUtcFallback: false };
}

function civilZone(lat: number, lon: number): string | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90) return null;
  const wrappedLon = normalizeLon(lon);
  return siteZoneOverride(lat, wrappedLon) ?? baseCivilZone(lat, wrappedLon);
}

/** Map clock zone: civil on land, nautical offshore, UTC when lookup fails. */
export function mapClockTimeZone(lat: number, lon: number): string {
  const timeZone = civilZone(lat, lon);
  return timeZone?.startsWith('Etc/') ? timeZoneForLongitude(lon) : timeZone ?? 'UTC';
}

/** Per-instant civil UTC offset and fallback metadata for a geographic point. */
export function pointOffsetMinutesAt(
  point: GeoPoint,
  validMs: number,
  explicitTimeZone?: string,
): { readonly offsetMinutes: number; readonly timeZone: string; readonly isUtcFallback: boolean } {
  const resolved = explicitTimeZone
    ? { timeZone: explicitTimeZone, isUtcFallback: isUtcZone(explicitTimeZone) }
    : resolveSiteTimeZone(point.lat, point.lon);
  return {
    offsetMinutes: timeZoneOffsetMinutesAt(validMs, resolved.timeZone),
    timeZone: resolved.timeZone,
    isUtcFallback: resolved.isUtcFallback,
  };
}

/** Formats an instant at a point using its civil time zone, labeling unmapped offshore sites as UTC. */
export function formatSitePlaceTime(
  validMs: number,
  point: GeoPoint,
  style: PlaceTimeStyle = 'stamp',
  explicitTimeZone?: string,
): string {
  if (!Number.isFinite(validMs)) return '—';
  const resolved = pointOffsetMinutesAt(point, validMs, explicitTimeZone);
  if (!resolved.isUtcFallback) return formatPlaceTime(validMs, resolved.offsetMinutes, style);
  const date = new Date(validMs);
  const clock = `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')} UTC`;
  if (style === 'clock') return clock;
  const monthDay = date.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
  return `${monthDay}, ${clock} (UTC fallback)`;
}
