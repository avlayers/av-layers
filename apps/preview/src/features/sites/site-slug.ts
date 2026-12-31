import type { GeoPoint } from '@av/client';
import { spotKey } from './saved-places';
import type { SiteCatalog, Site } from './site-catalog';

const SPOT_SLUG = /^@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/;
const FOLD_EXTRA: Readonly<Record<string, string>> = {
  æ: 'ae', œ: 'oe', ß: 'ss', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th'
};

function wrapLon(lon: number): number {
  return ((lon + 180) % 360 + 360) % 360 - 180;
}

/** ASCII-folded URL segment (`[a-z0-9-]`), or empty when no Latin/digit characters exist. */
export function slugPart(text: string | undefined): string {
  return (text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[æœßøłđðþ]/g, ch => FOLD_EXTRA[ch] ?? ch)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** FNV-1a, shared by slug disambiguation and lookup buckets. */
function hash32(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function spotHash(point: GeoPoint): string {
  return hash32(spotKey(point)).toString(36).padStart(7, '0');
}

/** Human-readable base slug for a named launch, before collision disambiguation. */
function baseSlug(site: Site): string {
  const country = slugPart(site.country);
  const region = slugPart(site.regionEnglish || site.region);
  const name = slugPart(site.english || site.name);
  const parts = [country, region, name].filter(Boolean);
  return name ? parts.join('-') : [...parts, spotHash(site).slice(0, 6)].join('-');
}

/** Coordinate slug (`@45.81400,6.24700`) for unnamed launches or pilot-saved points. */
export function formatSpotSlug(point: GeoPoint): string {
  return `@${point.lat.toFixed(5)},${wrapLon(point.lon).toFixed(5)}`;
}

/** Parses `@lat,lon` back to coordinates, or null when invalid. */
export function parseSpotSlug(slug: string): GeoPoint | null {
  const match = SPOT_SLUG.exec(slug.trim());
  if (!match) return null;
  const lat = Number(match[1]), lon = Number(match[2]);
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 85 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

/** Old slug to the launch's coordinates in 1e-5 degrees, so a link survives a rename or a collision suffix. */
export type SlugAliases = Readonly<Record<string, readonly [lat: number, lon: number]>>;

export interface SiteSlugIndex {
  readonly bySlug: ReadonlyMap<string, Site>;
  readonly bySpot: ReadonlyMap<string, string>;
  /** Old slug to the current slug of its launch; never a current slug. */
  readonly moved: ReadonlyMap<string, string>;
  /** Canonical slug for `site` (catalog slug when known, else `@lat,lon`). */
  slugFor(point: GeoPoint): string;
  /** Resolves a current or old launch slug from the catalog, or null when unknown. */
  find(slug: string): Site | null;
}

const aliasPoint = ([lat, lon]: readonly [number, number]): GeoPoint => ({ lat: lat / 1e5, lon: lon / 1e5 });

/**
 * Builds a bijective, deterministic slug table over `sites`.
 * Unique `(country, region, name)` launches keep clean readable slugs; collisions take a short coordinate hash.
 * An alias of a launch in `sites` also resolves, unless a current slug took it.
 */
export function createSiteSlugIndex(sites: readonly Site[], aliases: SlugAliases = {}): SiteSlugIndex {
  const counts = new Map<string, number>();
  const bases: string[] = [];
  for (const site of sites) {
    const base = baseSlug(site);
    bases.push(base);
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }

  const bySlug = new Map<string, Site>();
  const bySpot = new Map<string, string>();
  for (let i = 0; i < sites.length; i++) {
    const site = sites[i]!, base = bases[i]!;
    let slug = counts.get(base)! > 1 ? `${base}-${spotHash(site).slice(0, 4)}` : base;
    if (bySlug.has(slug)) slug = `${base}-${spotHash(site)}`;
    let suffix = 2;
    while (bySlug.has(slug)) slug = `${base}-${spotHash(site)}-${suffix++}`;
    bySlug.set(slug, site);
    bySpot.set(spotKey(site), slug);
  }
  const moved = new Map<string, string>();
  for (const [alias, point] of Object.entries(aliases)) {
    const slug = bySpot.get(spotKey(aliasPoint(point)));
    if (slug && !bySlug.has(alias)) moved.set(alias, slug);
  }

  return {
    bySlug,
    bySpot,
    moved,
    slugFor(point) {
      return bySpot.get(spotKey(point)) ?? formatSpotSlug(point);
    },
    find(raw) {
      const slug = raw.trim().toLowerCase();
      return bySlug.get(moved.get(slug) ?? slug) ?? null;
    }
  };
}

/** The aliases to keep after `before` becomes `after`: earlier ones and each slug of `before` that now names its launch differently. */
export function nextSlugAliases(prior: SlugAliases, before: SiteSlugIndex, after: SiteSlugIndex): SlugAliases {
  const next: [string, readonly [number, number]][] = [];
  const keep = (slug: string, point: GeoPoint) => {
    if (!after.bySlug.has(slug) && after.bySpot.has(spotKey(point))) next.push([slug, [Math.round(point.lat * 1e5), Math.round(point.lon * 1e5)]]);
  };
  for (const [slug, point] of Object.entries(prior)) keep(slug, aliasPoint(point));
  for (const [slug, site] of before.bySlug) keep(slug, site);
  return Object.fromEntries(next.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

const CATALOG_SLUGS = new WeakMap<SiteCatalog, SiteSlugIndex>();

/** Cached deterministic slug index for `catalog` once its world index has loaded. */
export function catalogSlugIndex(catalog: SiteCatalog): SiteSlugIndex | null {
  if (!catalog.worldLoaded) return null;
  let index = CATALOG_SLUGS.get(catalog);
  if (!index) {
    index = createSiteSlugIndex(catalog.named());
    CATALOG_SLUGS.set(catalog, index);
  }
  return index;
}

const bucket = (slug: string) => hash32(slug) & 15;
const filename = (i: number) => `slug-${i.toString(16)}.json`;
export const slugFile = (slug: string) => filename(bucket(slug));
export type SlugRow = [
  lat: number,
  lon: number,
  altitude: number,
  name: string,
  region: string,
  country: string,
  english?: string,
  regionEnglish?: string,
  wind?: number,
  est?: 0 | 1,
  ref?: number
];

/** Partition the canonical slugs after resolving collisions across the full index, and old slugs under their launch's row. */
export function slugShards(index: SiteSlugIndex): Map<string, string> {
  const shards = Array.from({ length: 16 }, (): Record<string, SlugRow> => ({}));
  const rows = new Map<string, SlugRow>();
  for (const [slug, site] of index.bySlug) {
    const wind = site.wind ?? 0;
    const est: 0 | 1 = wind && site.windEstimated ? 1 : 0;
    const ref = site.ref ?? 0;
    const row: SlugRow = [
      Math.round(site.lat * 1e5),
      Math.round(site.lon * 1e5),
      site.altitude ?? 0,
      site.name,
      site.region ?? '',
      site.country ?? '',
      site.english ?? '',
      site.regionEnglish ?? '',
      wind
    ];
    if (est || ref) row.push(est);
    if (ref) row.push(ref);
    shards[bucket(slug)]![slug] = row;
    rows.set(slug, row);
  }
  for (const [alias, slug] of index.moved) shards[bucket(alias)]![alias] = rows.get(slug)!;
  return new Map(shards.map((rows, i) => [filename(i), JSON.stringify(rows)]));
}
