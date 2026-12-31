import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { useTempDirs } from '~tests/temp-dirs.js';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { find as exactZonesAt } from 'geo-tz/all';
import { FIT_OFF, leeSide, tailWind, launchFit } from '../apps/preview/src/features/sites/launch-fit';
import { decodeIndex, siteTileAt as tileKey, type SiteIndex as ClientSiteIndex } from '@av/client/sites';
import { SITE_TILES } from '@av/client/site-version';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { launchGround, launchTerrain, patchWindow } from './site-terrain';
import { formatSiteVersionModule, formatSiteZonesModule, launchWind, nextPriorSiteVersions, oDirection, regionFinder, repaired, sameYearOffsets, siteIndex, siteTiles, siteZoneOverrides, verifySiteZoneOverrides, writtenSectors } from './sites';

const temp = useTempDirs();

type Extra = Partial<{ source: string; source_id: string; country_code: string; name: string | null; roles: string[]; altitude_m: number; wind: Record<string, string | null>; tags: Record<string, unknown> }>;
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
  expect(tiles.get(tileKey(46, -120.5))).toEqual({ pge: { name: ['towing 46.12301'], lat: [4612301], lon: [-12050000], shut: [] } });
  const alps = tiles.get(tileKey(46, 7))!;
  expect(alps.pge!.name).toEqual(['toplanding 46.0001', '', 'takeoff 46.123', 'takeoff 46.12345']);
  expect(sum(alps.pge!.lat)).toEqual([46.0001, 46.5555, 46.123, 46.12345]);
  expect(sum(alps.pge!.lon)).toEqual([6.0001, 6.0001, 7.12, 7.5]);
  expect(alps.osm).toEqual({ name: ['takeoff 46.0006'], lat: [4600060], lon: [600010], shut: [] });
});

it('gives tiles wind directions and source ids as columns only where a row has one', () => {
  const tiles = siteTiles({ schema_version: '2', generated_utc: '', sites: [
    site('takeoff', 46.12345, 7.5, { source_id: '123', wind: { N: 'good', NE: 'possible', E: 'unsuitable', S: null } }),
    site('takeoff', 46.23456, 7.6, { wind: { N: 'unsuitable' } }),
    site('takeoff', 46.34567, 7.7, { source: 'openstreetmap', source_id: '99' })
  ] }).get(tileKey(46, 7))!;
  // NE is explicitly possible, so N good keeps NW excluded (Option B).
  expect(tiles.pge).toMatchObject({ wind: [2 | 1 << 2, 0], ref: [123, 0] });
  expect(tiles.osm).toEqual({ name: ['takeoff 46.34567'], lat: [4634567], lon: [770000], shut: [] });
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

const at = (...sectors: number[]) => sectors.reduce((mask, i) => mask | 1 << i, 0);
const levels = (code: number) => Array.from({ length: 8 }, (_, i) => code >> (2 * i) & 3);

it('reads OpenStreetMap written directions: points, words, O by language, degrees, clockwise arcs and all', () => {
  expect(writtenSectors('SW')).toBe(at(5));
  expect(writtenSectors('S;SW, w')).toBe(at(4, 5, 6));
  expect(writtenSectors('NNE')).toBe(at(0, 1));
  expect(writtenSectors('SO;south')).toBe(at(4));
  expect(writtenSectors('SO;south', 'E')).toBe(at(3, 4));
  expect(writtenSectors('O,SO', 'W')).toBe(at(5, 6));
  // A text that writes E or W says which way O points, whatever the country.
  expect(writtenSectors('N;NE;E;SE;S;SO;O;NO;', 'E')).toBe(255);
  expect(writtenSectors('E;O;')).toBe(at(2, 6));
  expect(writtenSectors('SW;SO')).toBe(at(3, 5));
  expect(writtenSectors('O.SO', 'W')).toBe(at(5, 6));
  expect(writtenSectors('210')).toBe(at(5));
  expect(writtenSectors('SE-SW')).toBe(at(3, 4, 5));
  // Compass ranges take the shorter way whichever end comes first; degree ranges run clockwise.
  expect(writtenSectors('S-SE')).toBe(at(3, 4));
  expect(writtenSectors('W-SW')).toBe(at(5, 6));
  expect(writtenSectors('NNE-N')).toBe(at(0, 1));
  expect(writtenSectors('290-20')).toBe(at(6, 7, 0));
  expect(writtenSectors('E-SE-S')).toBe(at(2, 3, 4));
  expect(writtenSectors('SW S SE')).toBe(at(3, 4, 5));
  expect(writtenSectors('S - SE')).toBe(at(3, 4));
  expect(writtenSectors('SW-SW')).toBe(at(5));
  expect(writtenSectors('0-360')).toBe(255);
  expect(writtenSectors('200-200')).toBe(at(4));
  expect(writtenSectors('N/A')).toBe(0);
  expect(writtenSectors('N–S')).toBe(writtenSectors('N-S'));
  expect(writtenSectors('180°-270°')).toBe(at(4, 5, 6));
  expect(writtenSectors('North-West; south east')).toBe(at(3, 7));
  expect(writtenSectors('315-45')).toBe(at(7, 0, 1));
  expect(writtenSectors('*')).toBe(255);
  expect(writtenSectors('J;WMW;N-;')).toBe(0);
  expect(writtenSectors(null)).toBe(0);
});

it('repairs names that were decoded as Windows-1252, and keeps all others', () => {
  expect(repaired('EdelweiÃŸspitze')).toBe('Edelweißspitze');
  expect(repaired('HohenpÃƒÆ’Ã‚Â¶lz')).toBe('Hohenpölz');
  expect(repaired('BartÃ„â€¦Ã…Â¼ek')).toBe('Bartążek');
  expect(repaired('DuonnavÃ\u00a0rri')).toBe('Duonnavàrri');
  expect(repaired("Rampa da Serra D'Ã¡gua")).toBe("Rampa da Serra D'água");
  expect(repaired('Ã…l- skianlegget')).toBe('Ål- skianlegget');
  expect(repaired('ELVANKÃ–Y - ETÄ°MESGUT')).toBe('ELVANKÖY - ETİMESGUT');
  expect(repaired('SpieÃƒÅ¸horn - Krunkelbach')).toBe('Spießhorn - Krunkelbach');
  // Correct names stay, also where their Windows-1252 bytes are not UTF-8, or the source lost a letter.
  for (const name of ['Görlitz', 'Edelweißspitze', 'Dune de HapriÃ', 'Мала Планина', '高尾山', 'Elfer', '', 'Doña Ana', 'Höchi', 'Ma?a Czantoria'])
    expect(repaired(name)).toBe(name);
});

it('retains the name, point and source id of a closed launch without a wind mark', () => {
  const name = 'Lower Ripley - CLOSED DO NOT FLY';
  const collection = { schema_version: '2', generated_utc: '', sites: [
    site('takeoff', 46.12345, 7.12345, { name, source_id: '123', wind: { N: 'good' } })
  ] };
  const tile = siteTiles(collection, () => ({ altitudeM: 700, wind: 2 })).get(tileKey(46, 7));
  const point = { name: [name], lat: [4612345], lon: [712345] };
  expect(tile?.pge).toEqual({ ...point, ref: [123], alt: [700], shut: [0] });
  expect(siteIndex(collection, () => null, []).pge).toMatchObject(point);
});

it('withholds sourced and terrain sectors for denied access, retired takeoffs and closure titles', () => {
  for (const source of [
    { tags: { access: 'no' } }, { tags: { status: 'inactive' } }, { tags: { disused: 'yes' } },
    { tags: { 'disused:free_flying:site': 'takeoff' } }, { tags: { abandoned: 'yes' } },
    { tags: { 'abandoned:leisure': 'pitch' } }, { name: 'Abington (Site Closed!)' },
    { name: 'Mynydd Llangorse [closed]' }, { name: 'Sola, Vigdel. Er stengt for all flyving' }
  ]) {
    for (const wind of [undefined, { N: 'good' }, { direction: 'S' }]) {
      expect(launchWind({ ...source, wind }, { altitudeM: 100, wind: 2 })).toEqual({ code: 0, estimated: false });
    }
  }
});

it('withholds sourced and terrain sectors for paragliding-excluded titles and tags while keeping the site inspectable', () => {
  for (const source of [
    { name: 'Fort Funston (no PG)' },
    { name: 'Yosemite (Glacier point) (no PG)' },
    { name: 'Ridge (no-PG)' },
    { name: 'Cliff Launch (no paragliding)' },
    { name: 'Ridge Launch (HG only)' },
    { name: 'Ridge Launch (HG-only)' },
    { name: 'Ridge Launch (hang-gliding only)' },
    { name: 'Ridge Launch (PG prohibited)' },
    { tags: { paragliding: 'no' } },
    { tags: { ' Paragliding ': ' NO ' } },
    { tags: { 'free_flying:paragliding': 'false' } },
    { tags: { 'sport:paragliding': '0' } },
    { tags: { 'paragliding:takeoff': 'prohibited' } },
    { tags: { sport: 'hang_gliding' } }
  ]) {
    for (const wind of [undefined, { N: 'good' }, { direction: 'S' }]) {
      expect(launchWind({ ...source, wind }, { altitudeM: 100, wind: 2 })).toEqual({ code: 0, estimated: false });
    }
  }
  const name = 'Yosemite (Glacier point) (no PG)';
  const collection = { schema_version: '2', generated_utc: '', sites: [
    site('takeoff', 37.7308, -119.5736, { name, source_id: '18706', wind: { N: 'good' }, tags: { paragliding: 'no' } })
  ] };
  const tile = siteTiles(collection, () => ({ altitudeM: 2190, wind: 2 })).get(tileKey(37.7308, -119.5736));
  const point = { name: [name], lat: [3773080], lon: [-11957360] };
  expect(tile?.pge).toEqual({ ...point, ref: [18706], alt: [2190], shut: [0] });
  expect(siteIndex(collection, () => null, []).pge).toMatchObject(point);
});

it('keeps wind at sites with unrelated restrictions or mixed hang-gliding and paragliding tags', () => {
  for (const name of ['Closeburn', 'Cow Close',
    'Geiranger (om Dalsnibba er stengt)', 'Bunyola Do Not Land']) {
    expect(launchWind({ name, tags: { access: 'private', 'disused:highway': 'path', paragliding: 'yes' }, wind: { N: 'possible' } }, undefined).code).toBe(1);
  }
  for (const tags of [
    { sport: 'hang_gliding;paragliding' },
    { sport: 'hang_gliding; free_flying' },
    { sport: 'hang_gliding', paragliding: 'yes' }
  ]) {
    expect(launchWind({ name: 'Mixed Ridge', tags, wind: { N: 'possible' } }, undefined).code).toBe(1);
  }
});

it('keeps structured landing metadata out of launch decisions', () => {
  const tags = { landing: { sport: 'hang_gliding', ele: '110', access: 'no' } };
  const collection = { schema_version: '2', generated_utc: '', sites: [
    site('takeoff', 46.12345, 7.5, { tags, wind: { N: 'possible' } }),
    site('takeoff', 46.23456, 7.6, { tags: { ...tags, ele: [1600], 'name:en': {}, 'free_flying:orientation': ['N'] } }),
    site('takeoff', 46.34567, 7.7, { tags: { ...tags, ' Paragliding ': ' NO ' }, wind: { S: 'good' } }),
    site('takeoff', 46.45678, 7.8, { tags: { ...tags, access: 'no' } })
  ] };
  const terrain = () => ({ altitudeM: 1234, wind: 2 << 8 });
  expect(siteTiles(collection, terrain).get(tileKey(46, 7))!.pge).toMatchObject({
    wind: [1, 1 << 6 | 2 << 8 | 1 << 10, 0, 0], est: [0, 1, 0, 0], shut: [2, 3]
  });
  expect(siteIndex(collection, () => null, [], 40, terrain).pge!.alt).toEqual([1230, 1230, 1230, 1230]);
  expect(launchWind({ tags: { ...tags, sport: 'hang_gliding' } }, terrain()).code).toBe(0);
  expect(launchWind({ tags: { ...tags, paragliding: false } }, terrain()).code).toBe(0);
  expect(launchWind({ tags: { ...tags, 'free_flying:orientation': 'E' } }, terrain())).toEqual({ code: 1 << 2 | 2 << 4 | 1 << 6, estimated: false });
});

it('withholds sourced and estimated directions on malformed launch restrictions', () => {
  for (const tags of [{ access: false }, { status: ['inactive'] }, { disused: true }, { abandoned: true }, { 'disused:sport': false }]) {
    for (const wind of [{ N: 'good' }, null]) {
      expect(launchWind({ tags, wind }, { altitudeM: 700, wind: 2 })).toEqual({ code: 0, estimated: false });
    }
  }
});

it('skips widening when a source table names possible sectors, keeps widening otherwise, and prefers table over written then terrain', () => {
  const terrain = { altitudeM: 900, wind: 2 << 8 };
  const mixed = launchWind({ wind: { W: 'good', NW: 'unsuitable', SW: 'unsuitable', S: 'possible' } }, terrain);
  expect(levels(mixed.code)).toEqual([0, 0, 0, 0, 1, 0, 2, 0]);
  expect(mixed.estimated).toBe(false);
  // Regression for #608: NW stays excluded (0) for cross-fit/leeSide and tailWind.
  const nw = { mps: 20 / 3.6, fromDeg: 315 };
  expect(leeSide({ wind: mixed.code, windEstimated: mixed.estimated }, nw)).toBe(true);
  expect(tailWind({ wind: mixed.code, windEstimated: mixed.estimated }, nw)).toBe(true);
  expect(launchFit({ wind: mixed.code, ...(mixed.estimated ? { windEstimated: true } : {}) }, nw, nw, 0)).toBe(FIT_OFF);
  // A table with no possible sectors still widens good neighbours.
  expect(levels(launchWind({ wind: { W: 'good', NW: 'unsuitable' } }, terrain).code)).toEqual([0, 0, 0, 0, 0, 1, 2, 1]);
  expect(launchWind({ wind: { N: 'possible' } }, terrain)).toEqual({ code: 1, estimated: false });
  expect(launchWind({ wind: { direction: 'E-SE' }, tags: {} }, terrain)).toEqual({ code: 1 << 2 | 2 << 4 | 2 << 6 | 1 << 8, estimated: false });
  // The table outranks the source's own text.
  expect(launchWind({ wind: { S: 'good', direction: 'N;NE' } }, terrain)).toEqual({ code: 1 << 6 | 2 << 8 | 1 << 10, estimated: false });
  expect(launchWind({ tags: { 'free_flying:site_orientation': 'N;' } }, terrain)).toEqual({ code: 2 | 1 << 2 | 1 << 14, estimated: false });
  expect(launchWind({ wind: { N: 'unsuitable' } }, terrain)).toEqual({ code: 1 << 6 | 2 << 8 | 1 << 10, estimated: true });
  expect(launchWind({}, { altitudeM: 0, wind: 0 })).toEqual({ code: 0, estimated: false });
});

it('takes the terrain altitude and estimated directions where the source has none', () => {
  const terrain = { altitudeM: 1234, wind: 2 << 8 };
  const collection = { schema_version: '2', generated_utc: '', sites: [site('takeoff', 46.12345, 7.5), site('takeoff', 46.23456, 7.6, { altitude_m: 0 }), site('takeoff', 46.34567, 7.7, { altitude_m: 850 })] };
  const terrainAt = (lat: number) => lat < 46.3 ? terrain : undefined;
  expect(siteIndex(collection, () => null, [], 40, terrainAt).pge!.alt).toEqual([1230, 1230, 850]);
  expect(siteTiles(collection, terrainAt).get(tileKey(46, 7))!.pge).toMatchObject({ wind: [1 << 6 | 2 << 8 | 1 << 10, 1 << 6 | 2 << 8 | 1 << 10, 0], est: [1, 1, 0] });
});

it('replaces a source altitude that is a placeholder, far under the ground, or US feet; keeps corrections and heights above the pin', () => {
  const alt = (terrainM: number | undefined, ...sites: ReturnType<typeof site>[]) =>
    siteIndex({ schema_version: '2', generated_utc: '', sites }, () => null, [], 40, () => terrainM === undefined ? undefined : { altitudeM: terrainM, wind: 0 }).pge!.alt;
  // -1 is a placeholder; 120 m under the pin is a landing's height; 100 m under stays; above the pin stays (the pin is the likelier slip).
  expect(alt(1000, site('takeoff', 46.11111, 7.1, { altitude_m: -1 }), site('takeoff', 46.11111, 7.2, { altitude_m: 880 }),
    site('takeoff', 46.11111, 7.3, { altitude_m: 900 }), site('takeoff', 46.11111, 7.4, { altitude_m: 1700 }))).toEqual([1000, 1000, 900, 1700]);
  // A paramotor or tow field keeps its height: its pin is the likelier slip.
  expect(alt(1000, site('takeoff', 46.11111, 7.1, { altitude_m: 40, name: 'Tidligere Moe mikroflystripe' }), site('towing', 46.11111, 7.2, { altitude_m: 40 }))).toEqual([40, 40]);
  // Without terrain the source stands, and a pin at sea reads as no terrain.
  expect(alt(undefined, site('takeoff', 46.11111, 7.1, { altitude_m: 300 }))).toEqual([300]);
  expect(alt(0, site('takeoff', 46.11111, 7.1, { altitude_m: 300 }))).toEqual([300]);
  // A US height that is the ground's in feet; elsewhere, or not matching, it stays.
  expect(alt(745, site('takeoff', 46.11111, 7.1, { altitude_m: 2450, country_code: 'US' }), site('takeoff', 46.11111, 7.2, { altitude_m: 2450, country_code: 'CH' }),
    site('takeoff', 46.11111, 7.3, { altitude_m: 1700, country_code: 'US' }))).toEqual([750, 2450, 1700]);
  expect(alt(15, site('takeoff', 46.11111, 7.1, { altitude_m: 161, country_code: 'US' }))).toEqual([160]);
  // Mt Si: the source and the ground at its pin agree on 916 m; the launch is at 3,900 ft.
  expect(alt(926, site('takeoff', 47.5053, -121.744, { source_id: '14099', altitude_m: 916, country_code: 'US' }))).toEqual([1190]);
  // Once the source changes, it is read as any other.
  expect(alt(926, site('takeoff', 47.5053, -121.744, { source_id: '14099', altitude_m: 1185, country_code: 'US' }))).toEqual([1190]);
  expect(alt(926, site('takeoff', 47.5053, -121.744, { source_id: '14099', altitude_m: 700, country_code: 'US' }))).toEqual([930]);
});

it('reads O as east where launches write German, Dutch or Scandinavian, and as west in Romance countries', () => {
  expect(oDirection(['Bayern', 'DE'])).toBe('E');
  expect(oDirection(['Bozen', 'IT', 'Trentino-South Tyrol'])).toBe('E');
  expect(oDirection(['Bern', 'CH'])).toBe('E');
  expect(oDirection(['Vaud', 'CH'])).toBe('W');
  expect(oDirection(['Haute-Normandie', 'FR'])).toBe('W');
  expect(oDirection(['Antwerp', 'BE'])).toBe('E');
  expect(oDirection(['Namur', 'BE'])).toBe('W');
  expect(oDirection(['Otago', 'NZ'])).toBeUndefined();
  expect(oDirection(null)).toBeUndefined();
});

it('finds the sectors a launch faces from the fall of the ground around it', () => {
  // 30 m cells, ground falling 0.3 m per metre to the south and flat elsewhere: a south-facing slope.
  const size = 41, z = Array.from({ length: size * size }, (_, i) => 1000 - Math.max(0, Math.floor(i / size) - 20) * 9);
  const slope = { z, width: size, height: size, x: 20, y: 20, dxM: 30, dyM: 30 };
  expect(launchGround(slope)).toEqual({ altitudeM: 1000, wind: 2 << 8 });
  // A summit falls every way alike.
  const peak = { ...slope, z: Array.from({ length: size * size }, (_, i) => 1000 - Math.hypot(i % size - 20, Math.floor(i / size) - 20) * 9) };
  expect(launchGround(peak).wind).toBe(0xaaaa);
  expect(launchGround({ ...slope, z: new Array(size * size).fill(500) }).wind).toBe(0);
  // Ground cut off within 500 m, at a tile edge, gives no sectors.
  expect(launchGround({ ...slope, x: 10 })).toEqual({ altitudeM: 1000, wind: 0 });
  // A void read as ground would look like a 33 km cliff: no sectors beside one, no altitude on one.
  const voided = [...z]; voided[30 * size + 20] = -32767;
  expect(launchGround({ ...slope, z: voided, noData: -32767 })).toEqual({ altitudeM: 1000, wind: 0 });
  expect(launchGround({ ...slope, z: z.map((value, i) => i === 20 * size + 20 ? Number.NaN : value) })).toEqual({ altitudeM: 0, wind: 0 });
});

it('places a launch in the pixel window around it, counting pixels from their centres', () => {
  const grid = { west: 7, north: 47, dx: 1 / 3600, dy: -1 / 3600, width: 3601, height: 3601 };
  const centre = patchWindow(grid, 46.5, 7.5);
  expect(centre.box[2] - centre.box[0]).toBe(2 * Math.ceil(600 / centre.dxM) + 1);
  expect(centre.x).toBeCloseTo(Math.ceil(600 / centre.dxM));
  expect(centre.y).toBeCloseTo(Math.ceil(600 / centre.dyM));
  // 100 m inside the tile's west edge: the window stops at it, so the launch gets an altitude and no sectors.
  const edge = patchWindow(grid, 46.5, 7 + 100 / (111320 * Math.cos(46.5 * Math.PI / 180)));
  expect(edge.box[0]).toBe(0);
  expect(edge.x * edge.dxM).toBeCloseTo(100, 0);
  // Ground falling to the south: a south face in the open, nothing at the edge.
  const ground = (at: ReturnType<typeof patchWindow>) => {
    const width = at.box[2] - at.box[0], height = at.box[3] - at.box[1];
    return launchGround({ ...at, width, height, z: Array.from({ length: width * height }, (_, i) => 800 - Math.max(0, Math.floor(i / width) - at.y) * 9) });
  };
  expect(ground(centre)).toEqual({ altitudeM: 800, wind: 2 << 8 });
  expect(ground(edge)).toEqual({ altitudeM: 800, wind: 0 });
});

it('reads a written O by the region a launch is in', () => {
  const collection = { schema_version: '2', generated_utc: '', sites: [site('takeoff', 46.12345, 7.5, { wind: { direction: 'SO' } }), site('takeoff', 46.23456, 7.6, { wind: { direction: 'SO' } })] };
  const regionOf = (lat: number, lon: number) => lat < 46.2 && lon === 7.5 ? ['Bayern', 'DE'] as const : ['Rhône-Alpes', 'FR'] as const;
  expect(siteTiles(collection, undefined, regionOf).get(tileKey(46, 7))!.pge!.wind).toEqual([1 << 4 | 2 << 6 | 1 << 8, 1 << 8 | 2 << 10 | 1 << 12]);
});

it('reuses a terrain cache made with the same settings and drops one made with others', async () => {
  const dir = await temp.dir(), path = join(dir, 'cache.json'), ground = { altitudeM: 900, wind: 2 };
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
  try {
    await launchTerrain([], path);
    const { version } = JSON.parse(readFileSync(path, 'utf8')) as { version: string };
    writeFileSync(path, JSON.stringify({ version, points: { '46.10000,7.20000': ground } }));
    expect((await launchTerrain([{ lat: 46.1, lon: 7.2 }], path))(46.1, 7.2)).toEqual(ground);
    writeFileSync(path, JSON.stringify({ version: 'other', points: { '46.10000,7.20000': ground } }));
    expect((await launchTerrain([], path))(46.1, 7.2)).toBeUndefined();
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ version, points: {} });
    expect(existsSync(`${path}.tmp`)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

it('records the replaced catalogue version in prior versions without duplicates or self-references', () => {
  expect(nextPriorSiteVersions(['8b1e4c2e9207', '29e9e0ade4be'], '720f36c91a89', 'abcdef123456')).toEqual([
    '8b1e4c2e9207', '29e9e0ade4be', '720f36c91a89'
  ]);
  expect(nextPriorSiteVersions(['8b1e4c2e9207', '29e9e0ade4be'], '720f36c91a89', '720f36c91a89')).toEqual([
    '8b1e4c2e9207', '29e9e0ade4be'
  ]);
  expect(nextPriorSiteVersions(['8b1e4c2e9207', '29e9e0ade4be'], '720f36c91a89', '29e9e0ade4be')).toEqual([
    '8b1e4c2e9207', '720f36c91a89'
  ]);
  expect(formatSiteVersionModule('abcdef123456', '0'.repeat(64), ['8b1e4c2e9207', '720f36c91a89'])).toContain(
    "export const SITE_PRIOR_VERSIONS: readonly string[] = ['8b1e4c2e9207', '720f36c91a89'];"
  );
});

it('builds, formats and verifies border-launch time zone overrides', () => {
  const sample = [
    { name: 'Same offset', lat: 46.5, lon: 7.5 },
    { name: 'Border launch', lat: 40.1988, lon: 19.5727 }
  ];
  const exactAt = (lat: number) => lat < 45 ? ['Europe/Tirane'] : ['Europe/Zurich'];
  const baseAt = (lat: number) => lat < 45 ? 'Europe/Athens' : 'Europe/Berlin';
  const overrides = siteZoneOverrides(sample, exactAt, baseAt);
  expect(overrides).toEqual([{ lat: 40.2, lon: 19.57, timeZone: 'Europe/Tirane' }]);
  expect(() => verifySiteZoneOverrides(sample, overrides, exactAt, baseAt)).not.toThrow();
  expect(() => verifySiteZoneOverrides(sample, [], exactAt, baseAt)).toThrow(/Border launch/);
  const source = formatSiteZonesModule(overrides);
  expect(source).toContain('OpenStreetMap');
  expect(source).toContain('ODbL 1.0');
  expect(source).toContain('Europe/Tirane|');
});

it('resolves every listed launch to the UTC offset of geo-tz/all', () => {
  const indexPath = new URL(`../apps/preview/public/sites/${SITE_TILES.version}/index.json`, import.meta.url);
  const { sites } = decodeIndex(JSON.parse(readFileSync(indexPath, 'utf8')) as ClientSiteIndex);
  const mismatches: string[] = [];
  for (const site of sites) {
    const exact = exactZonesAt(site.lat, site.lon);
    if (!exact.length) continue;
    const resolved = resolveSiteTimeZone(site.lat, site.lon).timeZone;
    if (!exact.some(zone => sameYearOffsets(resolved, zone))) {
      mismatches.push(`${site.name} (${site.lat},${site.lon}): got ${resolved}, expected ${exact.join('|')}`);
    }
  }
  expect(mismatches).toEqual([]);
});
