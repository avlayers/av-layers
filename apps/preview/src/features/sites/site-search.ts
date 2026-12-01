import { formatAltitude, type GeoPoint, type UnitSystem } from '@av/client';
import type { Site } from './site-catalog';

/** A search result: a launch, or a typed coordinate pair (empty name), with its distance and bearing from the point its group measures from. */
export interface SiteHit extends Site {
  readonly distanceM: number;
  /** Degrees clockwise from north. */
  readonly bearing: number;
}

/** A titled run of results in the search box. */
export interface SiteResultGroup { readonly title: string; readonly hits: readonly SiteHit[] }

const RAD = Math.PI / 180, EARTH_RADIUS_M = 6_371_008.8;
/** Rows one search shows; with a town's launches listed too, the name matches take `TOWN_ROWS` of two more. */
const RESULTS = 8, TOWN_ROWS = 5;
/** Towns one search lists launches around, and how far from a town its launches may be. */
const TOWNS = 2, TOWN_REACH_M = 40_000;
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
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

/** Spellings typed for one another; each stands for the rest as a whole name word. */
const ALIKE = [['st', 'saint', 'sainte', 'sankt'], ['mt', 'mont', 'monte', 'mount', 'mountain']];
/** A typed word this long may be one letter off when nothing matches as typed. */
const TYPO_LETTERS = 6;

interface Keys { readonly name: string[]; readonly area: string[] }

/** Folded names (with the English name) and areas (region, its English name, country) per `sites` array, built once. */
function keysOf(sites: readonly Site[]): Keys {
  let keys = folded.get(sites);
  if (!keys) {
    keys = { name: [], area: [] };
    const areas = new Map<string, string>();
    for (const site of sites) {
      const id = `${site.region}|${site.country}`;
      let area = areas.get(id);
      if (area === undefined) areas.set(id, area = fold(`${site.region ?? ''} ${site.regionEnglish ?? ''} ${site.country ? countryName(site.country) : ''}`));
      keys.name.push(fold(site.english ? `${site.name} ${site.english}` : site.name));
      keys.area.push(area);
    }
    folded.set(sites, keys);
  }
  return keys;
}

/** Folds the names of `sites` ahead of the first search. */
export function prepareSearch(sites: readonly Site[]): void { keysOf(sites); }

const starts = (key: string, word: string) => key.startsWith(word) || key.includes(` ${word}`);
const whole = (key: string, word: string) => ` ${key} `.includes(` ${word} `);

/** Whether `a` becomes `b` by at most one inserted, dropped or changed letter. */
function oneOff(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const rest = (x: number, y: number) => a.slice(i + x) === b.slice(i + y);
  return rest(1, 1) || rest(1, 0) || rest(0, 1);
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

/**
 * Results for a typed `query`, measured from `near`, in the order shown:
 * - launches whose name (or English name) holds every word at the start of a name word, those `inView` first;
 * - for a town's name, the launches around that town, measured from it;
 * - launches whose region or country, with the name, holds every word, nearest first;
 * - launches holding a word mid-name, nearest first;
 * - when nothing matched, names one letter off a long typed word.
 * "st" and "mt" also stand for their long forms. A coordinate pair gives that point alone.
 */
export function searchSites(sites: readonly Site[], places: readonly Site[], query: string, near: GeoPoint, inView: (site: Site) => boolean = () => false): SiteResultGroup[] {
  const point = parsePoint(query);
  if (point) return [{ title: 'Coordinates', hits: [siteHit({ name: '', ...point }, near)] }];
  const text = fold(query), words = text.split(' ').filter(Boolean);
  if (!words.length) return [];
  const keys = keysOf(sites), townKeys = keysOf(places), alike = words.map(word => ALIKE.find(list => list.includes(word)));
  // 0: every word starts a name word, 1: a word sits mid-name, 2: a word is found only in the region or country.
  const ranked: SiteHit[][] = [[], [], []];
  for (let i = 0; i < sites.length; i++) {
    const name = keys.name[i]!;
    let rank = 0;
    for (let w = 0; w < words.length && rank >= 0; w++) {
      const word = words[w]!;
      if (starts(name, word) || alike[w]?.some(other => whole(name, other))) continue;
      if (name.includes(word)) rank = Math.max(rank, 1);
      else rank = starts(keys.area[i]!, word) ? 2 : -1;
    }
    if (rank >= 0) ranked[rank]!.push(siteHit(sites[i]!, near));
  }
  const [exact, loose, area] = ranked.map(list => list.sort(nearestFirst)) as [SiteHit[], SiteHit[], SiteHit[]];
  const towns = text.length < 3 ? [] : places.map((place, i) => ({ place, key: townKeys.name[i]! })).filter(town => town.key.startsWith(text)).map(({ place, key }) => ({ place, whole: key === text, away: siteHit(place, near).distanceM }))
    .sort((a, b) => Number(b.whole) - Number(a.whole) || a.away - b.away).slice(0, TOWNS);
  const names = towns.length ? TOWN_ROWS : RESULTS, here = exact.filter(inView).slice(0, names);
  const elsewhere = exact.filter(hit => !inView(hit)).slice(0, names - here.length);
  const groups: SiteResultGroup[] = [{ title: 'In this view', hits: here }, { title: 'Elsewhere, nearest first', hits: elsewhere }];
  let room = RESULTS + (towns.length ? 2 : 0) - here.length - elsewhere.length;
  const same = (a: GeoPoint, b: GeoPoint) => a.lat === b.lat && a.lon === b.lon;
  for (const { place } of towns) {
    const taken = groups.flatMap(group => group.hits);
    const hits = nearestSites(sites, place, Math.min(room, Math.ceil(TOWN_ROWS / towns.length)), TOWN_REACH_M, site => !taken.some(hit => same(hit, site)));
    const country = hits.find(hit => hit.country)?.country;
    groups.push({ title: `Near ${place.name}${country ? `, ${countryName(country)}` : ''}`, hits });
    room -= hits.length;
  }
  const byArea = area.slice(0, Math.max(0, room));
  groups.push({ title: 'By region or country', hits: byArea }, { title: 'Within a name', hits: loose.slice(0, Math.max(0, room - byArea.length)) });
  const found = groups.filter(group => group.hits.length);
  if (found.length || !words.some(word => word.length >= TYPO_LETTERS)) return found;
  const similar: SiteHit[] = [];
  for (let i = 0; i < sites.length; i++) {
    const name = keys.name[i]!;
    if (words.every(word => starts(name, word) || word.length >= TYPO_LETTERS && startsNearly(name, word))) similar.push(siteHit(sites[i]!, near));
  }
  return similar.length ? [{ title: 'Similar names', hits: similar.sort(nearestFirst).slice(0, TOWN_ROWS) }] : [];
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
  return `${value < 10 ? value.toFixed(1) : Math.round(value).toLocaleString('en-US')} ${units === 'imperial' ? 'mi' : 'km'} ${COMPASS[Math.round(item.bearing / 45) % 8]}`;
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

/** "N, NE": the sectors of a launch's `wind` rated `level` (2 good, 1 possible). */
export function windSectors(wind: number, level: 1 | 2): string {
  return COMPASS.filter((_, i) => (wind >> (2 * i) & 3) === level).join(', ');
}
