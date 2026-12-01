import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { catalogFrom, loadSiteCatalog, nearestSite, siteAt } from './site-catalog';

const committed = ['paraglidingearth', 'openstreetmap'].map(source => readFileSync(new URL(`./sites-${source}.json`, import.meta.url), 'utf8'));
const asset = (rows: [string, number, number][]) => ({
  v: 1 as const, source: 'test',
  name: rows.map(row => row[0]),
  lat: rows.map((row, i) => Math.round(row[1] * 1e5) - (i ? Math.round(rows[i - 1]![1] * 1e5) : 0)),
  lon: rows.map((row, i) => Math.round(row[2] * 1e5) - (i ? Math.round(rows[i - 1]![2] * 1e5) : 0))
});

describe('committed site assets', () => {
  it('stay within 220 KB gzip together', () => {
    expect(committed.reduce((sum, body) => sum + gzipSync(body).byteLength, 0)).toBeLessThanOrEqual(220_000);
  });

  it('decode to finite, in-range coordinates with licence metadata', () => {
    const assets = committed.map(body => JSON.parse(body));
    for (const item of assets) expect(item).toMatchObject({ v: 1, source: expect.any(String), license: expect.any(String), url: expect.stringMatching(/^https:/) });
    const catalog = catalogFrom(assets);
    expect(catalog.size).toBeGreaterThan(10_000);
    for (let i = 0; i < catalog.size; i++) {
      expect(Math.abs(catalog.lat[i]!)).toBeLessThanOrEqual(85);
      expect(Math.abs(catalog.lon[i]!)).toBeLessThanOrEqual(180);
    }
  });
});

describe('catalog', () => {
  const catalog = catalogFrom([
    asset([['Near', 46.0, 7.0], ['Far', 46.1, 7.0]]),
    asset([['East of the dateline', -16.0, 179.995], ['', 10, 10]]),
    { ...asset([['Broken', 1, 1]]), lon: [] }
  ]);

  it('joins valid sources and skips malformed ones', () => {
    expect(catalog.size).toBe(4);
    expect(catalog.name).toEqual(['Near', 'Far', 'East of the dateline', '']);
  });

  it('finds the nearest launch within the radius', () => {
    expect(nearestSite(catalog, { lat: 46.005, lon: 7.0 }, 1_000)).toBe(0);
    expect(nearestSite(catalog, { lat: 46.09, lon: 7.0 }, 2_000)).toBe(1);
    expect(nearestSite(catalog, { lat: 46.05, lon: 7.0 }, 2_000)).toBe(-1);
  });

  it('wraps longitude at the dateline', () => {
    expect(nearestSite(catalog, { lat: -16.0, lon: -179.995 }, 2_000)).toBe(2);
  });

  it('matches a site by its own coordinates', () => {
    expect(siteAt(catalog, { lat: catalog.lat[1]!, lon: catalog.lon[1]! })).toBe(1);
    expect(siteAt(catalog, { lat: 46.1001, lon: 7.0 })).toBe(-1);
  });

  it('loads what it can and leaves failed sources out', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(asset([['A', 1, 2]])) })
      .mockRejectedValueOnce(new Error('offline'));
    const loaded = await loadSiteCatalog(new AbortController().signal, fetcher as unknown as typeof fetch);
    expect(loaded.name).toEqual(['A']);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
