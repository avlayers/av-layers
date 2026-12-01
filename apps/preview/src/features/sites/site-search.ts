import type { GeoPoint, UnitSystem } from '@av/client';
import type { Site } from './site-catalog';

/** A search result: a launch, or a typed coordinate pair (empty name), with its distance and bearing from the map centre. */
export interface SiteHit extends Site {
  readonly distanceM: number;
  /** Degrees clockwise from north. */
  readonly bearing: number;
}

/** A titled run of results in the search box. */
export interface SiteResultGroup { readonly title: string; readonly hits: readonly SiteHit[] }

const RAD = Math.PI / 180, EARTH_RADIUS_M = 6_371_008.8;
/** Results one search shows. */
const RESULTS = 8;
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const folded = new WeakMap<readonly Site[], string[]>();

/** Letters that NFD leaves whole, as typed on a keyboard without them. */
const PLAIN: Record<string, string> = { ø: 'o', ł: 'l', ß: 'ss', æ: 'ae', œ: 'oe', ı: 'i', đ: 'd', ð: 'd', þ: 'th' };

/** Lower case without accents, every run of punctuation or spaces one space: "Sørli (Nord)" is "sorli nord". */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[øłßæœıđðþ]/g, letter => PLAIN[letter]!).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** `site` with its distance and bearing from `near`. */
export function siteHit(site: Site, near: GeoPoint): SiteHit {
  const lat1 = near.lat * RAD, lat2 = site.lat * RAD, dLon = (site.lon - near.lon) * RAD;
  const a = Math.sin((lat2 - lat1) / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  const bearing = Math.atan2(Math.sin(dLon) * Math.cos(lat2), Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon)) / RAD;
  return { ...site, distanceM: 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a))), bearing: (bearing + 360) % 360 };
}

/** "45.81, 6.25" or "45.81 6.25" as a point, or null. */
export function parsePoint(query: string): GeoPoint | null {
  const match = /^\s*(-?\d{1,2}(?:\.\d+)?)°?\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)°?\s*$/.exec(query);
  if (!match) return null;
  const lat = Number(match[1]), lon = Number(match[2]);
  return Math.abs(lat) <= 85 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

/**
 * The launches of `sites` whose name holds every word of `query`: those `inView` first, then those with the most
 * query words at the start of a name word, then the nearest to `near`.
 * A coordinate pair gives that point alone. Folded names are kept per `sites` array.
 */
export function findSites(sites: readonly Site[], query: string, near: GeoPoint, inView: (site: Site) => boolean = () => false): SiteHit[] {
  const point = parsePoint(query);
  if (point) return [siteHit({ name: '', ...point }, near)];
  const words = fold(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  let keys = folded.get(sites);
  if (!keys) folded.set(sites, keys = sites.map(site => fold(site.name)));
  const found: { away: number; score: number; hit: SiteHit }[] = [];
  for (let i = 0; i < sites.length; i++) {
    const key = keys[i]!;
    let score = 0;
    for (const word of words) {
      if (!key.includes(word)) { score = -1; break; }
      if (!key.startsWith(word) && !key.includes(` ${word}`)) score++;
    }
    if (score >= 0) found.push({ away: inView(sites[i]!) ? 0 : 1, score, hit: siteHit(sites[i]!, near) });
  }
  return found.sort((a, b) => a.away - b.away || a.score - b.score || a.hit.distanceM - b.hit.distanceM).slice(0, RESULTS).map(item => item.hit);
}

/** The `limit` launches of `sites` nearest `near` within `withinM`. */
export function nearestSites(sites: readonly Site[], near: GeoPoint, limit: number, withinM = 100_000): SiteHit[] {
  return sites.map(site => siteHit(site, near)).filter(item => item.distanceM <= withinM).sort((a, b) => a.distanceM - b.distanceM).slice(0, limit);
}

/** "3 km SE" or "1.9 mi SE"; "here" within 50 m. */
export function formatAway(item: SiteHit, units: UnitSystem): string {
  if (item.distanceM < 50) return 'here';
  const value = item.distanceM / (units === 'imperial' ? 1609.344 : 1000);
  return `${value < 10 ? value.toFixed(1) : Math.round(value).toLocaleString('en-US')} ${units === 'imperial' ? 'mi' : 'km'} ${COMPASS[Math.round(item.bearing / 45) % 8]}`;
}

let regions: Intl.DisplayNames | null | undefined;
/** The country's name in the browser's language, or the code where the browser has none. */
export function countryName(code: string): string {
  if (regions === undefined) { try { regions = new Intl.DisplayNames(undefined, { type: 'region' }); } catch { regions = null; } }
  try { return regions?.of(code) ?? code; } catch { return code; }
}
