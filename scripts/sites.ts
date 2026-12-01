// Builds the preview's flying-site tiles and search index.
// Usage: pnpm sites:build <collection.json> <admin-1.geojson> <populated-places.geojson>
//   collection: a `flying-site-collection` (schema v2) export
//   admin-1, populated places: Natural Earth 1:10m `ne_10m_admin_1_states_provinces` and
//   `ne_10m_populated_places_simple` as GeoJSON
// Writes apps/preview/public/sites/<content hash>/<x * 64 + y>.json per non-empty z6 Web Mercator tile, the search
// index index.json beside them, and the tile list apps/preview/src/features/sites/site-tiles.ts
// (formats: site-catalog.ts).
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { TILE_ZOOM, tileKey } from '../apps/preview/src/features/sites/site-catalog';

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

interface SourceSite {
  source: string;
  source_id: string;
  kind: string;
  roles: readonly string[];
  name: string | null;
  location: { lat: number; lng: number; altitude_m?: number | null };
  wind?: Partial<Record<typeof COMPASS[number], string | null>> | null;
  tags?: Record<string, string | undefined> | null;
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
  /** Tiles: two bits per compass sector from N clockwise, 2 good and 1 possible; 0 where the source says nothing. */
  wind?: number[];
  /** Tiles: the source's numeric id of the launch, or 0. */
  ref?: number[];
  /** Index: row of `regions`, or -1. */
  rg?: number[];
  /** Index: metres above sea level to 10 m, or 0 where unknown. */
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
const tidy = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

/** Launches grouped by tile key (rows sorted by longitude), then by source. */
function launchRows(collection: Collection): Map<number, Map<SourceId, Row[]>> {
  if (collection.schema_version !== '2') throw new Error(`Expected collection schema 2, got ${collection.schema_version}`);
  const rows = new Map<number, Map<SourceId, Row[]>>();
  for (const site of collection.sites) {
    const { lat, lng } = site.location;
    if (!(site.source in SITE_SOURCES) || !isLaunch(site) || !Number.isFinite(lat) || !Number.isFinite(lng)
      || Math.abs(lat) > 85 || Math.abs(lng) > 180 || (coarse(lat) && coarse(lng))) continue;
    // Key by the stored coordinates, so a lookup at them reads this tile.
    const row = { lat: Math.round(lat * SCALE), lon: Math.round(lng * SCALE) }, key = tileKey(row.lat / SCALE, row.lon / SCALE);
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

/** A wind table as two bits per sector; a table with no good or possible sector says nothing. */
function windCode(wind: SourceSite['wind']): number {
  return COMPASS.reduce((code, sector, i) => code | (wind?.[sector] === 'good' ? 2 : wind?.[sector] === 'possible' ? 1 : 0) << (2 * i), 0);
}

/** A ParaglidingEarth launch's site number, or 0. */
function sourceRef(site: SourceSite): number {
  return site.source === 'paraglidingearth' && /^\d+$/.test(site.source_id) ? Number(site.source_id) : 0;
}

/** Each tile's launches, a section per source, with wind directions and source ids. */
export function siteTiles(collection: Collection): Map<number, SiteTile> {
  const tiles = new Map<number, SiteTile>();
  for (const [key, bySource] of launchRows(collection)) {
    const tile: SiteTile = {};
    for (const source of Object.keys(SITE_SOURCES) as SourceId[]) {
      const list = bySource.get(source);
      if (!list) continue;
      const wind = optional(list.map(row => windCode(row.site.wind)), 0);
      const ref = optional(list.map(row => sourceRef(row.site)), 0);
      tile[SITE_SOURCES[source]] = { ...columns(list), ...(wind ? { wind } : {}), ...(ref ? { ref } : {}) };
    }
    tiles.set(key, tile);
  }
  return tiles;
}

/** Altitude to 10 m; 0 for none and for the sources' placeholders (0, -32768, heights above any launch). */
function altitude(site: SourceSite): number {
  const metres = site.location.altitude_m ?? Number(site.tags?.ele);
  return Number.isFinite(metres) && metres >= -430 && metres <= 6500 ? Math.round(metres / 10) * 10 : 0;
}

/** The search index: every named launch with its region, altitude and English name, plus the towns in `places` within `nearKm` of a launch. */
export function siteIndex(collection: Collection, regionOf: RegionFinder, places: readonly { name: string; lat: number; lon: number }[], nearKm = 40): SiteIndex {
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
    index[SITE_SOURCES[source]] = { ...columns(list), rg, alt: list.map(row => altitude(row.site)), ...(en ? { en } : {}) };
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

async function main(args: readonly string[]): Promise<void> {
  const [collectionPath, regionsPath, placesPath] = args;
  if (!collectionPath || !regionsPath || !placesPath) throw new Error('Usage: pnpm sites:build <collection.json> <admin-1.geojson> <populated-places.geojson>');
  const read = async (path: string) => JSON.parse(await readFile(path, 'utf8')) as unknown;
  const collection = await read(collectionPath) as Collection;
  const regionOf = regionFinder((await read(regionsPath) as { features: Admin1[] }).features);
  const places = (await read(placesPath) as { features: { properties: { name: string; latitude: number; longitude: number } }[] }).features
    .map(({ properties }) => ({ name: properties.name, lat: properties.latitude, lon: properties.longitude }));
  const tiles = siteTiles(collection), searchIndex = siteIndex(collection, regionOf, places), index = `${JSON.stringify(searchIndex)}\n`;
  const bodies = [...tiles].map(([key, tile]) => [key, `${JSON.stringify(tile)}\n`] as const);
  const hash = createHash('sha256');
  for (const [key, body] of [...bodies, ['index', index] as const]) hash.update(`${key}\n${body}`);
  const version = hash.digest('hex').slice(0, 12);
  const root = new URL('../apps/preview/public/sites/', import.meta.url), dir = new URL(`${version}/`, root);
  await rm(root, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  for (const [key, body] of bodies) await writeFile(new URL(`${key}.json`, dir), body);
  await writeFile(new URL('index.json', dir), index);
  await writeFile(new URL('../apps/preview/src/features/sites/site-tiles.ts', import.meta.url),
    `// Generated by \`pnpm sites:build\`. Non-empty z${TILE_ZOOM} tiles as x * ${2 ** TILE_ZOOM} + y.\n`
    + `export const SITE_TILES = { version: '${version}', keys: [${bodies.map(([key]) => key).join(',')}] } as const;\n`);
  const sizes = bodies.map(([, body]) => gzipSync(body).byteLength).sort((a, b) => a - b);
  const located = [searchIndex.pge, searchIndex.osm].flatMap(section => section?.rg ?? []);
  console.log(`${tiles.size} tiles, ${sizes.reduce((a, b) => a + b, 0)} B gzip, median ${sizes[sizes.length >> 1]} B, max ${sizes.at(-1)} B; `
    + `index ${gzipSync(index).byteLength} B gzip, ${searchIndex.regions.length} regions for ${located.filter(row => row >= 0).length} of ${located.length} launches, ${searchIndex.places.name.length} towns`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv.slice(2));
