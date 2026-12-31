import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SiteCatalog } from './site-catalog';
import { createSiteSlugIndex, formatSpotSlug, parseSpotSlug, slugFile, slugPart, slugShards, type SlugRow } from './site-slug';
import { enrichSitesFromTiles } from './site-slug-tiles';
import { LaunchCatalog } from './launch-catalog';
import { SITE_TILES } from '@av/client/site-version';

const dir = new URL(`../../../public/sites/${SITE_TILES.version}/`, import.meta.url);

describe('site-slug', () => {
  it('normalizes accents, ligatures, punctuation and whitespace', () => {
    expect(slugPart('Haute-Savoie / Montée №1')).toBe('haute-savoie-montee-no1');
    expect(slugPart('  Planfait (Annecy)  ')).toBe('planfait-annecy');
    expect(slugPart('Sørlia / Weißhorn / Łódź')).toBe('sorlia-weisshorn-lodz');
    expect(slugPart('日本')).toBe('');
  });

  it('round-trips coordinate slugs, wraps antimeridian longitudes and rejects out-of-range values', () => {
    const slug = formatSpotSlug({ lat: -44.0968, lon: 171.0061 });
    expect(slug).toBe('@-44.09680,171.00610');
    expect(parseSpotSlug(slug)).toEqual({ lat: -44.0968, lon: 171.0061 });
    expect(formatSpotSlug({ lat: -44.0968, lon: 185.5 })).toBe('@-44.09680,-174.50000');
    expect(parseSpotSlug('@91,0')).toBeNull();
    expect(parseSpotSlug('us-wa-blanchard')).toBeNull();
  });

  it('assigns unique, URL-safe, round-tripping slugs with tile directions to every launch in the committed catalog', async () => {
    const catalog = new SiteCatalog(url => Promise.resolve(JSON.parse(readFileSync(new URL(url.split('/').pop()!, dir), 'utf8'))));
    await catalog.loadWorld();
    const sites = enrichSitesFromTiles(catalog.named(), key => {
      const file = new URL(`${key}.json`, dir);
      return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
    });
    expect(sites.length).toBeGreaterThan(10_000);
    expect(sites.some(site => site.wind && !site.windEstimated)).toBe(true);
    expect(sites.some(site => site.wind && site.windEstimated)).toBe(true);
    expect(sites.some(site => site.ref)).toBe(true);
    expect(sites.some(site => !site.wind)).toBe(true);

    const index = createSiteSlugIndex(sites);
    expect(index.bySlug.size).toBe(sites.length);
    for (const [slug, site] of index.bySlug) {
      expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(index.find(slug)).toBe(site);
      expect(index.slugFor(site)).toBe(slug);
    }

    const shards = slugShards(index);
    expect(shards.size).toBe(16);
    const lookup = new Map([...shards].map(([file, body]) => [file, JSON.parse(body)]));
    const cold = new LaunchCatalog(async url => lookup.get(url.split('/').pop()!));
    const resolved = [];
    for (const slug of index.bySlug.keys()) {
      const site = await cold.resolveSlug(slug);
      expect(site).toBeTruthy();
      expect(cold.hasDirections(site!)).toBe(true);
      resolved.push(site);
    }
    expect(resolved).toEqual(sites);

    const coronet = sites.find(site => site.name === 'Coronet Peak' && site.country === 'NZ');
    expect(coronet).toBeDefined();
    expect(index.slugFor(coronet!)).toBe('nz-otago-coronet-peak');
  });

  it('treats legacy shard rows without wind columns as needing a tile read', async () => {
    const slug = 'fr-auvergne-rhone-alpes-planfait';
    const legacyRow: SlugRow = [4581400, 624700, 960, 'Planfait', 'Auvergne-Rhône-Alpes', 'FR'];
    const catalog = new LaunchCatalog(async url => (url.endsWith(slugFile(slug)) ? { [slug]: legacyRow } : null));
    const site = await catalog.resolveSlug(slug);
    expect(site).toEqual({
      lat: 45.814,
      lon: 6.247,
      altitude: 960,
      name: 'Planfait',
      region: 'Auvergne-Rhône-Alpes',
      country: 'FR'
    });
    expect(catalog.hasDirections(site!)).toBe(false);
  });
});
