import { expect, it } from 'vitest';
import { tileKey } from '../apps/preview/src/features/sites/site-catalog';
import { regionFinder, siteIndex, siteTiles } from './sites';

type Extra = Partial<{ source: string; source_id: string; name: string | null; roles: string[]; altitude_m: number; wind: Record<string, string | null>; tags: Record<string, string> }>;
const site = (kind: string, lat: number, lng: number, { altitude_m, ...extra }: Extra = {}) =>
  ({ source: 'paraglidingearth', source_id: 'node/1', name: `${kind} ${lat}`, roles: [], ...extra, kind, location: { lat, lng, altitude_m } });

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

it('gives tiles wind directions and source ids as columns only where a row has one', () => {
  const tiles = siteTiles({ schema_version: '2', generated_utc: '', sites: [
    site('takeoff', 46.12345, 7.5, { source_id: '123', wind: { N: 'good', NE: 'possible', E: 'unsuitable', S: null } }),
    site('takeoff', 46.23456, 7.6, { wind: { N: 'unsuitable' } }),
    site('takeoff', 46.34567, 7.7, { source: 'openstreetmap', source_id: '99' })
  ] }).get(tileKey(46, 7))!;
  expect(tiles.pge).toMatchObject({ wind: [2 | 1 << 2, 0], ref: [123, 0] });
  expect(tiles.osm).toEqual({ name: ['takeoff 46.34567'], lat: [4634567], lon: [770000] });
});

it('indexes the named launches with region, altitude and English name, and the towns near them', () => {
  const swiss = ['Valais', 'CH', 'Wallis'] as const;
  expect(siteIndex({ schema_version: '2', generated_utc: '', sites: [
    site('takeoff', 46.12345, 7.5, { altitude_m: 1234 }),
    site('takeoff', 46.5555, 6.0001, { name: null }),
    site('towing', 46.12301, -120.5, { altitude_m: -32768 }),
    site('landing', 46.0003, 6.0001),
    site('takeoff', 46.0006, 6.0001, { source: 'openstreetmap', tags: { ele: '905', 'name:en': 'Takeoff' } })
  ] }, (_, lon) => lon > 0 ? swiss : null, [{ name: 'Sion', lat: 46.23, lon: 7.36 }, { name: 'Far Town', lat: 40, lon: 7.36 }])).toEqual({
    regions: [swiss],
    places: { name: ['Sion'], lat: [4623000], lon: [736000], rg: [0] },
    pge: { name: ['towing 46.12301', 'takeoff 46.12345'], lat: [4612301, 44], lon: [-12050000, 12800000], rg: [-1, 0], alt: [0, 1230] },
    osm: { name: ['takeoff 46.0006'], lat: [4600060], lon: [600010], rg: [0], alt: [910], en: ['Takeoff'] }
  });
});

it('finds the division holding a point, the nearest one for a point just offshore, and the UK country', () => {
  const square = (west: number, south: number) => ({ type: 'Polygon', coordinates: [[[west, south], [west + 1, south], [west + 1, south + 1], [west, south + 1], [west, south]]] });
  const find = regionFinder([
    { properties: { name: 'Wallis', name_en: 'Valais', iso_a2: 'CH' }, geometry: square(7, 46) },
    { properties: { name: 'Cumbria', name_en: 'Cumbria', iso_a2: 'GB', geonunit: 'England' }, geometry: square(-3, 54) },
    { properties: { name: 'Nowhere', iso_a2: '-1', iso_3166_2: 'XK-01' }, geometry: square(20, 42) }
  ]);
  expect(find(46.5, 7.5)).toEqual(['Wallis', 'CH', 'Valais']);
  expect(find(46.9, 8.2)).toEqual(['Wallis', 'CH', 'Valais']);
  expect(find(46.5, 9.2)).toBeNull();
  expect(find(54.5, -2.5)).toEqual(['England', 'GB']);
  expect(find(42.5, 20.5)).toEqual(['Nowhere', 'XK']);
});

it('rejects other collection schemas', () => {
  expect(() => siteTiles({ schema_version: '1', generated_utc: '', sites: [] })).toThrow(/schema 2/);
});
