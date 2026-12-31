// Builds the preview's flying-site tiles and search index.
// Usage: pnpm sites:build <collection.json> <admin-1.geojson> <populated-places.geojson> [terrain-cache.json]
//   collection: a `flying-site-collection` (schema v2) export
//   admin-1, populated places: Natural Earth 1:10m `ne_10m_admin_1_states_provinces` and
//   `ne_10m_populated_places_simple` as GeoJSON
//   terrain cache: launch terrain read earlier (site-terrain.ts), default output/site-terrain.json
// Writes apps/preview/public/sites/<content hash>/<x * 64 + y>.json per non-empty z6 Web Mercator tile, the search
// index index.json beside them, packages/client/src/site-version.ts, the shared tile bitmap, and
// scripts/site-slug-aliases.json: the old slugs of launches whose slug changed, so their links still open.
import { METRES_PER_FOOT as FOOT_M } from '@av/contracts/units';
import { distanceM, METRES_PER_DEGREE, normalizeLon } from '@av/contracts/geometry';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { find as exactZonesAt } from 'geo-tz/all';
import { closedSiteName, paraglidingExcludedName } from '@av/contracts/site-name';
import { decodeIndex, SITE_ZOOM, siteTileAt, type SiteIndex as ClientSiteIndex } from '@av/client/sites';
import { SITE_PRIOR_VERSIONS, SITE_TILES } from '@av/client/site-version';
import { baseCivilZone, timeZoneOffsetMinutesAt } from '@av/client/timezone';
import { createSiteSlugIndex, nextSlugAliases, slugShards } from '../apps/preview/src/features/sites/site-slug';
import { enrichSitesFromTiles } from '../apps/preview/src/features/sites/site-slug-tiles';
import { widenSectors } from '../apps/preview/src/features/sites/site-facing';
import { launchTerrain, type LaunchTerrain } from './site-terrain';
import { formatSlugAliases, readSlugAliases, readSlugIndex, SLUG_ALIASES } from './site-slugs';

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

interface SourceSite {
  source: string;
  source_id: string;
  kind: string;
  roles: readonly string[];
  name: string | null;
  country_code?: string | null;
  location: { lat: number; lng: number; altitude_m?: number | null };
  wind?: Partial<Record<typeof COMPASS[number] | 'direction' | 'direction_ideal', string | null>> | null;
  // The original record can include nested landing metadata.
  tags?: Record<string, unknown> | null;
}

interface Collection { schema_version: string; generated_utc: string; sites: readonly SourceSite[] }

/** Each file keeps one section per upstream source (`pge`, `osm`), under that source's licence (see the sites README). */
const SITE_SOURCES = { paraglidingearth: 'pge', openstreetmap: 'osm' } as const;
type SourceId = keyof typeof SITE_SOURCES;

/** One source's launches as columns; the optional ones are absent where no row has a value. */
export interface SiteSection {
  name: string[];
  /** 1e-5° integers, each the difference from the previous row. */
  lat: number[];
  lon: number[];
  /** Tiles: two bits per compass sector from N clockwise, 2 good and 1 possible; 0 where neither the source nor the terrain says. */
  wind?: number[];
  /** Tiles: 1 where `wind` is the slope the launch faces, for want of the source's directions. */
  est?: number[];
  /** Tiles: the source's numeric id of the launch, or 0. */
  ref?: number[];
  /** Tiles: rows that are closed, or not for paragliders, by their name or tags. */
  shut?: number[];
  /** Index: row of `regions`, or -1. */
  rg?: number[];
  /** Metres above sea level to 10 m, the source's or else the terrain's, or 0 where unknown. */
  alt?: number[];
  /** Index: the English name where it differs, else ''. */
  en?: string[];
}

export type SiteTile = Partial<Record<'pge' | 'osm', SiteSection>>;

/** A first-level division: its name, ISO 3166-1 alpha-2 country code and English name where that differs. */
export type Region = readonly [name: string, country: string, english?: string];
export type RegionFinder = (lat: number, lon: number) => Region | null;

export interface SiteIndex extends SiteTile {
  regions: Region[];
  /** Towns with a launch nearby, as a section without a source. */
  places: Pick<SiteSection, 'name' | 'lat' | 'lon' | 'rg'>;
}

interface Row { name: string; lat: number; lon: number; site: SourceSite }

const SCALE = 1e5;
const isLaunch = (site: SourceSite) => ['takeoff', 'towing', 'training'].includes(site.kind)
  || (site.kind === 'toplanding' && site.roles.includes('takeoff'));
// Two decimals or fewer on both axes is about a kilometre of doubt: too coarse to snap a forecast to.
const coarse = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
const delta = (values: number[]) => values.map((value, i) => value - (i ? values[i - 1]! : 0));
const byLon = (a: { lon: number; lat: number; name: string }, b: { lon: number; lat: number; name: string }) => a.lon - b.lon || a.lat - b.lat || a.name.localeCompare(b.name);
const tagText = (value: unknown) => typeof value === 'string' ? value : '';
/** Characters 0x80 to 0x9f of Windows-1252. */
const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
/** Repairs UTF-8 that was decoded as Windows-1252, once or several times: `EdelweiÃŸspitze`. Other text does not change. */
export function repaired(text: string): string {
  const bytes = [...text].map(sign => CP1252.includes(sign) ? 0x80 + CP1252.indexOf(sign) : sign.codePointAt(0)!);
  if (!bytes.some(byte => byte > 0x7f) || bytes.some(byte => byte > 0xff)) return text;
  try {
    return repaired(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes)));
  } catch {
    return text;
  }
}
const tidy = (text: unknown) => repaired(tagText(text)).replace(/\s+/g, ' ').trim();

/** Launches grouped by tile key (rows sorted by longitude), then by source. */
function launchRows(collection: Collection): Map<number, Map<SourceId, Row[]>> {
  if (collection.schema_version !== '2') throw new Error(`Expected collection schema 2, got ${collection.schema_version}`);
  const rows = new Map<number, Map<SourceId, Row[]>>();
  for (const site of collection.sites) {
    const { lat, lng } = site.location;
    if (!(site.source in SITE_SOURCES) || !isLaunch(site) || !Number.isFinite(lat) || !Number.isFinite(lng)
      || Math.abs(lat) > 85 || Math.abs(lng) > 180 || (coarse(lat) && coarse(lng))) continue;
    // Key by the stored coordinates, so a lookup at them reads this tile.
    const row = { lat: Math.round(lat * SCALE), lon: Math.round(lng * SCALE) }, key = siteTileAt(row.lat / SCALE, row.lon / SCALE);
    const bySource = rows.get(key) ?? new Map<SourceId, Row[]>();
    rows.set(key, bySource);
    const list = bySource.get(site.source as SourceId) ?? [];
    bySource.set(site.source as SourceId, list);
    list.push({ name: tidy(site.name), site, ...row });
  }
  for (const bySource of rows.values()) for (const list of bySource.values()) list.sort(byLon);
  return new Map([...rows].sort((a, b) => a[0] - b[0]));
}

const columns = (list: readonly { name: string; lat: number; lon: number }[]) =>
  ({ name: list.map(row => row.name), lat: delta(list.map(row => row.lat)), lon: delta(list.map(row => row.lon)) });
/** `values` as an optional column: absent when every row is `empty`. */
const optional = <T>(values: T[], empty: T) => values.some(value => value !== empty) ? values : undefined;

const BEARINGS: Readonly<Record<string, number>> = Object.fromEntries(
  ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'].map((name, i) => [name, i * 22.5]));
const WORDS: Readonly<Record<string, string>> = { NORTH: 'N', EAST: 'E', SOUTH: 'S', WEST: 'W' };
/** Where launches write O for east (Ost, Oost, öst); in French, Spanish, Portuguese and Italian it is west. */
const O_EAST = new Set(['DE', 'AT', 'NL', 'LI', 'DK', 'NO', 'SE']);
const O_WEST = new Set(['FR', 'BE', 'ES', 'PT', 'IT', 'MC', 'AD', 'CH', 'MX', 'GT', 'HN', 'SV', 'NI', 'CR', 'PA', 'CU', 'DO', 'CO', 'VE', 'EC', 'PE', 'BO', 'CL', 'AR', 'UY', 'PY', 'BR']);
const DUTCH_OR_GERMAN = new Set(['West Flanders', 'East Flanders', 'Antwerp', 'Limburg', 'Flemish Brabant', 'Bozen']);
const FRENCH_OR_ITALIAN_CH = new Set(['Genève', 'Vaud', 'Neuchâtel', 'Jura', 'Fribourg', 'Valais', 'Ticino']);

/** What a written O means in `region`: E, W, or undefined where the language is unknown. */
export function oDirection(region: Region | null): 'E' | 'W' | undefined {
  const [name = '', country = ''] = region ?? [];
  if (O_EAST.has(country) || DUTCH_OR_GERMAN.has(name) || (country === 'CH' && !FRENCH_OR_ITALIAN_CH.has(name))) return 'E';
  return O_WEST.has(country) ? 'W' : undefined;
}

/** A written direction as a bearing: a compass point (O read as `o`), a word, or degrees; NaN otherwise. */
function bearing(text: string, o: 'E' | 'W' | undefined): number {
  const word = text.trim().toUpperCase(), name = WORDS[word] ?? (o ? word.replace(/O/g, o) : word);
  if (name in BEARINGS) return BEARINGS[name]!;
  return /^\d{1,3}$/.test(word) && Number(word) <= 360 ? Number(word) % 360 : NaN;
}
/** Sectors (bit i from N clockwise) holding a bearing; one on a boundary between two takes both. */
function sectorsAt(degrees: number): number {
  const at = degrees / 45, low = Math.floor(at);
  return Math.abs(at - low - 0.5) < 1e-9 ? 1 << low % 8 | 1 << (low + 1) % 8 : 1 << Math.round(at) % 8;
}
/** Sectors on the arc from `from` to `to`, both included. */
function arcSectors(from: number, to: number): number {
  let mask = sectorsAt(to);
  const arc = ((to - from + 360) % 360) || 360;
  for (let d = 0; d < arc; d += 22.5) mask |= sectorsAt((from + d) % 360);
  return mask;
}
/**
 * Sectors a free-text wind direction names: lists split by `;`, `,`, `/`, `.` or spaces of compass points, words or degrees,
 * `*` for all, and ranges `A-B` or `A–B` (or chains `A-B-C`); `N/A` names none. Degree ranges run clockwise; compass ranges take the shorter way,
 * since writers put either end first. A text that also writes W reads O as east, one that writes E reads it as west,
 * and otherwise O means `o`; parts that stay unreadable are skipped.
 */
export function writtenSectors(text: string | null | undefined, o?: 'E' | 'W'): number {
  const clean = (text ?? '').replace(/\bN\/A\b/gi, '').replace(/°/g, '').replace(/\b(NORTH|SOUTH)[-\s]?(EAST|WEST)\b/gi, (_, a: string, b: string) => a[0]! + b[0]!)
    .replace(/\s*[-\u2010-\u2015]\s*/g, '-');
  const points = clean.toUpperCase().split(/[^A-Z]+/).map(word => WORDS[word] ?? word).filter(word => word in BEARINGS);
  const meaning = points.some(word => word.includes('W')) ? 'E' : points.some(word => word.includes('E')) ? 'W' : o;
  let mask = 0;
  for (const part of clean.split(/[;,/\s]+|\.(?!\d)/).filter(Boolean)) {
    if (part === '*') return 255;
    const ends = part.split('-'), at = ends.map(item => bearing(item, meaning));
    if (at.some(Number.isNaN)) continue;
    const degrees = ends.every(item => /^\s*\d/.test(item));
    mask |= sectorsAt(at[0]!);
    for (let i = 1; i < at.length; i++) {
      const [from, to] = [at[i - 1]!, at[i]!], clockwise = (to - from + 360) % 360, circle = degrees && Number(ends[i - 1]) !== Number(ends[i]);
      if (clockwise || circle) mask |= degrees || clockwise <= 180 ? arcSectors(from, to) : arcSectors(to, from);
    }
  }
  return mask;
}

/** Terrain under a launch at its stored coordinates, or undefined. */
export type TerrainFinder = (lat: number, lon: number) => LaunchTerrain | undefined;
const noTerrain: TerrainFinder = () => undefined;

function closedLaunch(name: string | null | undefined, tags: SourceSite['tags']): boolean {
  if (closedSiteName(name)) return true;
  if (!tags) return false;
  if ([tags.access, tags.status, tags.disused, tags.abandoned].some(value => value != null && typeof value !== 'string')) return true;
  if (tags.access === 'no' || tags.status === 'inactive' || tags.disused === 'yes' || tags.abandoned === 'yes') return true;
  return Object.entries(tags).some(([key, value]) =>
    /^(?:disused|abandoned):(?:free_flying(?::site)?|sport|leisure)$/.test(key) && value != null && value !== '' && value !== 'no');
}

const DENIED_TAG_VALUES = new Set(['no', 'false', '0', 'prohibited']);

function disciplineExcludedLaunch(name: string | null | undefined, tags: SourceSite['tags']): boolean {
  if (paraglidingExcludedName(name)) return true;
  if (!tags) return false;
  let paraglidingYes = false;
  let sportTokens: string[] | null = null;
  for (const [rawKey, rawValue] of Object.entries(tags)) {
    const key = rawKey.trim().toLowerCase();
    if (rawValue == null || (key !== 'sport' && !/^(?:(?:free_flying|sport):)?paragliding(?::takeoff)?$/.test(key))) continue;
    if (typeof rawValue !== 'string') return true;
    const value = rawValue.trim().toLowerCase();
    if (!value) continue;
    if (key !== 'sport') {
      if (DENIED_TAG_VALUES.has(value)) return true;
      if (value === 'yes') paraglidingYes = true;
    } else {
      sportTokens = value.split(';').map(token => token.trim()).filter(Boolean);
    }
  }
  return !paraglidingYes && Boolean(sportTokens?.includes('hang_gliding'))
    && !sportTokens?.includes('paragliding') && !sportTokens?.includes('free_flying');
}

const shutLaunch = ({ name, tags }: Partial<Pick<SourceSite, 'name' | 'tags'>>): boolean => closedLaunch(name, tags) || disciplineExcludedLaunch(name, tags);

/**
 * A launch's wind directions as two bits per sector, and whether they are the terrain's estimate. The source's table
 * counts first, else its written directions and OpenStreetMap orientation tags, else the sectors the launch's slope faces. Every sector
 * beside a good one counts as at least possible, except when the source table already names at least one possible sector
 * (so a sector explicitly left unsuitable beside a good one stays excluded).
 */
export function launchWind(site: Partial<Pick<SourceSite, 'name' | 'wind' | 'tags'>>, terrain: LaunchTerrain | undefined, o?: 'E' | 'W'): { code: number; estimated: boolean } {
  if (shutLaunch(site)) return { code: 0, estimated: false };
  const { wind, tags } = site, level = (i: number) => wind?.[COMPASS[i]!] === 'good' ? 2 : wind?.[COMPASS[i]!] === 'possible' ? 1 : 0;
  const written = [wind?.direction_ideal, wind?.direction, tagText(tags?.['free_flying:site_orientation']), tagText(tags?.['free_flying:orientation'])]
    .reduce((mask, text) => mask | writtenSectors(text, o), 0);
  const table = COMPASS.map((_, i) => level(i));
  let levels: number[] = table.some(Boolean) ? table : COMPASS.map((_, i) => written >> i & 1 ? 2 : 0), estimated = false;
  if (!levels.some(Boolean) && terrain?.wind) { levels = COMPASS.map((_, i) => terrain.wind >> (2 * i) & 3); estimated = true; }
  const raw = levels.reduce<number>((mask, value, i) => mask | value << (2 * i), 0);
  const code = table.includes(1) ? raw : widenSectors(raw);
  return { code, estimated: estimated && code !== 0 };
}

/** A ParaglidingEarth launch's site number, or 0. */
function sourceRef(site: SourceSite): number {
  return site.source === 'paraglidingearth' && /^\d+$/.test(site.source_id) ? Number(site.source_id) : 0;
}

/** Each tile's launches, a section per source, with wind directions and source ids. */
export function siteTiles(collection: Collection, terrainAt: TerrainFinder = noTerrain, regionOf: RegionFinder = () => null): Map<number, SiteTile> {
  const tiles = new Map<number, SiteTile>();
  for (const [key, bySource] of launchRows(collection)) {
    const tile: SiteTile = {};
    for (const source of Object.keys(SITE_SOURCES) as SourceId[]) {
      const list = bySource.get(source);
      if (!list) continue;
      const grounds = list.map(row => terrainAt(row.lat / SCALE, row.lon / SCALE));
      const winds = list.map((row, i) => launchWind(row.site, grounds[i], oDirection(regionOf(row.lat / SCALE, row.lon / SCALE))));
      const wind = optional(winds.map(({ code }) => code), 0), est = optional(winds.map(({ estimated }) => estimated ? 1 : 0), 0);
      const ref = optional(list.map(row => sourceRef(row.site)), 0), alt = optional(list.map((row, i) => altitude(row.site, grounds[i])), 0);
      const shut = list.flatMap((row, i) => shutLaunch(row.site) ? [i] : []);
      tile[SITE_SOURCES[source]] = { ...columns(list), ...(wind ? { wind } : {}), ...(est ? { est } : {}), ...(ref ? { ref } : {}), ...(alt ? { alt } : {}), shut };
    }
    tiles.set(key, tile);
  }
  return tiles;
}

/**
 * Launch altitudes a source has wrong where the terrain cannot tell, by `source:source_id`: the wrong height `from` and the
 * launch's `to`, used while the source still says `from`. The pin (so its estimated wind sectors and forecast point) stays.
 */
const ALTITUDE_CORRECTIONS: Readonly<Record<string, { from: number; to: number }>> = {
  // Mt Si, WA: the pin is ~300 m down the south-west face at 926 m; the launch is at the top of the trail, 3,900 ft.
  'paraglidingearth:14099': { from: 916, to: 1189 }
};
/**
 * A source height this far under the ground at the pin is a landing's, or the pin is on the ground above the launch:
 * the ground errs high, showing less lift above launch. Not for flat tow and paramotor fields, whose pins drift uphill.
 */
const BELOW_GROUND_M = 100;
const FLAT_FIELD = /\b(?:PPG|PHG|ULM|paramotor|powered|winch|tow|towing|winde|schlepp|treuil|airfield|airstrip|airport|\w*flystripe)\b/i;

/**
 * Altitude to 10 m: a correction, else the source's, else the terrain's; 0 for none. The terrain's replaces a source
 * placeholder (0, -1, -32768, heights above any launch) or a height more than `BELOW_GROUND_M` under the ground at the
 * pin. A US ParaglidingEarth height that is the ground's in feet, within 30 m or 10 %, is read as feet. A height above the
 * ground stays: a pin dropped in the valley or at the landing is the likelier slip.
 */
function altitude(site: SourceSite, terrain: LaunchTerrain | undefined): number {
  const valid = (metres: number | null | undefined): metres is number => Number.isFinite(metres) && metres! >= -430 && metres! <= 6500 && metres !== 0 && metres !== -1;
  const ground = valid(terrain?.altitudeM) ? terrain.altitudeM : undefined, ele = site.tags?.ele;
  const typed = site.location.altitude_m ?? (typeof ele === 'number' || typeof ele === 'string' ? Number(ele) : undefined);
  const correction = ALTITUDE_CORRECTIONS[`${site.source}:${site.source_id}`];
  if (correction && correction.from === typed) return Math.round(correction.to / 10) * 10;
  let source = valid(typed) ? typed : undefined;
  if (source !== undefined && ground !== undefined) {
    if (site.source === 'paraglidingearth' && site.country_code === 'US' && source > ground + BELOW_GROUND_M
      && Math.abs(source * FOOT_M - ground) <= Math.max(30, ground * 0.1)) source *= FOOT_M;
    else if (source < ground - BELOW_GROUND_M && site.kind !== 'towing' && !FLAT_FIELD.test(site.name ?? '')) source = undefined;
  }
  const metres = source ?? ground;
  return metres === undefined ? 0 : Math.round(metres / 10) * 10;
}

/** The search index: every named launch with its region, altitude and English name, plus the towns in `places` within `nearKm` of a launch. */
export function siteIndex(collection: Collection, regionOf: RegionFinder, places: readonly { name: string; lat: number; lon: number }[], nearKm = 40, terrainAt: TerrainFinder = noTerrain): SiteIndex {
  const rows = [...launchRows(collection).values()], regions: Region[] = [], regionRows = new Map<Region, number>();
  const index: SiteIndex = { regions, places: { name: [], lat: [], lon: [] } };
  const regionRow = (row: { lat: number; lon: number }) => {
    const region = regionOf(row.lat / SCALE, row.lon / SCALE);
    if (!region) return -1;
    if (!regionRows.has(region)) { regionRows.set(region, regions.length); regions.push(region); }
    return regionRows.get(region)!;
  };
  const launches: Row[] = [];
  for (const source of Object.keys(SITE_SOURCES) as SourceId[]) {
    const list = rows.flatMap(bySource => bySource.get(source) ?? []).filter(row => row.name).sort(byLon);
    if (!list.length) continue;
    launches.push(...list);
    const rg = list.map(regionRow);
    const en = optional(list.map(row => { const english = tidy(row.site.tags?.['name:en']); return english === row.name ? '' : english; }), '');
    index[SITE_SOURCES[source]] = { ...columns(list), rg, alt: list.map(row => altitude(row.site, terrainAt(row.lat / SCALE, row.lon / SCALE))), ...(en ? { en } : {}) };
  }
  // Towns on a 1° grid of the launches: near enough is a launch in the town's cell or a neighbour, within `nearKm`.
  const cells = new Map<string, Row[]>();
  for (const row of launches) { const cell = `${Math.floor(row.lat / SCALE)},${Math.floor(row.lon / SCALE)}`; cells.set(cell, [...cells.get(cell) ?? [], row]); }
  const near = (place: { lat: number; lon: number }) => [-1, 0, 1].some(dy => [-1, 0, 1].some(dx =>
    cells.get(`${Math.floor(place.lat) + dy},${Math.floor(place.lon) + dx}`)?.some(row =>
      Math.hypot(row.lat / SCALE - place.lat, (row.lon / SCALE - place.lon) * Math.cos(place.lat * Math.PI / 180)) * 111.2 <= nearKm)));
  const towns = places.filter(near).map(place => ({ name: tidy(place.name), lat: Math.round(place.lat * SCALE), lon: Math.round(place.lon * SCALE) })).sort(byLon);
  index.places = { ...columns(towns), rg: towns.map(regionRow) };
  return index;
}

type Ring = readonly (readonly [number, number])[];
interface Admin1 { properties: Record<string, string | null>; geometry: { type: string; coordinates: unknown } | null }

function inRing(x: number, y: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!, [xj, yj] = ring[j]!;
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Finds the Natural Earth admin-1 division holding a point, or the one with the nearest boundary vertex within
 * `nearDeg` for points the 1:10m coastline leaves at sea. The United Kingdom's divisions are districts, so its
 * countries (England, Scotland, Wales, Northern Ireland) stand in for them.
 */
export function regionFinder(features: readonly Admin1[], nearDeg = 0.5): RegionFinder {
  const named = new Map<string, Region>(), cells = new Map<string, { polygon: Ring[]; region: Region }[]>();
  for (const { properties: p, geometry } of features) {
    const country = /^[A-Z]{2}$/.test(p.iso_a2 ?? '') ? p.iso_a2! : (p.iso_3166_2 ?? '').slice(0, 2);
    const name = tidy(country === 'GB' ? p.geonunit ?? p.name : p.name), english = tidy(country === 'GB' ? '' : p.name_en);
    if (!geometry || !name || !/^[A-Z]{2}$/.test(country)) continue;
    const id = `${country}|${name}`, region = named.get(id) ?? (english && english !== name ? [name, country, english] as const : [name, country] as const);
    named.set(id, region);
    for (const polygon of (geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates]) as Ring[][]) {
      let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
      for (const [x, y] of polygon[0]!) { west = Math.min(west, x); east = Math.max(east, x); south = Math.min(south, y); north = Math.max(north, y); }
      for (let x = Math.floor(west - nearDeg); x <= Math.floor(east + nearDeg); x++) {
        for (let y = Math.floor(south - nearDeg); y <= Math.floor(north + nearDeg); y++) {
          const cell = `${x},${y}`;
          cells.set(cell, [...cells.get(cell) ?? [], { polygon, region }]);
        }
      }
    }
  }
  return (lat, lon) => {
    const candidates = cells.get(`${Math.floor(lon)},${Math.floor(lat)}`) ?? [];
    for (const { polygon, region } of candidates) {
      if (inRing(lon, lat, polygon[0]!) && !polygon.slice(1).some(hole => inRing(lon, lat, hole))) return region;
    }
    let best: Region | null = null, bestD2 = nearDeg ** 2;
    const cos = Math.cos(lat * Math.PI / 180);
    for (const { polygon, region } of candidates) {
      for (const [x, y] of polygon[0]!) {
        const d2 = ((x - lon) * cos) ** 2 + (y - lat) ** 2;
        if (d2 < bestD2) { bestD2 = d2; best = region; }
      }
    }
    return best;
  };
}

/** Records the version being replaced in the prior compatible list, without duplicates or `next`. */
export function nextPriorSiteVersions(prior: readonly string[], previous: string | undefined, next: string): string[] {
  const list = [...new Set(prior.filter(version => version !== next))];
  if (previous && previous !== next && !list.includes(previous)) list.push(previous);
  return list;
}

/** Formats `packages/client/src/site-version.ts` with the current version, index digest, and prior compatible versions. */
export function formatSiteVersionModule(version: string, indexSha256: string, priorVersions: readonly string[]): string {
  const prior = priorVersions.map(id => `'${id}'`).join(', ');
  return `// Generated by \`pnpm sites:build\`.\n`
    + `export const SITE_TILES = { version: '${version}' } as const;\n`
    + `export const SITE_INDEX_SHA256 = '${indexSha256}';\n`
    + `/** Earlier catalogue versions with the same tile and index format; clear on a format break. */\n`
    + `export const SITE_PRIOR_VERSIONS: readonly string[] = [${prior}];\n`;
}

export interface SiteZoneOverride {
  readonly lat: number;
  readonly lon: number;
  readonly timeZone: string;
}

const OFFSET_SAMPLE_MS = Array.from({ length: 52 }, (_, week) => Date.UTC(2027, 0, 1 + week * 7, 12));
const ZONE_OVERRIDE_RADIUS_M = 1_000;
const ZONE_OVERRIDE_CLUSTER_M = 1_600;
const ZONE_OVERRIDE_COVER_M = 950;
const ZONE_OVERRIDE_LAT_DEG = ZONE_OVERRIDE_RADIUS_M / METRES_PER_DEGREE;

/** True when `a` and `b` share the same UTC offset across every week of the year. */
export function sameYearOffsets(a: string, b: string): boolean {
  return a === b || OFFSET_SAMPLE_MS.every(ms => timeZoneOffsetMinutesAt(ms, a) === timeZoneOffsetMinutesAt(ms, b));
}

/** Launches where `baseAt` gives a different UTC offset than `exactAt` (`geo-tz/all`). */
export function siteZoneOverrides(
  sites: readonly { readonly lat: number; readonly lon: number }[],
  exactAt: (lat: number, lon: number) => readonly string[] = exactZonesAt,
  baseAt: (lat: number, lon: number) => string | null = baseCivilZone
): SiteZoneOverride[] {
  const raw: SiteZoneOverride[] = [];
  for (const { lat, lon } of sites) {
    const exact = exactAt(lat, lon);
    if (!exact.length) continue;
    const base = baseAt(lat, lon);
    if (base && !base.startsWith('Etc/') && exact.some(zone => sameYearOffsets(base, zone))) continue;
    raw.push({ lat, lon, timeZone: exact[0]! });
  }
  raw.sort((a, b) => a.timeZone.localeCompare(b.timeZone) || a.lat - b.lat || a.lon - b.lon);
  const overrides: SiteZoneOverride[] = [];
  const used = new Set<number>();
  for (let i = 0; i < raw.length; i++) {
    if (used.has(i)) continue;
    const group = [raw[i]!];
    used.add(i);
    for (let j = i + 1; j < raw.length; j++) {
      if (used.has(j) || raw[j]!.timeZone !== raw[i]!.timeZone) continue;
      if (distanceM(raw[i]!, raw[j]!) > ZONE_OVERRIDE_CLUSTER_M) continue;
      const cand = [...group, raw[j]!];
      const lat = Math.round(cand.reduce((a, b) => a + b.lat, 0) / cand.length * 100) / 100;
      const lon = Math.round(cand.reduce((a, b) => a + b.lon, 0) / cand.length * 100) / 100;
      if (cand.every(p => distanceM({ lat, lon }, p) <= ZONE_OVERRIDE_COVER_M)) {
        group.push(raw[j]!);
        used.add(j);
      }
    }
    const lat = Math.round(group.reduce((a, b) => a + b.lat, 0) / group.length * 100) / 100;
    const lon = Math.round(group.reduce((a, b) => a + b.lon, 0) / group.length * 100) / 100;
    overrides.push({ lat, lon, timeZone: raw[i]!.timeZone });
  }
  return overrides;
}

/** Verifies that every listed launch resolves with `overrides` + `baseAt` to the UTC offset of `exactAt`. */
export function verifySiteZoneOverrides(
  sites: readonly { readonly name?: string; readonly lat: number; readonly lon: number }[],
  overrides: readonly SiteZoneOverride[],
  exactAt: (lat: number, lon: number) => readonly string[] = exactZonesAt,
  baseAt: (lat: number, lon: number) => string | null = baseCivilZone
): void {
  const resolveWith = (lat: number, lon: number): string | null => {
    const wrappedLon = normalizeLon(lon);
    let best = ZONE_OVERRIDE_RADIUS_M;
    let zone: string | null = null;
    for (const item of overrides) {
      if (Math.abs(lat - item.lat) > ZONE_OVERRIDE_LAT_DEG) continue;
      const d = distanceM({ lat, lon: wrappedLon }, item);
      if (d <= best) { best = d; zone = item.timeZone; }
    }
    return zone ?? baseAt(lat, wrappedLon);
  };
  for (const site of sites) {
    const exact = exactAt(site.lat, site.lon);
    if (!exact.length) continue;
    const resolved = resolveWith(site.lat, site.lon);
    if (!resolved || resolved.startsWith('Etc/') || !exact.some(zone => sameYearOffsets(resolved, zone))) {
      throw new Error(`Launch ${site.name ?? `${site.lat},${site.lon}`} resolved to ${resolved ?? 'null'}, expected one of ${exact.join(', ')}`);
    }
  }
}

function encodeVlq5(value: number): string {
  let u = value < 0 ? (-value << 1) - 1 : value << 1;
  let out = '';
  while (u >= 32) { out += String.fromCharCode(48 + (u & 31) + 32); u >>>= 5; }
  return out + String.fromCharCode(48 + u);
}

/** Formats `packages/client/src/site-zones.ts` with OpenStreetMap (ODbL) boundary attribution. */
export function formatSiteZonesModule(overrides: readonly SiteZoneOverride[]): string {
  const byZone = new Map<string, number[]>();
  for (const { lat, lon, timeZone } of overrides) {
    const coords = byZone.get(timeZone) ?? [];
    coords.push(Math.round(lat * 100), Math.round(lon * 100));
    byZone.set(timeZone, coords);
  }
  const entries = [...byZone.entries()].sort(([, a], [, b]) => a[0]! - b[0]! || a[1]! - b[1]!);
  // Nearest-neighbor zone ordering keeps both lat and lon deltas small across adjacent border zones.
  const ordered: (readonly [string, number[]])[] = [];
  const remaining = [...entries];
  let y = 0;
  let x = 0;
  while (remaining.length) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const coords = remaining[i]![1];
      const d = Math.hypot(coords[0]! - y, coords[1]! - x);
      if (d < bestDist) { bestDist = d; bestIdx = i; }
    }
    const next = remaining.splice(bestIdx, 1)[0]!;
    ordered.push(next);
    y = next[1][next[1].length - 2]!;
    x = next[1][next[1].length - 1]!;
  }
  y = 0;
  x = 0;
  let bits = '';
  for (const [, coords] of ordered) {
    bits += encodeVlq5(coords.length / 2);
    for (let i = 0; i < coords.length; i += 2) {
      bits += encodeVlq5(coords[i]! - y) + encodeVlq5(coords[i + 1]! - x);
      y = coords[i]!;
      x = coords[i + 1]!;
    }
  }
  const encoded = ordered.length ? `${ordered.map(([zone]) => zone).join(',')}|${bits}` : '';
  return `// Generated by \`pnpm sites:zones\` (and \`pnpm sites:build\`).\n`
    + `// Boundary data: timezone-boundary-builder via geo-tz (© OpenStreetMap contributors, ODbL 1.0, https://opendatacommons.org/licenses/odbl/1-0/).\n`
    + `/** Launches where \`@photostructure/tz-lookup\` gives another UTC offset: \`zones|vlq5\` delta-coded centidegrees. */\n`
    + `export const SITE_ZONE_OVERRIDES = ${JSON.stringify(encoded)};\n`;
}

async function writeSiteZones(sites: readonly { readonly name?: string; readonly lat: number; readonly lon: number }[]): Promise<SiteZoneOverride[]> {
  const overrides = siteZoneOverrides(sites);
  verifySiteZoneOverrides(sites, overrides);
  const body = formatSiteZonesModule(overrides);
  await writeFile(new URL('../packages/client/src/site-zones.ts', import.meta.url), body);
  return overrides;
}

async function main(args: readonly string[]): Promise<void> {
  if (args[0] === '--zones') {
    const indexPath = new URL(`../apps/preview/public/sites/${SITE_TILES.version}/index.json`, import.meta.url);
    const { sites } = decodeIndex(JSON.parse(await readFile(indexPath, 'utf8')) as ClientSiteIndex);
    const overrides = await writeSiteZones(sites);
    const bytes = Buffer.byteLength(formatSiteZonesModule(overrides));
    console.log(`${overrides.length} border-launch zone overrides for ${sites.length} launches (${bytes} B)`);
    return;
  }
  const [collectionPath, regionsPath, placesPath, terrainPath = 'output/site-terrain.json'] = args;
  if (!collectionPath || !regionsPath || !placesPath) throw new Error('Usage: pnpm sites:build <collection.json> <admin-1.geojson> <populated-places.geojson> [terrain-cache.json]');
  const read = async (path: string) => JSON.parse(await readFile(path, 'utf8')) as unknown;
  const collection = await read(collectionPath) as Collection;
  const regionOf = regionFinder((await read(regionsPath) as { features: Admin1[] }).features);
  const places = (await read(placesPath) as { features: { properties: { name: string; latitude: number; longitude: number } }[] }).features
    .map(({ properties }) => ({ name: properties.name, lat: properties.latitude, lon: properties.longitude }));
  const launches = [...launchRows(collection).values()].flatMap(bySource => [...bySource.values()].flat()).map(row => ({ lat: row.lat / SCALE, lon: row.lon / SCALE }));
  await mkdir(new URL('.', pathToFileURL(terrainPath)), { recursive: true });
  const terrainAt = await launchTerrain(launches, terrainPath);
  const tiles = siteTiles(collection, terrainAt, regionOf), searchIndex = siteIndex(collection, regionOf, places, 40, terrainAt), index = `${JSON.stringify(searchIndex)}\n`;
  const bodies = [...tiles].map(([key, tile]) => [key, `${JSON.stringify(tile)}\n`] as const);
  const hash = createHash('sha256');
  for (const [key, body] of [...bodies, ['index', index] as const]) hash.update(`${key}\n${body}`);
  const version = hash.digest('hex').slice(0, 12);
  const root = new URL('../apps/preview/public/sites/', import.meta.url), dir = new URL(`${version}/`, root);
  const priorDir = fileURLToPath(new URL(`${SITE_TILES.version}/`, root)), priorAliases = readSlugAliases();
  const before = existsSync(priorDir) ? readSlugIndex(priorDir, priorAliases) : null;
  await rm(root, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  for (const [key, body] of bodies) await writeFile(new URL(`${key}.json`, dir), body);
  await writeFile(new URL('index.json', dir), index);
  const decodedSites = decodeIndex(searchIndex).sites;
  const sites = enrichSitesFromTiles(decodedSites, key => tiles.get(key));
  const aliases = before ? nextSlugAliases(priorAliases, before, createSiteSlugIndex(sites)) : priorAliases;
  await writeFile(SLUG_ALIASES, formatSlugAliases(aliases));
  for (const [file, body] of slugShards(createSiteSlugIndex(sites, aliases))) await writeFile(new URL(file, dir), body);
  const mask = new Int32Array(4 ** SITE_ZOOM / 32);
  for (const key of tiles.keys()) mask[key >> 5]! |= 1 << (key & 31);
  const prior = nextPriorSiteVersions(SITE_PRIOR_VERSIONS, SITE_TILES.version, version);
  await writeFile(new URL('../packages/client/src/site-version.ts', import.meta.url),
    formatSiteVersionModule(version, createHash('sha256').update(index).digest('hex'), prior));
  await writeFile(new URL('../packages/client/src/site-squares.ts', import.meta.url),
    `// Generated by \`pnpm sites:build\`. Bit x * ${2 ** SITE_ZOOM} + y marks a z${SITE_ZOOM} tile that has launches.\n`
    + `export const SITE_SQUARES: readonly number[] = [${mask.join(',')}];\n`);
  await writeSiteZones(decodedSites);
  const sizes = bodies.map(([, body]) => gzipSync(body).byteLength).sort((a, b) => a - b);
  const located = [searchIndex.pge, searchIndex.osm].flatMap(section => section?.rg ?? []);
  console.log(`${tiles.size} tiles, ${sizes.reduce((a, b) => a + b, 0)} B gzip, median ${sizes[sizes.length >> 1]} B, max ${sizes.at(-1)} B; `
    + `index ${gzipSync(index).byteLength} B gzip, ${searchIndex.regions.length} regions for ${located.filter(row => row >= 0).length} of ${located.length} launches, ${searchIndex.places.name.length} towns`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv.slice(2));
