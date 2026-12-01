import { expect, it } from 'vitest';
import { siteAsset } from './sites';

const site = (kind: string, lat: number, lng: number, extra: Partial<{ source: string; name: string | null; roles: string[] }> = {}) =>
  ({ source: 'paraglidingearth', name: `${kind} ${lat}`, roles: [], ...extra, kind, location: { lat, lng } });

it('keeps launches from one source, drops coarse rows and delta-codes sorted coordinates', () => {
  const asset = siteAsset({ schema_version: '2', generated_utc: '2026-11-17T00:00:00Z', sites: [
    site('takeoff', 46.12345, 7.5),
    site('takeoff', 45.5, 7.25, { name: '  Two   words ' }),
    site('takeoff', 46.123, 7.12),
    site('towing', 46.12301, -120.5),
    site('training', 46.5555, 6.0001, { name: null }),
    site('toplanding', 46.0001, 6.0001, { roles: ['takeoff', 'toplanding'] }),
    site('toplanding', 46.0002, 6.0001, { roles: ['toplanding'] }),
    site('landing', 46.0003, 6.0001),
    site('site', 46.0004, 6.0001),
    site('other', 46.0005, 6.0001),
    site('takeoff', 46.0006, 6.0001, { source: 'openstreetmap' })
  ] }, 'paraglidingearth');
  const sum = (values: number[]) => values.map((_, i) => values.slice(0, i + 1).reduce((a, b) => a + b, 0) / 1e5);
  expect(asset).toMatchObject({ v: 1, source: 'ParaglidingEarth', license: 'CC BY-SA 3.0', generated: '2026-11-17T00:00:00Z' });
  expect(asset.name).toEqual(['towing 46.12301', 'toplanding 46.0001', '', 'takeoff 46.123', 'takeoff 46.12345']);
  expect(sum(asset.lat)).toEqual([46.12301, 46.0001, 46.5555, 46.123, 46.12345]);
  expect(sum(asset.lon)).toEqual([-120.5, 6.0001, 6.0001, 7.12, 7.5]);
});

it('rejects other collection schemas', () => {
  expect(() => siteAsset({ schema_version: '1', generated_utc: '', sites: [] }, 'openstreetmap')).toThrow(/schema 2/);
});
