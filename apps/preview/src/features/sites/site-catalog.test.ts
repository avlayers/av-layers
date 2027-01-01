import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { hasSiteTile } from '@av/client/site-inventory';
import { SITE_ZOOM as TILE_ZOOM, siteTileAt as tileKey } from '@av/client/sites';
import { SiteCatalog, tilesFor } from './site-catalog';
import { launchDetails, LaunchCatalog } from './launch-catalog';
import { SITE_PRIOR_VERSIONS, SITE_TILES } from '@av/client/site-version';
import { buildRedirects } from '../../../vite.config';

const dir = new URL(`../../../public/sites/${SITE_TILES.version}/`, import.meta.url);
const published = readdirSync(dir).filter(file => file !== 'index.json' && !file.startsWith('slug-'))
  .map(file => Number(file.replace('.json', ''))).sort((a, b) => a - b);
const section = (rows: [string, number, number][]) => ({
  name: rows.map(row => row[0]),
  lat: rows.map((row, i) => Math.round(row[1] * 1e5) - (i ? Math.round(rows[i - 1]![1] * 1e5) : 0)),
  lon: rows.map((row, i) => Math.round(row[2] * 1e5) - (i ? Math.round(rows[i - 1]![2] * 1e5) : 0))
});
const settle = () => new Promise(resolve => setTimeout(resolve));
it('wraps the date line, clamps polar rows and assigns edges to the next tile', () => {
  expect(tileKey(90, 180)).toBe(0);
  expect(tileKey(-90, -180)).toBe(63);
  expect(tileKey(0, 180)).toBe(tileKey(0, -180));
  expect(tileKey(0, 0)).toBe(32 * 64 + 32);
  expect(tileKey(0, -0.00001)).toBe(31 * 64 + 32);
});

const ALPS = tileKey(46, 7), FIJI = tileKey(-16, 179.995);

it('resolves one bucket on a cold link and uses the full index as fallback and warm cache', async () => {
  const fetcher = vi.fn(async (url: string) => url.endsWith('index.json')
    ? { pge: section([['Hill', 45, -90]]) }
    : { hill: [4500000, -9000000, 250, 'Hill', '', ''] });
  const catalog = new LaunchCatalog(fetcher);
  expect(await catalog.resolveSlug(' Hill ')).toEqual({ name: 'Hill', lat: 45, lon: -90, altitude: 250 });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledWith(expect.stringMatching(/\/slug-[a-f0-9]\.json$/));
  expect(await catalog.resolveSlug('constructor')).toBeNull();
  expect(catalog.worldLoaded).toBe(true);
  fetcher.mockClear();
  expect(await catalog.resolveSlug('hill')).toBe(catalog.named()[0]);
  expect(fetcher).not.toHaveBeenCalled();
});

it('keeps a saved translation only if it still names the launch', () => {
  const catalog = new LaunchCatalog(async () => null);
  const site = { name: 'Montagne', lat: 46, lon: 7 };
  const saved = { ...site, english: 'Mountain' };
  expect(launchDetails(catalog, site, saved).site.english).toBe('Mountain');
  expect(launchDetails(catalog, { ...site, name: 'Col' }, saved).site.english).toBeUndefined();
  expect(launchDetails(catalog, { ...site, name: 'Col', english: 'Pass' }, saved).site.english).toBe('Pass');
});

it('borrows directions only for a missing column at the same launch and drops them on an authoritative empty tile', async () => {
  const site = { name: 'Hill', lat: 46, lon: 7 };
  const saved = { ...site, wind: 2, windEstimated: true as const, own: true as const };
  const catalog = new LaunchCatalog(async () => ({ pge: { ...section([['Hill', 46, 7]]), wind: [0] } }));
  expect(launchDetails(catalog, site, saved)).toEqual({ kind: 'ready', directions: 'pending', site: { ...site, wind: 2, windEstimated: true } });
  expect(launchDetails(catalog, { ...site, lat: 46.1 }, saved).site.wind).toBeUndefined();
  expect(launchDetails(catalog, { ...site, name: 'Hill (no PG)' }, saved).site.wind).toBeUndefined();
  expect(launchDetails(catalog, { ...site, wind: 8 }, saved).site).toEqual({ ...site, wind: 8 });
  await catalog.loadTile(ALPS);
  expect(launchDetails(catalog, catalog.launchAt(site)!, saved)).toEqual({ kind: 'ready', directions: 'empty', site });
});

describe('committed site tiles', () => {
  it('keeps prior compatible catalogue versions redirected at build time with no hand-written versions in _redirects', () => {
    const baseRedirects = readFileSync(new URL('../../_redirects', dir), 'utf8');
    expect(baseRedirects).not.toMatch(/^\/(?:sites|airspace)\//m);
    expect(SITE_PRIOR_VERSIONS).toEqual(expect.arrayContaining(['8b1e4c2e9207', '79004c28c1e5', 'c91742f9c89e', '6624cfb6aef1', '29e9e0ade4be']));
    expect(SITE_PRIOR_VERSIONS).not.toContain(SITE_TILES.version);
    const builtRedirects = buildRedirects({ base: baseRedirects, siteVersion: SITE_TILES.version, priorSiteVersions: SITE_PRIOR_VERSIONS });
    for (const prior of SITE_PRIOR_VERSIONS) {
      expect(builtRedirects).toContain(`/sites/${prior}/* /sites/${SITE_TILES.version}/:splat 302`);
    }
    for (const name of ['2198.json', 'index.json']) expect(readFileSync(new URL(name, dir)).length).toBeGreaterThan(0);
  });

  it('match the index and keep every tile within 33 KB gzip', () => {
    expect(Array.from({ length: 4 ** TILE_ZOOM }, (_, key) => key).filter(hasSiteTile)).toEqual(published);
    for (const key of published) expect(gzipSync(readFileSync(new URL(`${key}.json`, dir))).byteLength).toBeLessThanOrEqual(33_000);
  });

  it('rejects keys that would truncate or wrap onto a published tile', () => {
    expect(hasSiteTile(ALPS + 0.5)).toBe(false);
    expect(hasSiteTile(ALPS + 2 ** 32)).toBe(false);
    expect(hasSiteTile(ALPS - 2 ** 32)).toBe(false);
  });

  it('decode into the tile that names them', async () => {
    const catalog = new SiteCatalog(url => Promise.resolve(JSON.parse(readFileSync(new URL(url.split('/').pop()!, dir), 'utf8'))));
    let count = 0;
    for (const key of published) catalog.want([key], sites => { count += sites.length; for (const site of sites) expect(tileKey(site.lat, site.lon)).toBe(key); });
    await settle();
    expect(count).toBeGreaterThan(10_000);
  });

  it('come with a search index of every named launch and nearby towns within 280 KB gzip', async () => {
    const catalog = new SiteCatalog(url => Promise.resolve(JSON.parse(readFileSync(new URL(url.split('/').pop()!, dir), 'utf8'))));
    catalog.want(published, () => {});
    await settle();
    const named = catalog.named().length;
    await catalog.loadWorld();
    expect(catalog.named()).toHaveLength(named);
    expect(catalog.named().find(site => site.name === 'Coronet Peak')).toMatchObject({ region: 'Otago', country: 'NZ' });
    expect(catalog.places().map(place => place.name)).toContain('Queenstown');
    expect(gzipSync(readFileSync(new URL('index.json', dir))).byteLength).toBeLessThanOrEqual(280_000);
  });
});

describe('tilesFor', () => {
  it('lists published tiles around the view, nearest the centre first', () => {
    const keys = tilesFor({ west: 6, south: 45, east: 8, north: 47 }, { lat: 46, lon: 7 });
    expect(keys[0]).toBe(ALPS);
    expect(keys.length).toBeLessThanOrEqual(4);
    expect(tilesFor({ west: 0, south: 44, east: 12, north: 48 }, { lat: 46, lon: 6 }).length).toBeGreaterThan(4);
    expect(keys.length).toBeLessThanOrEqual(24);
    for (const key of keys) expect(published).toContain(key);
  });

  it('wraps a view across the dateline and caps a world view', () => {
    expect(tilesFor({ west: 178, south: -18, east: 182, north: -15 }, { lat: -16, lon: -179 }, new Set([FIJI, tileKey(-16, -179), ALPS]))).toEqual([tileKey(-16, -179), FIJI]);
    expect(tilesFor({ west: -720, south: -80, east: 720, north: 80 }, { lat: 46, lon: 7 })).toHaveLength(24);
  });
});

describe('SiteCatalog', () => {
  const bodies: Record<number, object> = {
    [ALPS]: { pge: { ...section([['Near', 46.0, 7.0], ['Far', 46.1, 7.0]]), wind: [6, 8], est: [0, 1], ref: [0, 77] }, osm: section([['', 46.2, 7.2]]), bad: { ...section([['Broken', 46, 7]]), lon: [] } },
    [FIJI]: { pge: section([['East of the dateline', -16.0, 179.995]]) }
  };
  const world = {
    regions: [['Wallis', 'CH', 'Valais'], ['New South Wales', 'AU']], places: { ...section([['Sion', 46.23, 7.36]]), rg: [0] },
    pge: { ...section([['Near', 46.0, 7.0], ['Elsewhere', -33.9, 151.2]]), rg: [0, 1], alt: [1230, 0], en: ['', 'Somewhere'] }
  };
  const fetcher = vi.fn((url: string) => {
    if (url.endsWith('/index.json')) return Promise.resolve(world);
    const body = bodies[Number(/(\d+)\.json$/.exec(url)![1])];
    return body ? Promise.resolve(body) : Promise.reject(new Error('404'));
  });
  let now = 0;
  const catalog = new SiteCatalog(fetcher, () => now);

  it('fetches each tile once from the versioned path and returns its launches', async () => {
    const arrived: string[][] = [], onTile = (sites: { name: string }[]) => arrived.push(sites.map(site => site.name));
    catalog.want([ALPS, FIJI], onTile);
    catalog.want([ALPS], onTile);
    await settle();
    expect(arrived).toEqual([['Near', 'Far', ''], ['East of the dateline']]);
    expect(fetcher).toHaveBeenCalledWith(`/sites/${SITE_TILES.version}/${ALPS}.json`);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect([...catalog.sites()]).toHaveLength(4);
  });

  it('retries a failed tile after a minute', async () => {
    const other = tileKey(10, 10);
    catalog.want([other], () => {}); await settle();
    catalog.want([other], () => {}); await settle();
    now = 60_000;
    catalog.want([other], () => {}); await settle();
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith(`/${other}.json`))).toHaveLength(2);
  });

  it('finds the nearest launch within the radius', () => {
    expect(catalog.nearest({ lat: 46.005, lon: 7.0 }, 1_000)?.name).toBe('Near');
    expect(catalog.nearest({ lat: 46.09, lon: 7.0 }, 2_000)?.name).toBe('Far');
    expect(catalog.nearest({ lat: 46.05, lon: 7.0 }, 2_000)).toBeNull();
  });

  it('reaches across the dateline into the neighbouring tile', () => {
    expect(catalog.nearest({ lat: -16.0, lon: -179.995 }, 2_000)?.name).toBe('East of the dateline');
  });

  it('matches a site by its own coordinates', () => {
    expect(catalog.at({ lat: 46.1, lon: 7.0 })?.name).toBe('Far');
    expect(catalog.at({ lat: 46.1001, lon: 7.0 })).toBeNull();
    expect(catalog.at({ lat: 46.0, lon: 7.0 })).toEqual({ name: 'Near', lat: 46, lon: 7, wind: 6 });
    expect(catalog.at({ lat: 46.1, lon: 7.0 })).toMatchObject({ ref: 77, wind: 8, windEstimated: true });
    expect(catalog.places()).toEqual([]);
  });

  it('searches the loaded tiles until the world index arrives, then every named launch', async () => {
    expect(catalog.named().map(site => site.name)).toEqual(['Near', 'Far', 'East of the dateline']);
    expect(catalog.at({ lat: -33.9, lon: 151.2 })).toBeNull();
    await Promise.all([catalog.loadWorld(), catalog.loadWorld()]);
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/index.json'))).toHaveLength(1);
    expect(catalog.named()).toBe(catalog.named());
    expect(catalog.named()).toEqual([
      { name: 'Near', lat: 46, lon: 7, region: 'Wallis', regionEnglish: 'Valais', country: 'CH', altitude: 1230 },
      { name: 'Elsewhere', lat: -33.9, lon: 151.2, region: 'New South Wales', country: 'AU', english: 'Somewhere' }
    ]);
    expect(catalog.places()).toEqual([{ name: 'Sion', lat: 46.23, lon: 7.36, region: 'Wallis', regionEnglish: 'Valais', country: 'CH' }]);
    expect(catalog.at({ lat: 46.0, lon: 7.0 })).toMatchObject({ region: 'Wallis', altitude: 1230, wind: 6 });
    expect(catalog.at({ lat: -33.9, lon: 151.2 })?.name).toBe('Elsewhere');
  });

  it('asks again for a world index that failed or will not decode', async () => {
    const failing = vi.fn(() => Promise.reject(new Error('503'))), other = new SiteCatalog(failing);
    await other.loadWorld(); await other.loadWorld();
    expect(failing).toHaveBeenCalledTimes(2);
    expect(other.named()).toEqual([]);
    const broken = vi.fn(() => Promise.resolve(null)), third = new SiteCatalog(broken, () => 0);
    await third.loadWorld(); await third.loadWorld();
    expect(broken).toHaveBeenCalledTimes(2);
    third.want([ALPS], () => { throw new Error('no tile'); }); await settle();
    third.want([ALPS], () => {});
    expect(broken).toHaveBeenCalledTimes(3);
  });

  it('skips a section whose names are not all text, and tolerates a broken region table', async () => {
    const odd = new SiteCatalog(() => Promise.resolve({ regions: 'none', pge: { ...section([['Kept', 46, 7]]), rg: [0] }, osm: { ...section([['x', 46, 7]]), name: [7] } }));
    await odd.loadWorld();
    expect(odd.named()).toEqual([{ name: 'Kept', lat: 46, lon: 7 }]);
  });

  it('answers at, nearest, nearestSaved and sites for saved places while keeping named() stable', () => {
    const namedBefore = catalog.named();
    catalog.setSaved([
      { name: 'My ridge', lat: 46.5, lon: 7.5, own: true, wind: 1 << 6 | 2 << 8 | 1 << 10 },
      { name: 'Near', lat: 46.0, lon: 7.0 }
    ]);
    expect(catalog.named()).toBe(namedBefore);
    expect(catalog.at({ lat: 46.5, lon: 7.5 })).toEqual({ name: 'My ridge', lat: 46.5, lon: 7.5, own: true, wind: 1 << 6 | 2 << 8 | 1 << 10, windEstimated: true });
    expect(catalog.launchAt({ lat: 46.5, lon: 7.5 })).toBeNull();
    // Saved known launch keeps full catalog data (tile wind + index region/altitude) and is not duplicated in sites().
    expect(catalog.nearestSaved({ lat: 46.001, lon: 7.0 }, 500)).toMatchObject({ name: 'Near', wind: 6, region: 'Wallis', altitude: 1230 });
    expect(catalog.nearest({ lat: 46.501, lon: 7.5 }, 500)?.name).toBe('My ridge');
    expect([...catalog.sites()].filter(site => site.name === 'Near')).toHaveLength(1);
    expect([...catalog.sites()].some(site => site.name === 'My ridge')).toBe(true);
    catalog.setSaved([]);
  });

  it('keeps a saved name when the catalog row has none', async () => {
    const key = tileKey(46.1, 7.1);
    const catalog = new SiteCatalog(() => Promise.resolve({ pge: section([['', 46.1, 7.1]]) }));
    catalog.want([key], () => {});
    await settle();
    catalog.setSaved([{ name: 'My ridge', lat: 46.1, lon: 7.1, own: true }]);
    expect(catalog.launchAt({ lat: 46.1, lon: 7.1 })).toBeNull();
    expect(catalog.at({ lat: 46.1, lon: 7.1 })).toMatchObject({ name: 'My ridge', own: true });
    expect(catalog.nearestSaved({ lat: 46.1, lon: 7.1 }, 500)?.name).toBe('My ridge');
  });

  it('strips wind and windEstimated when decoding or saving paragliding-excluded launches', async () => {
    const key = tileKey(37.7308, -119.5736);
    const name = 'Yosemite (Glacier point) (no PG)';
    const local = new SiteCatalog(() => Promise.resolve({
      pge: { ...section([[name, 37.7308, -119.5736]]), wind: [16410], est: [1], ref: [18706] }
    }));
    local.want([key], () => {});
    await settle();
    const decoded = local.at({ lat: 37.7308, lon: -119.5736 });
    expect(decoded).toEqual({ name, lat: 37.7308, lon: -119.5736, ref: 18706 });
    local.setSaved([{ name: 'Cliff (HG-only)', lat: 46.2, lon: 7.2, own: true, wind: 2 << 8 }]);
    expect(local.at({ lat: 46.2, lon: 7.2 })).toEqual({ name: 'Cliff (HG-only)', lat: 46.2, lon: 7.2, own: true });
  });

  it('decodes tile altitudes (including negative) and omits unknown 0 m altitudes without loading the world index', async () => {
    const key = tileKey(-44.9289, 168.735);
    const local = new SiteCatalog(() => Promise.resolve({
      pge: {
        ...section([['Coronet Peak', -44.9289, 168.735], ['Unknown Height', -44.95, 168.72], ['Dead Sea Basin', -44.97, 168.71]]),
        alt: [1130, 0, -370]
      }
    }));
    local.want([key], () => {});
    await settle();
    expect(local.worldLoaded).toBe(false);
    expect(local.nearest({ lat: -44.9289, lon: 168.735 }, 100)).toMatchObject({ name: 'Coronet Peak', altitude: 1130 });
    expect(local.at({ lat: -44.9289, lon: 168.735 })?.altitude).toBe(1130);
    expect(local.nearest({ lat: -44.95, lon: 168.72 }, 100)).toMatchObject({ name: 'Unknown Height' });
    expect(local.nearest({ lat: -44.95, lon: 168.72 }, 100)?.altitude).toBeUndefined();
    expect(local.at({ lat: -44.95, lon: 168.72 })?.altitude).toBeUndefined();
    expect(local.nearest({ lat: -44.97, lon: 168.71 }, 100)?.altitude).toBe(-370);
  });
});
