import { baseUnitSystem, formatAltitude, formatNumber, type DisplayUnits, type GeoPoint } from '@av/client';
import { compassPoint, displayedGustSpeed, displayedWindSpeed, METRES_PER_MILE } from '@av/contracts/units';
import { spotKey } from './saved-places';
import { countryName, matchSites, type CountryLabel, type Site } from '@av/client/sites';
import { distanceM } from '../map/mercator';
import type { LaunchFit } from './launch-fit';
import type { LaunchHazard } from './site-hazards';

export { fold, prepareSearch } from '@av/client/sites';

/** A search result: a launch, a town (`place: true`), or a typed coordinate pair (empty name), with its distance and bearing from the point its group measures from. */
export interface SiteHit extends Site {
  readonly distanceM: number;
  /** Degrees clockwise from north. */
  readonly bearing: number;
  /** True for a town/place row from `SiteIndex.places` rather than a launch. */
  readonly place?: true;
}

export interface SearchWind { readonly mps: number | null; readonly fromDeg: number | null; readonly gustMps: number | null }

/** Map marks and surface wind at one displayed hour ("Sun 14:00"). */
export interface SearchMarks {
  readonly hour: string;
  mark(site: GeoPoint): LaunchFit;
  hazard?(site: GeoPoint): LaunchHazard | null;
  wind?(site: GeoPoint): SearchWind | null;
  readonly gustWindowH?: number | null;
}

export function formatSurfaceWind(wind: SearchWind | null, units: DisplayUnits): string {
  if (!wind) return '–';
  const speed = wind.mps === null ? null : displayedWindSpeed(wind.mps, units);
  const gust = wind.gustMps === null ? null : displayedGustSpeed(wind.gustMps, units);
  return `${speed && wind.fromDeg !== null ? compassPoint(wind.fromDeg) + ' ' : ''}${speed ?? '–'} G${gust ?? '–'}`;
}

/** A titled run of results in the search box. */
export interface SiteResultGroup { readonly title: string; readonly hits: readonly SiteHit[]; readonly favourites?: boolean }

const RAD = Math.PI / 180;
/** Rows one search shows; with a town's launches listed too, the name matches take `TOWN_ROWS` of two more. */
const RESULTS = 8, TOWN_ROWS = 5;
/** Towns one search lists launches around, how far from a town its launches may be. */
const TOWNS = 2, TOWN_REACH_M = 40_000;
/** `site` with its distance and bearing from `near`. */
export function siteHit(site: Site, near: GeoPoint): SiteHit {
  const lat1 = near.lat * RAD, lat2 = site.lat * RAD, dLon = (site.lon - near.lon) * RAD;
  const bearing = Math.atan2(Math.sin(dLon) * Math.cos(lat2), Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon)) / RAD;
  return { ...site, distanceM: distanceM(near, site), bearing: (bearing + 360) % 360 };
}

const validPoint = (lat: number, lon: number): GeoPoint | null =>
  Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 85 && Math.abs(lon) <= 180 ? { lat, lon } : null;

/** Parses decimal, cardinal N/S/E/W, DMS, `geo:`, or map URLs (Google, Apple, OSM, Windy, AV Layers), or null. */
export function parsePoint(query: string): GeoPoint | null {
  const s = query.trim();
  if (!s) return null;
  const pair = /(?:^|[?&#])(?:site|ll|coordinate|q|query)=([+-]?\d{1,2}(?:\.\d+)?)(?:,|%2C)(?:\s|%20|\+)*([+-]?\d{1,3}(?:\.\d+)?)(?=[&#\s]|$)/i.exec(s)
    ?? /!3d([+-]?\d{1,2}(?:\.\d+)?)!4d([+-]?\d{1,3}(?:\.\d+)?)(?=[!/?&#\s]|$)/.exec(s)
    ?? /(?:^|[^@\w])@([+-]?\d{1,2}(?:\.\d+)?),([+-]?\d{1,3}(?:\.\d+)?)(?:[,/?&#\s]|$)/.exec(s);
  if (pair) return validPoint(Number(pair[1]), Number(pair[2]));
  const qLat = /(?:^|[?&#])m?lat=([+-]?\d{1,2}(?:\.\d+)?)(?=[&#\s]|$)/i.exec(s);
  const qLon = /(?:^|[?&#])m?(?:lon|lng)=([+-]?\d{1,3}(?:\.\d+)?)(?=[&#\s]|$)/i.exec(s);
  if (qLat && qLon) return validPoint(Number(qLat[1]), Number(qLon[1]));
  const mapUrl = /#map=\d{1,2}(?:\.\d+)?\/([+-]?\d{1,2}(?:\.\d+)?)\/([+-]?\d{1,3}(?:\.\d+)?)(?:[/?&#\s]|$)/i.exec(s)
    ?? /windy\.com\/([+-]?\d{1,2}(?:\.\d+)?)\/([+-]?\d{1,3}(?:\.\d+)?)(?:[/?&#\s]|$)/i.exec(s)
    ?? /windy\.com\/[^?#]*\?(?:[^&#]*,)?([+-]?\d{1,2}(?:\.\d+)?),([+-]?\d{1,3}(?:\.\d+)?),\d{1,2}(?:[,&#\s]|$)/i.exec(s)
    ?? /^geo:([+-]?\d{1,2}(?:\.\d+)?),([+-]?\d{1,3}(?:\.\d+)?)(?:,[+-]?\d+(?:\.\d+)?)?(?:[;?\s]|$)/i.exec(s);
  if (mapUrl) return validPoint(Number(mapUrl[1]), Number(mapUrl[2]));
  const inner = s.startsWith('(') && s.endsWith(')') ? s.slice(1, -1).trim() : s;
  const dec = /^([NS])?\s*([+-]?\d{1,2}(?:\.\d+)?)\s*[°º]?\s*([NS])?\s*[,;\s]\s*([EW])?\s*([+-]?\d{1,3}(?:\.\d+)?)\s*[°º]?\s*([EW])?$/i.exec(inner);
  if (dec) {
    const [, h1a, n1, h1b, h2a, n2, h2b] = dec;
    const h1 = h1a ?? h1b, h2 = h2a ?? h2b;
    if ((h1a && h1b) || (h2a && h2b) || Boolean(h1) !== Boolean(h2)) return null;
    if ((h1 && /^[+-]/.test(n1!)) || (h2 && /^[+-]/.test(n2!))) return null;
    return validPoint(Number(n1) * (h1 && /s/i.test(h1) ? -1 : 1), Number(n2) * (h2 && /w/i.test(h2) ? -1 : 1));
  }
  const dms = /^([NS])?\s*([+-]?\d{1,2})\s*[°º]\s*(\d{1,2}(?:\.\d+)?)\s*['′’](?:\s*(\d{1,2}(?:\.\d+)?)\s*(?:["″”]|''))?\s*([NS])?\s*[,;\s]\s*([EW])?\s*([+-]?\d{1,3})\s*[°º]\s*(\d{1,2}(?:\.\d+)?)\s*['′’](?:\s*(\d{1,2}(?:\.\d+)?)\s*(?:["″”]|''))?\s*([EW])?$/i.exec(inner);
  if (!dms) return null;
  const [, h1a, d1, m1, s1, h1b, h2a, d2, m2, s2, h2b] = dms;
  const h1 = h1a ?? h1b, h2 = h2a ?? h2b;
  if ((h1a && h1b) || (h2a && h2b) || Boolean(h1) !== Boolean(h2)) return null;
  if ((h1 && /^[+-]/.test(d1!)) || (h2 && /^[+-]/.test(d2!))) return null;
  const toDeg = (d: string, m: string, sec: string | undefined, hemi: string | undefined) => {
    const min = Number(m), ss = sec ? Number(sec) : 0;
    if (min >= 60 || ss >= 60 || (sec && m.includes('.'))) return Number.NaN;
    return (Math.abs(Number(d)) + min / 60 + ss / 3600) * (hemi ? (/^[sw]$/i.test(hemi) ? -1 : 1) : (d.startsWith('-') ? -1 : 1));
  };
  return validPoint(toDeg(d1!, m1!, s1, h1), toDeg(d2!, m2!, s2, h2));
}

const nearestFirst = (a: SiteHit, b: SiteHit) => a.distanceM - b.distanceM;

/** Directory results keep every launch match, then nearby launches for matching towns. */
export function directorySites(sites: readonly Site[], places: readonly Site[], query: string, country: string, label: CountryLabel): Site[] {
  const point = parsePoint(query);
  if (point) return [{ name: '', ...point }];
  const matches = matchSites(sites, places, query, { priority: place => Number(place.country !== country), label });
  if (!matches) return [];
  const results = matches.ranked.flat();
  if (!matches.towns.length) return results;
  const seen = new Set(results.map(spotKey));
  for (const { place } of matches.towns.slice(0, TOWNS)) {
    const nearby = nearestSites(sites, place, sites.length, TOWN_REACH_M, site => !seen.has(spotKey(site)));
    results.push(...nearby);
    for (const site of nearby) seen.add(spotKey(site));
  }
  return results;
}

/**
 * Results for a typed `query`, measured from `near`, in the order shown, each launch once:
 * - launches whose name (or English name) holds every word at the start of a name word, those `inView` first and
 *   whole-word matches before longer words;
 * - towns matching a full name or a prefix of at least four letters, then nearby launches by distance from each town;
 * - launches whose region or country, with the name, holds every word, nearest first;
 * - launches holding a word mid-name, nearest first;
 * - when nothing matched, names one letter off a long typed word.
 * "st" and "mt" also stand for their long forms. A coordinate pair gives that point alone.
 */
export function searchSites(sites: readonly Site[], places: readonly Site[], query: string, near: GeoPoint, inView: (site: Site) => boolean = () => false, extra: readonly Site[] = []): SiteResultGroup[] {
  const point = parsePoint(query);
  if (point) return [{ title: 'Coordinates', hits: [siteHit({ name: '', ...point }, near)] }];
  const matches = matchSites(sites, places, query, { priority: place => siteHit(place, near).distanceM, extra });
  if (!matches) return [];
  const { ranked } = matches, towns = matches.towns.slice(0, TOWNS);
  if (matches.similar) {
    const hits = ranked[0]!.map(site => siteHit(site, near)).sort(nearestFirst).slice(0, TOWN_ROWS);
    return hits.length ? [{ title: 'Similar names', hits }] : [];
  }
  const [wholly, partly, area, loose] = ranked.map(list => list.map(site => siteHit(site, near)).sort(nearestFirst)) as [SiteHit[], SiteHit[], SiteHit[], SiteHit[]];
  const exact = [...wholly, ...partly], here = exact.filter(inView), away = exact.filter(hit => !inView(hit));
  const same = (a: GeoPoint, b: GeoPoint) => a.lat === b.lat && a.lon === b.lon;
  // With a town's launches to list, the name matches make room for them.
  const taken = [...here.slice(0, TOWN_ROWS), ...away.slice(0, Math.max(0, TOWN_ROWS - here.length))];
  const around = towns.map(({ place }) => {
    const hits = nearestSites(sites, place, Math.ceil(TOWN_ROWS / towns.length), TOWN_REACH_M, site => !taken.some(hit => same(hit, site)));
    taken.push(...hits);
    return { place, hits };
  }).filter(town => town.hits.length);
  const names = around.length ? TOWN_ROWS : RESULTS, hereShown = here.slice(0, names), awayShown = away.slice(0, names - hereShown.length);
  const shown = [...hereShown, ...awayShown, ...around.flatMap(town => town.hits)], fresh = (hit: SiteHit) => !shown.some(other => same(other, hit));
  const room = RESULTS + (around.length ? 2 : 0) - shown.length, byArea = area.filter(fresh).slice(0, Math.max(0, room));
  // Two towns of one name and country are told apart by region.
  const country = (place: Site) => place.country ? `, ${countryName(place.country)}` : '';
  const title = (place: Site) => `Near ${place.name}${around.some(town => town.place !== place && town.place.country === place.country) && place.region ? `, ${place.region}` : ''}${country(place)}`;
  const placeHits: SiteHit[] = towns.map(({ place }) => ({ ...siteHit(place, near), place: true as const }));
  return [
    { title: 'In this view', hits: hereShown }, { title: 'Elsewhere', hits: awayShown },
    { title: 'Places', hits: placeHits },
    ...around.map(town => ({ title: title(town.place), hits: town.hits })),
    { title: 'By region', hits: byArea }, { title: 'Other matches', hits: loose.filter(fresh).slice(0, Math.max(0, room - byArea.length)) }
  ].filter(group => group.hits.length);
}

/** The `limit` launches of `sites` nearest `near` within `withinM` that pass `keep`. */
export function nearestSites(sites: readonly Site[], near: GeoPoint, limit: number, withinM = 100_000, keep: (site: Site) => boolean = () => true): SiteHit[] {
  // Round down for the coarse candidate box. The distance check trims the excess.
  const searchMetresPerDegree = 111_000;
  const reach = withinM / searchMetresPerDegree, wide = reach / Math.max(0.05, Math.cos(near.lat * RAD));
  return sites.filter(site => Math.abs(site.lat - near.lat) <= reach && (Math.abs(site.lon - near.lon) <= wide || Math.abs(site.lon - near.lon) >= 360 - wide) && keep(site))
    .map(site => siteHit(site, near)).filter(item => item.distanceM <= withinM).sort(nearestFirst).slice(0, limit);
}

/** "3 km SE" or "1.9 mi SE"; "here" within 50 m. */
export function formatAway(item: SiteHit, units: DisplayUnits): string {
  if (item.distanceM < 50) return 'here';
  const imperial = baseUnitSystem(units) === 'imperial';
  const value = item.distanceM / (imperial ? METRES_PER_MILE : 1000);
  return `${value < 10 ? value.toFixed(1) : formatNumber(Math.round(value))} ${imperial ? 'mi' : 'km'} ${compassPoint(item.bearing)}`;
}

/** "Otago, New Zealand · 1,240 m": what the launch's index row knows of where it is. */
export function formatPlace(site: Site, units: DisplayUnits): string {
  const area = [site.region, site.country && countryName(site.country)].filter(Boolean).join(', ');
  return [area, site.altitude ? formatAltitude(site.altitude, units) : ''].filter(Boolean).join(' · ');
}

/** "Good wind N, NW · possible NE" from a launch's `wind`; "Possible wind NE" where no sector is rated good; "(from terrain)" when `estimated`. */
export function formatWind(wind: number, estimated = false): string {
  const [possible, good] = [1, 2].map(level => [0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => (wind >> (2 * i) & 3) === level ? [compassPoint(i * 45)] : []).join(', ')) as [string, string];
  return `${good ? `Good wind ${good}${possible && ` · possible ${possible}`}` : `Possible wind ${possible}`}${estimated ? ' (from terrain)' : ''}`;
}
