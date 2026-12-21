import { formatAltitude, formatNumber, type GeoPoint, type UnitSystem } from '@av/client';
import { compassPoint, displayedGustSpeed, displayedWindSpeed } from '@av/contracts/units';
import { spotKey } from './saved-places';
import type { Site } from './site-catalog';
import { distanceM } from '../map/mercator';
import type { LaunchFit } from './launch-fit';
import type { LaunchHazard } from './site-hazards';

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

export function formatSurfaceWind(wind: SearchWind | null, units: UnitSystem): string {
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
/** Towns one search lists launches around, how far from a town its launches may be, and the letters of a town's name that bring it up. */
const TOWNS = 2, TOWN_REACH_M = 40_000, TOWN_LETTERS = 4;
const folded = new WeakMap<readonly Site[], Keys>();

/** Letters that NFD leaves whole, as typed on a keyboard without them. */
const PLAIN: Record<string, string> = { ø: 'o', ł: 'l', ß: 'ss', æ: 'ae', œ: 'oe', ı: 'i', đ: 'd', ð: 'd', þ: 'th' };

/** Lower case without accents, every run of punctuation or spaces one space: "Sørli (Nord)" is "sorli nord". */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[øłßæœıđðþ]/g, letter => PLAIN[letter]!).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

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

/** Spellings typed for one another; each stands for the rest as a whole name word. */
const ALIKE = [['st', 'saint', 'sainte', 'sankt'], ['mt', 'mont', 'monte', 'mount', 'mountain']];
/** A typed word this long may be one letter off when nothing matches as typed. */
const TYPO_LETTERS = 6;

type CountryLabel = (code: string) => string;
interface Keys { readonly name: string[]; readonly area: string[]; readonly label: CountryLabel | undefined }

/** Folded names (with the English name) and areas (region, its English name, country) per `sites` array, built once. */
function keysOf(sites: readonly Site[], label?: CountryLabel): Keys {
  let keys = folded.get(sites);
  if (!keys || keys.label !== label) {
    keys = { name: [], area: [], label };
    const areas = new Map<string, string>();
    for (const site of sites) {
      const id = `${site.region}|${site.country}`;
      let area = areas.get(id);
      if (area === undefined) {
        const country = site.country ? countryName(site.country) : '';
        const alias = site.country && label ? label(site.country) : '';
        area = fold(`${site.region ?? ''} ${site.regionEnglish ?? ''} ${country} ${alias === country ? '' : alias}`);
        areas.set(id, area);
      }
      keys.name.push(fold(site.english ? `${site.name} ${site.english}` : site.name));
      keys.area.push(area);
    }
    folded.set(sites, keys);
  }
  return keys;
}

/** Folds the names of `sites` ahead of the first search. */
export function prepareSearch(sites: readonly Site[], label?: CountryLabel): void { keysOf(sites, label); }

const starts = (key: string, word: string) => key.startsWith(word) || key.includes(` ${word}`);
const whole = (key: string, word: string) => ` ${key} `.includes(` ${word} `);

/** Whether `a` becomes `b` by at most one inserted, dropped, changed or swapped letter. */
function oneOff(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const rest = (x: number, y: number) => a.slice(i + x) === b.slice(i + y);
  return rest(1, 1) || rest(1, 0) || rest(0, 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && rest(2, 2));
}

/** Whether a word of `key` begins like `word` give or take one letter after the first. */
function startsNearly(key: string, word: string): boolean {
  for (const token of key.split(' ')) {
    if (token[0] !== word[0]) continue;
    for (let length = word.length - 1; length <= word.length + 1; length++) if (oneOff(word, token.slice(0, length))) return true;
  }
  return false;
}

const nearestFirst = (a: SiteHit, b: SiteHit) => a.distanceM - b.distanceM;

function matchSites(sites: readonly Site[], places: readonly Site[], query: string, priority: (place: Site) => number, extra: readonly Site[] = [], label?: CountryLabel) {
  const text = fold(query), words = text.split(' ').filter(Boolean);
  if (!words.length) return null;
  const townKeys = keysOf(places), alike = words.map(word => ALIKE.find(list => list.includes(word)));
  const named = (name: string, w: number) => starts(name, words[w]!) || alike[w]?.some(other => whole(name, other));
  // 0: every word is a whole name word, 1: every word starts one, 2: a word is found only in the region or country, 3: a word sits mid-name.
  const ranked: Site[][] = [[], [], [], []];
  const lists = extra.length ? [sites, extra] : [sites];
  for (const list of lists) {
    const keys = keysOf(list, label);
    for (let i = 0; i < list.length; i++) {
      const name = keys.name[i]!;
      let rank = 0, nearMiss = false, namedCount = 0;
      for (let w = 0; w < words.length && rank >= 0; w++) {
        const word = words[w]!;
        if (named(name, w)) { namedCount++; rank = Math.max(rank, whole(name, word) || alike[w] ? 0 : 1); }
        else if (starts(keys.area[i]!, word)) rank = Math.max(rank, 2);
        else if (name.includes(word)) rank = 3;
        else if (!nearMiss && words.length >= 3 && word.length >= 2 && name.split(' ').some(token => token.length >= 2 && oneOff(word, token))) { nearMiss = true; rank = Math.max(rank, 1); }
        else rank = -1;
      }
      if (nearMiss && namedCount < 2) rank = -1;
      if (rank >= 0) ranked[rank]!.push(list[i]!);
    }
  }
  const towns = [];
  for (let i = 0; i < places.length; i++) {
    const key = townKeys.name[i]!;
    if (key !== text && (text.length < TOWN_LETTERS || !key.startsWith(text))) continue;
    const place = places[i]!;
    towns.push({ place, whole: key === text, away: priority(place) });
  }
  towns.sort((a, b) => Number(b.whole) - Number(a.whole) || a.away - b.away);
  if (towns.length > TOWNS) towns.length = TOWNS;
  if (!towns.length && ranked.every(list => !list.length) && words.some(word => word.length >= TYPO_LETTERS)) {
    for (const list of lists) {
      const keys = keysOf(list, label);
      for (let i = 0; i < list.length; i++) {
        const name = keys.name[i]!;
        if (words.every((word, w) => named(name, w) || word.length >= TYPO_LETTERS && startsNearly(name, word))) ranked[0]!.push(list[i]!);
      }
    }
    return { ranked, towns, similar: true };
  }
  return { ranked, towns, similar: false };
}

/** Directory results keep every launch match, then nearby launches for matching towns. */
export function directorySites(sites: readonly Site[], places: readonly Site[], query: string, country: string, label: CountryLabel): Site[] {
  const point = parsePoint(query);
  if (point) return [{ name: '', ...point }];
  const matches = matchSites(sites, places, query, place => Number(place.country !== country), [], label);
  if (!matches) return [];
  const results = matches.ranked.flat();
  if (!matches.towns.length) return results;
  const seen = new Set(results.map(spotKey));
  for (const { place } of matches.towns) {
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
  const matches = matchSites(sites, places, query, place => siteHit(place, near).distanceM, extra);
  if (!matches) return [];
  const { ranked, towns } = matches;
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
  const reach = withinM / 111_000, wide = reach / Math.max(0.05, Math.cos(near.lat * RAD));
  return sites.filter(site => Math.abs(site.lat - near.lat) <= reach && (Math.abs(site.lon - near.lon) <= wide || Math.abs(site.lon - near.lon) >= 360 - wide) && keep(site))
    .map(site => siteHit(site, near)).filter(item => item.distanceM <= withinM).sort(nearestFirst).slice(0, limit);
}

/** "3 km SE" or "1.9 mi SE"; "here" within 50 m. */
export function formatAway(item: SiteHit, units: UnitSystem): string {
  if (item.distanceM < 50) return 'here';
  const value = item.distanceM / (units === 'imperial' ? 1609.344 : 1000);
  return `${value < 10 ? value.toFixed(1) : formatNumber(Math.round(value))} ${units === 'imperial' ? 'mi' : 'km'} ${compassPoint(item.bearing)}`;
}

let regions: Intl.DisplayNames | null | undefined;
/** The country's name in the browser's language, or the code where the browser has none. */
function countryName(code: string): string {
  if (regions === undefined) { try { regions = new Intl.DisplayNames(undefined, { type: 'region' }); } catch { regions = null; } }
  try { return regions?.of(code) ?? code; } catch { return code; }
}

/** "Otago, New Zealand · 1,240 m": what the launch's index row knows of where it is. */
export function formatPlace(site: Site, units: UnitSystem): string {
  const area = [site.region, site.country && countryName(site.country)].filter(Boolean).join(', ');
  return [area, site.altitude ? formatAltitude(site.altitude, units) : ''].filter(Boolean).join(' · ');
}

/** "Good wind N, NW · possible NE" from a launch's `wind`; "Possible wind NE" where no sector is rated good; "(from terrain)" when `estimated`. */
export function formatWind(wind: number, estimated = false): string {
  const [possible, good] = [1, 2].map(level => [0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => (wind >> (2 * i) & 3) === level ? [compassPoint(i * 45)] : []).join(', ')) as [string, string];
  return `${good ? `Good wind ${good}${possible && ` · possible ${possible}`}` : `Possible wind ${possible}`}${estimated ? ' (from terrain)' : ''}`;
}
