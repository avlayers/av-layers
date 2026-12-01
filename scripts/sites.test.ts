import { expect, it } from 'vitest';
import { tileKey } from '../apps/preview/src/features/sites/site-catalog';
import { siteIndex, siteTiles } from './sites';

const site = (kind: string, lat: number, lng: number, extra: Partial<{ source: string; name: string | null; roles: string[]; country_code: string | null }> = {}) =>
  ({ source: 'paraglidingearth', name: `${kind} ${lat}`, roles: [], country_code: null, ...extra, kind, location: { lat, lng } });

it('groups launches by tile and source, drops coarse rows and delta-codes sorted coordinates', () => {
  const tiles = siteTiles({ schema_version: '2', generated_utc: '2026-11-17T00:00:00Z', sites: [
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
    site('takeoff', 46.0006, 6.0001, { source: 'openstreetmap' }),
    site('takeoff', 46.0007, 6.0001, { source: 'elsewhere' })
  ] });
  const sum = (values: number[]) => values.map((_, i) => values.slice(0, i + 1).reduce((a, b) => a + b, 0) / 1e5);
  expect([...tiles.keys()]).toEqual([tileKey(46, -120.5), tileKey(46, 7)]);
  expect(tiles.get(tileKey(46, -120.5))).toEqual({ pge: { name: ['towing 46.12301'], lat: [4612301], lon: [-12050000] } });
  const alps = tiles.get(tileKey(46, 7))!;
  expect(alps.pge!.name).toEqual(['toplanding 46.0001', '', 'takeoff 46.123', 'takeoff 46.12345']);
  expect(sum(alps.pge!.lat)).toEqual([46.0001, 46.5555, 46.123, 46.12345]);
  expect(sum(alps.pge!.lon)).toEqual([6.0001, 6.0001, 7.12, 7.5]);
  expect(alps.osm).toEqual({ name: ['takeoff 46.0006'], lat: [4600060], lon: [600010] });
});

it('indexes the named launches of every tile with their country codes', () => {
  expect(siteIndex({ schema_version: '2', generated_utc: '', sites: [
    site('takeoff', 46.12345, 7.5, { country_code: 'ch' }),
    site('takeoff', 46.5555, 6.0001, { name: null }),
    site('towing', 46.12301, -120.5, { country_code: 'USA' }),
    site('landing', 46.0003, 6.0001),
    site('takeoff', 46.0006, 6.0001, { source: 'openstreetmap' })
  ] })).toEqual({
    pge: { name: ['towing 46.12301', 'takeoff 46.12345'], lat: [4612301, 44], lon: [-12050000, 12800000], cc: ['', 'CH'] },
    osm: { name: ['takeoff 46.0006'], lat: [4600060], lon: [600010], cc: [''] }
  });
});

it('rejects other collection schemas', () => {
  expect(() => siteTiles({ schema_version: '1', generated_utc: '', sites: [] })).toThrow(/schema 2/);
});
