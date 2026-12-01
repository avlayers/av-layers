// Builds the preview's flying-site tiles from a `flying-site-collection` (schema v2) export.
// Usage: pnpm sites:build <collection.json>
// Writes apps/preview/public/sites/<content hash>/<x * 64 + y>.json per non-empty z6 Web Mercator tile, the named
// launches of every tile as index.json beside them, and the tile index apps/preview/src/features/sites/site-tiles.ts
// (format: site-catalog.ts).
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { TILE_ZOOM, tileKey } from '../apps/preview/src/features/sites/site-catalog';

interface SourceSite {
  source: string;
  kind: string;
  roles: readonly string[];
  name: string | null;
  country_code: string | null;
  location: { lat: number; lng: number };
}

interface Collection { schema_version: string; generated_utc: string; sites: readonly SourceSite[] }

/** Each tile keeps one section per upstream source (`pge`, `osm`), under that source's licence (see the sites README). */
const SITE_SOURCES = { paraglidingearth: 'pge', openstreetmap: 'osm' } as const;
type SourceId = keyof typeof SITE_SOURCES;

export interface SiteSection {
  name: string[];
  /** 1e-5° integers, each the difference from the previous row. */
  lat: number[];
  lon: number[];
  /** ISO 3166-1 alpha-2 codes, or '' where the source gives none; only in the search index. */
  cc?: string[];
}

export type SiteTile = Partial<Record<'pge' | 'osm', SiteSection>>;

const SCALE = 1e5;
const isLaunch = (site: SourceSite) => ['takeoff', 'towing', 'training'].includes(site.kind)
  || (site.kind === 'toplanding' && site.roles.includes('takeoff'));
// Two decimals or fewer on both axes is about a kilometre of doubt: too coarse to snap a forecast to.
const coarse = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;

interface Row { name: string; lat: number; lon: number; cc: string }
const delta = (values: number[]) => values.map((value, i) => value - (i ? values[i - 1]! : 0));
const byLon = (a: Row, b: Row) => a.lon - b.lon || a.lat - b.lat || a.name.localeCompare(b.name);

/** Launches grouped by tile key (rows sorted by longitude), then one section per source. */
function launchRows(collection: Collection): Map<number, Map<SourceId, Row[]>> {
  if (collection.schema_version !== '2') throw new Error(`Expected collection schema 2, got ${collection.schema_version}`);
  const rows = new Map<number, Map<SourceId, Row[]>>();
  for (const site of collection.sites) {
    const { lat, lng } = site.location;
    if (!(site.source in SITE_SOURCES) || !isLaunch(site) || !Number.isFinite(lat) || !Number.isFinite(lng)
      || Math.abs(lat) > 85 || Math.abs(lng) > 180 || (coarse(lat) && coarse(lng))) continue;
    // Key by the stored coordinates, so a lookup at them reads this tile.
    const row = { lat: Math.round(lat * SCALE), lon: Math.round(lng * SCALE) }, key = tileKey(row.lat / SCALE, row.lon / SCALE);
    const bySource = rows.get(key) ?? new Map();
    rows.set(key, bySource);
    const list = bySource.get(site.source as SourceId) ?? [];
    bySource.set(site.source as SourceId, list);
    list.push({ name: (site.name ?? '').replace(/\s+/g, ' ').trim(), cc: /^[A-Za-z]{2}$/.test(site.country_code ?? '') ? site.country_code!.toUpperCase() : '', ...row });
  }
  for (const bySource of rows.values()) for (const list of bySource.values()) list.sort(byLon);
  return new Map([...rows].sort((a, b) => a[0] - b[0]));
}

const section = (list: Row[]): SiteSection => ({ name: list.map(row => row.name), lat: delta(list.map(row => row.lat)), lon: delta(list.map(row => row.lon)) });

/** Each tile's launches, a section per source. */
export function siteTiles(collection: Collection): Map<number, SiteTile> {
  const tiles = new Map<number, SiteTile>();
  for (const [key, bySource] of launchRows(collection)) {
    const tile: SiteTile = {};
    for (const source of Object.keys(SITE_SOURCES) as SourceId[]) {
      const list = bySource.get(source);
      if (list) tile[SITE_SOURCES[source]] = section(list);
    }
    tiles.set(key, tile);
  }
  return tiles;
}

/** The search index: every named launch with its country code, a section per source. */
export function siteIndex(collection: Collection): SiteTile {
  const index: SiteTile = {}, rows = [...launchRows(collection).values()];
  for (const source of Object.keys(SITE_SOURCES) as SourceId[]) {
    const list = rows.flatMap(bySource => bySource.get(source) ?? []).filter(row => row.name).sort(byLon);
    if (list.length) index[SITE_SOURCES[source]] = { ...section(list), cc: list.map(row => row.cc) };
  }
  return index;
}

async function main(path: string | undefined): Promise<void> {
  if (!path) throw new Error('Usage: pnpm sites:build <collection.json>');
  const collection = JSON.parse(await readFile(path, 'utf8')) as Collection;
  const tiles = siteTiles(collection), index = `${JSON.stringify(siteIndex(collection))}\n`;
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
  console.log(`${tiles.size} tiles, ${sizes.reduce((a, b) => a + b, 0)} B gzip, median ${sizes[sizes.length >> 1]} B, max ${sizes.at(-1)} B; index ${gzipSync(index).byteLength} B gzip`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv[2]);
