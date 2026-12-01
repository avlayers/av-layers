// Builds the preview's flying-site assets from a `flying-site-collection` (schema v2) export.
// Usage: pnpm sites:build <collection.json>
// Writes one launch list per source to apps/preview/src/features/sites/ (format: site-catalog.ts).
import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

interface SourceSite {
  source: string;
  kind: string;
  roles: readonly string[];
  name: string | null;
  location: { lat: number; lng: number };
}

interface Collection { schema_version: string; generated_utc: string; sites: readonly SourceSite[] }

/** One committed asset per upstream source; their licences differ, so rows never merge across them. */
export const SITE_SOURCES = {
  paraglidingearth: { name: 'ParaglidingEarth', url: 'https://www.paragliding.earth/', license: 'CC BY-SA 3.0' },
  openstreetmap: { name: 'OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright', license: 'ODbL 1.0' }
} as const;
type SourceId = keyof typeof SITE_SOURCES;

export interface SiteAsset {
  v: 1;
  source: string;
  url: string;
  license: string;
  generated: string;
  name: string[];
  /** 1e-5° integers, each the difference from the previous row. */
  lat: number[];
  lon: number[];
}

const SCALE = 1e5;
const isLaunch = (site: SourceSite) => ['takeoff', 'towing', 'training'].includes(site.kind)
  || (site.kind === 'toplanding' && site.roles.includes('takeoff'));
// Two decimals or fewer on both axes is about a kilometre of doubt: too coarse to snap a forecast to.
const coarse = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;

/** Launches from `source`, sorted by 1° latitude band then longitude so the deltas stay small. */
export function siteAsset(collection: Collection, source: SourceId): SiteAsset {
  if (collection.schema_version !== '2') throw new Error(`Expected collection schema 2, got ${collection.schema_version}`);
  const rows = collection.sites.flatMap(site => {
    const { lat, lng } = site.location;
    if (site.source !== source || !isLaunch(site) || !Number.isFinite(lat) || !Number.isFinite(lng)
      || Math.abs(lat) > 85 || Math.abs(lng) > 180 || (coarse(lat) && coarse(lng))) return [];
    return [{ name: (site.name ?? '').replace(/\s+/g, ' ').trim(), lat: Math.round(lat * SCALE), lon: Math.round(lng * SCALE) }];
  }).sort((a, b) => Math.floor(a.lat / SCALE) - Math.floor(b.lat / SCALE) || a.lon - b.lon || a.lat - b.lat || a.name.localeCompare(b.name));
  const delta = (values: number[]) => values.map((value, i) => value - (i ? values[i - 1]! : 0));
  const { name, url, license } = SITE_SOURCES[source];
  return {
    v: 1, source: name, url, license, generated: collection.generated_utc,
    name: rows.map(row => row.name), lat: delta(rows.map(row => row.lat)), lon: delta(rows.map(row => row.lon))
  };
}

async function main(path: string | undefined): Promise<void> {
  if (!path) throw new Error('Usage: pnpm sites:build <collection.json>');
  const collection = JSON.parse(await readFile(path, 'utf8')) as Collection;
  for (const source of Object.keys(SITE_SOURCES) as SourceId[]) {
    const body = `${JSON.stringify(siteAsset(collection, source))}\n`;
    const out = new URL(`../apps/preview/src/features/sites/sites-${source}.json`, import.meta.url);
    await writeFile(out, body);
    console.log(`${source}: ${JSON.parse(body).name.length} launches, ${body.length} B, ${gzipSync(body).byteLength} B gzip`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv[2]);
