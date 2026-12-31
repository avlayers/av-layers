import { describe, expect, it, vi } from 'vitest';
import { build, tiles, type OpenAipAirspace } from '../../../../../scripts/airspace';
import { cumulativeM } from '@av/client/route/model';
import { boxText, tagText, airspaceAlong, airspaceAt, nearbyAirspaceDistanceM } from './airspace-query';
import { airspaceSlice } from './airspace-slice';

const { served, failing } = vi.hoisted(() => ({ served: new Map<string, Uint8Array>(), failing: new Set<string>() }));
vi.mock('./airspace-tiles', () => ({
  airspaceTile: async (x: number, y: number) => { if (failing.has(`${x}/${y}`)) throw new Error('offline'); return served.get(`${x}/${y}`)?.slice().buffer ?? null; },
  resetAirspacePresence: () => undefined
}));

const FT = (value: number, datum = 1) => ({ value, unit: 1, referenceDatum: datum });
const FL = (value: number) => ({ value, unit: 6, referenceDatum: 2 });

function record(overrides: Partial<OpenAipAirspace> = {}): OpenAipAirspace {
  return { _id: 'a1', name: 'ANNECY CTR', country: 'FR', type: 4, icaoClass: 3, lowerLimit: FT(0, 0), upperLimit: FT(4000), ...overrides };
}

/** A square `km` on a side centred on (lon, lat). */
function square(lon: number, lat: number, km: number) {
  const dy = km / 2 / 111.195, dx = dy / Math.cos(lat * Math.PI / 180);
  return { type: 'Polygon' as const, coordinates: [[[lon - dx, lat - dy], [lon + dx, lat - dy], [lon + dx, lat + dy], [lon - dx, lat + dy], [lon - dx, lat - dy]] as [number, number][]] };
}

describe('airspace query', () => {
  // A CTR from the ground with a hole cut over the launch, a TMA FL65–FL115 over it, and an AGL R area beside it.
  const ctr = square(6.1, 45.9, 20), hole = square(6.1, 45.9, 2);
  const result = build([
    { record: record(), geometry: { type: 'Polygon', coordinates: [ctr.coordinates[0]!, [...hole.coordinates[0]!].reverse()] } },
    { record: record({ _id: 't1', type: 7, icaoClass: 2, name: 'ANNECY TMA', lowerLimit: FL(65), upperLimit: FL(115) }), geometry: square(6.1, 45.9, 30) },
    { record: record({ _id: 'r1', type: 1, icaoClass: 8, name: 'R 99', lowerLimit: FT(500, 0), upperLimit: FT(1000, 0) }), geometry: square(6.4, 45.9, 6) },
    { record: record({ _id: 'p1', type: 3, icaoClass: 8, name: 'P 7', upperLimit: FT(3000) }), geometry: square(6.6, 45.7, 0.6) }
  ]);
  for (const [key, bytes] of tiles(result.areas, result.labels)) served.set(key, bytes);

  it('reads both zero datums as surface while preserving the flight level', async () => {
    const source = build([0, 1].map(referenceDatum => ({
      record: record({ _id: String(referenceDatum), lowerLimit: { value: 0, unit: 0, referenceDatum }, upperLimit: FL(95) }),
      geometry: square(32, 45, 5)
    })));
    for (const [key, bytes] of tiles(source.areas, source.labels)) served.set(key, bytes);
    const zones = await airspaceAt(45, 32);
    expect(zones).toHaveLength(2);
    for (const zone of zones) expect(zone).toMatchObject({ floor: null, ceiling: { fl: 95, m: expect.closeTo(3451.248, 5) } });
  });

  it('keeps both class G equipment codes through tile encoding without inferring from names', async () => {
    const source = build([5, 6, 20].map(type => ({
      record: record({ _id: `t${type}`, type, icaoClass: 6, name: 'TEST' }), geometry: square(12, 45, 5)
    })));
    for (const [key, bytes] of tiles(source.areas, source.labels)) served.set(key, bytes);
    const here = await airspaceAt(45, 12);
    expect(here.map(zone => zone.equipment).sort()).toEqual(['RMZ', 'TMZ', undefined]);
    expect(here.every(zone => zone.cls === 'G')).toBe(true);
  });

  it('reconciles legacy NZ CFZ and MBZ features in already-published tiles', async () => {
    // Non-NZ country bypasses build-time reconciliation to produce legacy tile features (`k: 'ctl'`, `c: 'B'`/`'A'`).
    const legacy = build([
      { record: record({ _id: 'nz-cfz', country: 'XX', type: 0, icaoClass: 1, name: 'NZC776 QUEENSTOWN CFZ', lowerLimit: FT(0, 0), upperLimit: FT(6500) }), geometry: square(168.439, -44.721, 20) },
      { record: record({ _id: 'nz-cta', country: 'XX', type: 0, icaoClass: 2, name: 'NZA742 QUEENSTOWN CTA', lowerLimit: FT(6500), upperLimit: FT(9500) }), geometry: square(168.439, -44.721, 20) },
      { record: record({ _id: 'nz-mbz', country: 'XX', type: 0, icaoClass: 0, name: 'NZB978 WANAKA MBZ', lowerLimit: FT(0, 0), upperLimit: FT(4500) }), geometry: square(169.25, -44.72, 20) }
    ]);
    for (const [key, bytes] of tiles(legacy.areas, legacy.labels)) served.set(key, bytes);
    // Lovers Leap: legacy NZC776 CFZ is dropped, leaving only NZA742 CTA C.
    expect(await airspaceAt(-44.721, 168.439)).toEqual([
      { tag: 'NZA742 QUEENSTOWN CTA C 6500ft', name: 'NZA742 QUEENSTOWN CTA', kind: 'ctl', cls: 'C', floor: { m: expect.closeTo(1981.2, 3), text: '6500' }, ceiling: { m: expect.closeTo(2895.6, 3), text: '9500' } }
    ]);
    // Legacy NZB978 MBZ is reclassified to Class G RMZ.
    expect(await airspaceAt(-44.72, 169.25)).toEqual([
      { tag: 'RMZ NZB978 WANAKA MBZ G SFC–4500ft', name: 'NZB978 WANAKA MBZ', kind: 'radio', cls: 'G', equipment: 'RMZ', floor: null, ceiling: { m: expect.closeTo(1371.6, 3), text: '4500' } }
    ]);
  });

  it('lists the airspace over a point lowest first, flight levels on pressure, holes left out', async () => {
    expect(await airspaceAt(45.93, 6.1)).toEqual([
      { tag: 'CTR ANNECY D SFC–4000ft', name: 'ANNECY CTR', kind: 'ctl', cls: 'D', floor: null, ceiling: { m: 1219.2, text: '4000' } },
      { tag: 'TMA ANNECY C FL65', name: 'ANNECY TMA', kind: 'ctl', cls: 'C', floor: { m: expect.closeTo(1400, 0), fl: 65, text: 'FL65' }, ceiling: { m: expect.closeTo(4110, 0), fl: 115, text: 'FL115' } }
    ]);
    expect((await airspaceAt(45.9, 6.1)).map(zone => zone.tag)).toEqual(['TMA ANNECY C FL65']);
    expect(await airspaceAt(45.9, 6.4)).toEqual([
      { tag: 'R 99 500ft AGL', name: 'R 99', kind: 'nogo', cls: '', floor: { m: 152.4, agl: true, text: '500 AGL' }, ceiling: { m: 304.8, agl: true, text: '1000 AGL' } }
    ]);
    expect(await airspaceAt(40, 6.1)).toEqual([]);
  });

  const read = (points: { lat: number; lon: number }[], ground: number[], low?: number[]) => {
    const cumulative = cumulativeM(points), length = cumulative.at(-1)!;
    return airspaceAlong({ points, cumulative }, { groundAt: ground.map((_, i) => length * i / (ground.length - 1)), ground: new Float32Array(ground), ...low ? { groundLow: new Float32Array(low) } : {} });
  };
  const along = async (points: { lat: number; lon: number }[], ground: number[]) => (await read(points, ground)).zones;
  const rounded = (list: Awaited<ReturnType<typeof along>>) => list.map(({ tag, fromM, toM, floorM, ceilingM }) =>
    [tag, Math.round(fromM / 100) / 10, Math.round(toM / 100) / 10, floorM && Math.round(floorM), ceilingM && Math.round(ceilingM)]);

  it('reads a route every ~100 m into stretches, AGL limits over the ground in reach of each, open over unknown ground', async () => {
    // 6.05 → 6.45 along 45.9: CTR (with its hole), TMA, then the R area; a 1,500 m peak stands between two ground samples in it.
    const ground = Array.from({ length: 41 }, (_, i) => i === 36 ? 1500 : 500);
    const zones = await along([{ lat: 45.9, lon: 6.05 }, { lat: 45.9, lon: 6.45 }], ground);
    expect(rounded(zones)).toEqual([
      ['CTR ANNECY D SFC–4000ft', 0, 2.8, null, 1219],
      ['TMA ANNECY C FL65', 0, 18.8, 1400, 4110],
      ['CTR ANNECY D SFC–4000ft', 4.8, 13.8, null, 1219],
      ['R 99 500ft AGL', 24.1, 30.1, 652, 1805]
    ]);
    expect(zones.map(zone => zone.flFloor ?? false)).toEqual([false, true, false, false]);
    const [r99] = await along([{ lat: 45.9, lon: 6.38 }, { lat: 45.9, lon: 6.42 }], [NaN, NaN]);
    expect(r99).toMatchObject({ floorM: null, ceilingM: null, boxed: false });
  });

  it('withholds AGL projections across terrain gaps while keeping the published limits and tile coverage', async () => {
    const agl = (value: number) => ({ value, unit: 0, referenceDatum: 0 });
    const source = build([{ record: record({ lowerLimit: agl(150), upperLimit: agl(500) }), geometry: square(-81, 45, 5) }]);
    for (const [key, bytes] of tiles(source.areas, source.labels)) served.set(key, bytes);
    const route = [{ lat: 45, lon: -81 }, { lat: 45, lon: -80.99 }];
    const gap = await read(route, [900, NaN, NaN, 900]);
    expect(gap.unknown).toEqual([]);
    expect(gap.zones).toMatchObject([{ tag: expect.stringContaining('150m AGL–500m AGL'), floorM: null, ceilingM: null, boxed: false }]);
    expect(await along(route, [900, 2100, 1500, 900])).toMatchObject([{ floorM: 1050, ceilingM: 2600, boxed: true }]);
    const fixed = [{ lat: 45.9, lon: 6.05 }, { lat: 45.9, lon: 6.07 }];
    expect(await along(fixed, [900, NaN, NaN, 900])).toEqual(await along(fixed, [900, 2100, 1500, 900]));
  });

  it('counts AGL floors from the lowest ground and ceilings from the highest', async () => {
    const { zones: [r99] } = await read([{ lat: 45.9, lon: 6.38 }, { lat: 45.9, lon: 6.42 }], [900, 900], [300, 300]);
    expect(r99).toMatchObject({ floorM: expect.closeTo(452.4, 3), ceilingM: expect.closeTo(1204.8, 3) });
  });

  it('keeps the equipment label when only one AGL boundary has terrain', async () => {
    const source = build([{ record: record({ type: 5, icaoClass: 6, lowerLimit: FT(500, 0), upperLimit: FT(1000, 0) }), geometry: square(-71, 45, 5) }]);
    for (const [key, bytes] of tiles(source.areas, source.labels)) served.set(key, bytes);
    const route = [{ lat: 45, lon: -71 }, { lat: 45, lon: -70.99 }];
    const low = await read(route, [900, 900], [NaN, NaN]);
    expect(low.zones[0]).toMatchObject({ equipment: 'TMZ', terrainMissing: true, floorM: null, ceilingM: expect.closeTo(1204.8, 3) });
    const high = await read(route, [NaN, NaN], [300, 300]);
    expect(high.zones[0]).toMatchObject({ equipment: 'TMZ', terrainMissing: true, floorM: expect.closeTo(452.4, 3), ceilingM: null });
  });

  it('marks the stretch of a tile that failed unknown, keeps the zones of the tiles that loaded, and never joins across it', async () => {
    // 5.6 → 6.2 E along 45.9 crosses the z7 tile edge at 5.625 E; the western tile fails.
    try {
      failing.add('65/45');
      const { zones, unknown } = await read([{ lat: 45.9, lon: 5.6 }, { lat: 45.9, lon: 6.2 }], [500, 500]);
      expect(unknown).toHaveLength(1);
      expect(unknown[0]![0]).toBe(0);
      expect(unknown[0]![1]).toBeCloseTo(1945, -2);
      expect(zones.map(zone => zone.tag)).toEqual(['TMA ANNECY C FL65', 'CTR ANNECY D SFC–4000ft', 'CTR ANNECY D SFC–4000ft']);
    } finally { failing.clear(); }
    expect((await read([{ lat: 45.9, lon: 5.6 }, { lat: 45.9, lon: 6.2 }], [500, 500])).unknown).toEqual([]);
  });

  it('keeps the stretches a join bridges, so the cursor in the gap finds nothing', async () => {
    const weave = Array.from({ length: 12 }, (_, i) => ({ lat: 45.88 + i * 0.0036, lon: i % 2 ? 6.364 : 6.360 }));
    const [r99] = (await along(weave, [500, 500])).filter(zone => zone.tag.startsWith('R 99'));
    expect(r99!.spans!.length).toBeGreaterThan(1);
    // Each span ends where the next read's starts only across a gap of at least a read step.
    r99!.spans!.slice(1).forEach(([from], i) => expect(from - r99!.spans![i]![1]).toBeGreaterThan(90));
    expect([r99!.spans![0]![0], r99!.spans!.at(-1)![1]]).toEqual([r99!.fromM, r99!.toM]);
  });

  it('finds a zone smaller than the ground step, edges within a read step, and joins a route weaving along an edge', async () => {
    const [p7, ...rest] = await along([{ lat: 45.7, lon: 6.5 }, { lat: 45.7, lon: 6.7 }], [500, 500, 500]);
    expect(rest).toEqual([]);
    expect(p7).toMatchObject({ tag: 'P 7 SFC–3000ft', kind: 'nogo', boxed: true, floorM: null, ceilingM: expect.closeTo(914.4, 3) });
    // Within a read step, plus the tile's grid (~30 m here) on each edge.
    expect(Math.abs(p7!.toM - p7!.fromM - 600)).toBeLessThan(160);
    // In and out of the R area's west edge (6.3613), under 500 m out each time: one stretch.
    const weave = Array.from({ length: 12 }, (_, i) => ({ lat: 45.88 + i * 0.0036, lon: i % 2 ? 6.364 : 6.360 }));
    expect((await along(weave, [500, 500])).filter(zone => zone.tag.startsWith('R 99'))).toHaveLength(1);
  });

  it('finds a zone the route only clips between two reads', async () => {
    // Strips of restricted airspace 70 m wide running north–south at 10° E, crossed by legs read every 99 m, none of
    // whose reads fall inside a strip: under the old reads alone they were missed.
    const lat = 44.9, kx = 111_195 * Math.cos(lat * Math.PI / 180), strip = (id: string, fromM: number, toM: number) => ({
      record: record({ _id: id, type: 1, icaoClass: 8, name: `R ${id}`, country: 'IT' }),
      geometry: { type: 'Polygon' as const, coordinates: [[[10 + fromM / kx, lat - 0.03], [10 + toM / kx, lat - 0.03], [10 + toM / kx, lat + 0.03], [10 + fromM / kx, lat + 0.03], [10 + fromM / kx, lat - 0.03]]] as [number, number][][] }
    });
    const thin = build([strip('s1', 115, 185), strip('s2', 1700, 1770), strip('s3', 1795, 1865)]);
    for (const [key, bytes] of tiles(thin.areas, thin.labels)) served.set(key, bytes);
    const leg = (toM: number) => [{ lat, lon: 10 }, { lat, lon: 10 + toM / kx }];
    const [s1, ...rest] = await along(leg(990), [500, 500]);
    expect(rest).toEqual([]);
    expect(s1).toMatchObject({ tag: 'R s1 SFC–4000ft', kind: 'nogo', boxed: true, floorM: null });
    // The span between the two reads either side of it.
    expect([Math.round(s1!.fromM), Math.round(s1!.toM)]).toEqual([99, 198]);
    const both = await along(leg(1980), [500, 500]);
    expect(both.map(zone => zone.tag.slice(0, 4))).toEqual(['R s1', 'R s2', 'R s3']);
    // A leg that ends short of the first strip finds nothing.
    expect(await along(leg(99), [500, 500])).toEqual([]);
  });

  it('finds a zone clipped at a turnpoint or a corner between reads, and nothing for a route inside a hole', async () => {
    // Each case in a z7 tile of its own: the query caches tiles.
    const box = (id: string, lon: number, lat: number, km: number, hole?: number) => {
      const outer = square(lon, lat, km).coordinates[0]!;
      return { record: record({ _id: id, type: 1, icaoClass: 8, name: `R ${id}`, country: 'XX' }), geometry: { type: 'Polygon' as const, coordinates: hole ? [outer, [...square(lon, lat, hole).coordinates[0]!].reverse()] : [outer] } };
    };
    const result = build([box('h1', 20, 45, 1), box('c1', 30, 45, 1), box('o1', 40, 45, 4.1, 4)]);
    for (const [key, bytes] of tiles(result.areas, result.labels)) served.set(key, bytes);
    const kx = (lat: number) => 111_195 * Math.cos(lat * Math.PI / 180), east = (lon: number, lat: number, m: number) => lon + m / kx(lat);
    // A hairpin whose turnpoint is 35 m inside the west edge of a 1 km box; whatever the read phase, it is found.
    const edge = east(20, 45, -500);
    for (const lead of [0, 20, 40, 60, 80]) {
      const turn = { lat: 45.0005, lon: east(edge, 45, 35) }, start = { lat: 45, lon: east(edge, 45, -500 - lead) };
      const found = await along([start, turn, { lat: 45.001, lon: start.lon }], [500, 500]);
      expect(found.map(zone => zone.tag.slice(0, 4))).toEqual(['R h1']);
    }
    // A leg that cuts the north-east corner of a 1 km box, x + y = −30 m from the corner (a 42 m chord, 21 m deep), at several
    // read phases.
    const corner = { lat: 45 + 0.5 / 111.195, lon: east(30, 45, 500) }, north = (m: number) => corner.lat + m / 111_195;
    for (const lead of [0, 20, 40, 60, 80]) {
      const diagonal = [{ lat: north(-500 - lead), lon: east(corner.lon, 45, 470 + lead) }, { lat: north(500), lon: east(corner.lon, 45, -530) }];
      expect((await along(diagonal, [500, 500])).map(zone => zone.tag.slice(0, 4))).toEqual(['R c1']);
    }
    // A ring 50 m wide around a 4 km hole: a route inside the hole finds nothing; one crossing the ring between reads
    // finds the zone at every read phase.
    expect(await along([{ lat: 45, lon: east(40, 45, -1000) }, { lat: 45, lon: east(40, 45, 1000) }], [500, 500])).toEqual([]);
    for (const lead of [0, 20, 40, 60, 80]) {
      expect((await along([{ lat: 45, lon: east(40, 45, lead) }, { lat: 45, lon: east(40, 45, 3000) }], [500, 500])).map(zone => zone.tag.slice(0, 4))).toEqual(['R o1']);
    }
  });

  it('detects lateral proximity within 5 km for ctl/nogo/danger and ignores radio/notice', async () => {
    // Use fresh z7 tiles (lon 15° / 16°) not cached by earlier tests.
    const lat = 46.2, kx = 111_195 * Math.cos(lat * Math.PI / 180);
    const east = (lon: number, m: number) => lon + m / kx;
    const prox = build([
      { record: record({ _id: 'prox-ctl', type: 4, icaoClass: 3, name: 'GENEVA CTR' }), geometry: square(east(15.5, 4_000), lat, 4) }, // west edge at +2 km
      { record: record({ _id: 'prox-rmz', type: 6, icaoClass: 6, name: 'LOCAL RMZ' }), geometry: square(east(16.0, 2_000), lat, 2) },  // west edge at +1 km (radio)
      { record: record({ _id: 'prox-matz', type: 14, icaoClass: 6, name: 'LOCAL MATZ' }), geometry: square(east(16.0, 2_000), lat, 2) } // west edge at +1 km (notice)
    ]);
    for (const [key, bytes] of tiles(prox.areas, prox.labels)) served.set(key, bytes);

    // 2 km west of the CTR edge -> within 5 km.
    const dNear = await nearbyAirspaceDistanceM(lat, 15.5, 5_000);
    expect(dNear).not.toBeNull();
    expect(dNear!).toBeGreaterThan(1_700);
    expect(dNear!).toBeLessThan(2_300);

    // 7 km west of the CTR edge -> outside 5 km.
    expect(await nearbyAirspaceDistanceM(lat, east(15.5, -5_000), 5_000)).toBeNull();

    // Inside the CTR -> 0 m.
    expect(await nearbyAirspaceDistanceM(lat, east(15.5, 4_000), 5_000)).toBe(0);

    // Near radio + notice only -> ignored by 5 km proximity check.
    expect(await nearbyAirspaceDistanceM(lat, 16.0, 5_000)).toBeNull();
  });

  it('returns undefined when a neighbouring tile fails with no zone in loaded tiles, and still returns the distance when a loaded tile has a zone within 5 km', async () => {
    const lat = 45.5, kx = 111_195 * Math.cos(lat * Math.PI / 180);
    const east = (lon: number, m: number) => lon + m / kx;
    // Exact z7 boundary between tiles x=75 and x=76 (fresh tiles, not cached by earlier tests).
    const borderLon = 360 * 76 / 128 - 180;
    const westPointLon = east(borderLon, -1_000); // in x=75, 1 km west of x=76
    const neighbourY = Math.floor((1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * 128);
    failing.add(`76/${neighbourY}`);
    try {
      // No zone in loaded tile x=75, neighbour x=76 failed -> unknown (undefined).
      expect(await nearbyAirspaceDistanceM(lat, westPointLon, 5_000)).toBeUndefined();

      // Fresh boundary between x=77 and x=78: loaded tile x=77 has a CTR 2 km west of the point while x=78 fails.
      const borderLon2 = 360 * 78 / 128 - 180;
      const pointLon2 = east(borderLon2, -1_000);
      const loaded = build([
        { record: record({ _id: 'prox-loaded', type: 4, icaoClass: 3, name: 'LOADED CTR' }), geometry: square(east(pointLon2, -3_000), lat, 2) } // east edge at -2 km
      ]);
      for (const [key, bytes] of tiles(loaded.areas, loaded.labels)) served.set(key, bytes);
      failing.add(`78/${neighbourY}`);
      const d = await nearbyAirspaceDistanceM(lat, pointLon2, 5_000);
      expect(d).toBeTypeOf('number');
      expect(d!).toBeGreaterThan(1_700);
      expect(d!).toBeLessThan(2_300);
    } finally {
      failing.clear();
    }
  });

  it('builds a directional cross-section slice including notice/radio/ctl/nogo, flight levels, AGL terrain, and compass footprints', async () => {
    // Use a fresh z7 tile (lon 25°) not cached by earlier tests.
    const lat = 45.2, kx = 111_195 * Math.cos(lat * Math.PI / 180);
    const east = (lon: number, m: number) => lon + m / kx;
    const sliceBuild = build([
      { record: record({ _id: 's-tma', type: 7, icaoClass: 2, name: 'CHAMBERY TMA', lowerLimit: FL(65), upperLimit: FL(115) }), geometry: square(25.0, lat, 30) },
      { record: record({ _id: 's-matz', type: 14, icaoClass: 6, name: 'BASE MATZ', lowerLimit: FT(0, 0), upperLimit: FT(3000) }), geometry: square(east(25.0, 8_000), lat, 6) },
      { record: record({ _id: 's-rmz', type: 6, icaoClass: 6, name: 'VALLEY RMZ', lowerLimit: FT(0, 0), upperLimit: FT(2500) }), geometry: square(east(25.0, -6_000), lat, 4) },
      { record: record({ _id: 's-r', type: 1, icaoClass: 8, name: 'R 42', lowerLimit: FT(500, 0), upperLimit: FT(1500, 0) }), geometry: square(east(25.0, 12_000), lat, 4) }
    ]);
    for (const [key, bytes] of tiles(sliceBuild.areas, sliceBuild.labels)) served.set(key, bytes);

    const groundM = new Float32Array(161).fill(800);
    const levels = [
      { pressureHpa: 1000, heightM: 120 },
      { pressureHpa: 800, heightM: 1950 },
      { pressureHpa: 700, heightM: 3050 },
      { pressureHpa: 600, heightM: 4300 }
    ];
    const data = await airspaceSlice({ lat, lon: 25.0, azimuthDeg: 90, radiusM: 20_000, groundM, levels });
    expect(data.tileFailed).toBe(false);
    expect(data.shelves.map(s => s.kind)).toEqual(['notice', 'radio', 'ctl', 'nogo']);

    const tma = data.shelves.find(s => s.id === 's-tma')!;
    expect(tma.lateralDistM).toBe(0);
    expect(tma.cls).toBe('C');
    expect(tma.limitsText).toBe('FL65–FL115');
    // FL65 (~797 hPa) resolved via pressure levels (~1980 m), not conservative floorLowM (~1400 m).
    expect(tma.floorM!).toBeGreaterThan(1900);
    expect(tma.floorM!).toBeLessThan(2100);

    const matz = data.shelves.find(s => s.id === 's-matz')!;
    expect(matz.kind).toBe('notice');
    expect(matz.lateralDistM).toBeGreaterThan(4_500);
    expect(matz.lateralDistM).toBeLessThan(5_500);

    const rmz = data.shelves.find(s => s.id === 's-rmz')!;
    expect(rmz.equipment).toBe('RMZ');
    expect(rmz.fromM).toBeLessThan(0);

    const r42 = data.shelves.find(s => s.id === 's-r')!;
    // 500 ft AGL + 800 m ground = 952.4 m; 1500 ft AGL + 800 m = 1257.2 m.
    expect(r42.floorM!).toBeCloseTo(952.4, 0);
    expect(r42.ceilingM!).toBeCloseTo(1257.2, 0);

    // Top-down footprints populated for the mini compass ring.
    expect(data.footprints.map(f => f.id).sort()).toEqual(['s-matz', 's-r', 's-rmz', 's-tma']);

    // Rotating to N–S (0°) misses the east/west off-axis zones (s-matz, s-rmz, s-r) and keeps only overhead TMA.
    const ns = await airspaceSlice({ lat, lon: 25.0, azimuthDeg: 0, radiusM: 20_000, groundM, levels });
    expect(ns.shelves.map(s => s.id)).toEqual(['s-tma']);
  });

  it('marks AGL shelves terrainMissing when any DEM sample under them is NaN, never bridges holes, and wraps across ±180°', async () => {
    const lat = 45.2, kx = 111_195 * Math.cos(lat * Math.PI / 180);
    const east = (lon: number, m: number) => lon + m / kx;
    // 1. Partial DEM gap (single NaN under R 42 at +12 km, index ~128): AGL floor & ceiling must be withheld (null, terrainMissing: true).
    const partialGround = new Float32Array(161).fill(800);
    partialGround[128] = NaN;
    const partial = await airspaceSlice({ lat, lon: 25.0, azimuthDeg: 90, radiusM: 20_000, groundM: partialGround });
    const r42 = partial.shelves.find(s => s.id === 's-r')!;
    expect(r42.terrainMissing).toBe(true);
    expect(r42.floorM).toBeNull();
    expect(r42.ceilingM).toBeNull();

    // 2. Launch inside a 400 m hole in a CTR (fresh z7 tile lon 35°): must NOT bridge across 0 into lateralDistM: 0.
    const ctrOuter = square(35.0, lat, 16).coordinates[0]!;
    const ctrHole = [...square(35.0, lat, 0.4).coordinates[0]!].reverse();
    const holeBuild = build([
      { record: record({ _id: 'h-ctr', type: 4, icaoClass: 3, name: 'HOLE CTR' }), geometry: { type: 'Polygon', coordinates: [ctrOuter, ctrHole] } }
    ]);
    for (const [key, bytes] of tiles(holeBuild.areas, holeBuild.labels)) served.set(key, bytes);
    const holeSlice = await airspaceSlice({ lat, lon: 35.0, azimuthDeg: 90, radiusM: 20_000, groundM: new Float32Array(161).fill(500) });
    const hShelves = holeSlice.shelves.filter(s => s.id === 'h-ctr');
    expect(hShelves).toHaveLength(2);
    expect(hShelves.every(s => s.lateralDistM > 0)).toBe(true);

    // 3. Antimeridian wrap: slice centered at (-16.5, 179.95) looking E crosses ±180° into lon -179.95.
    const antiLat = -16.5;
    const antiBuild = build([
      { record: record({ _id: 'anti-ctr', type: 4, icaoClass: 3, name: 'FIJI CTR' }), geometry: square(-179.95, antiLat, 6) }
    ]);
    for (const [key, bytes] of tiles(antiBuild.areas, antiBuild.labels)) served.set(key, bytes);
    const antiSlice = await airspaceSlice({ lat: antiLat, lon: 179.95, azimuthDeg: 90, radiusM: 20_000, groundM: new Float32Array(161).fill(100) });
    const antiShelf = antiSlice.shelves.find(s => s.id === 'anti-ctr');
    expect(antiShelf).toBeDefined();
    expect(antiShelf!.fromM).toBeGreaterThan(0);
    // Avoid unused warning for east helper
    expect(east(25.0, 0)).toBe(25.0);
  });
});

describe('chart text', () => {
  it('writes a chart box\'s limits with feet bare', () => {
    expect(boxText({ v: 4000, u: 'ft', d: 'MSL' })).toBe('4000');
    expect(boxText({ v: 1000, u: 'ft', d: 'GND' })).toBe('1000 AGL');
    expect(boxText({ v: 600, u: 'm', d: 'MSL' })).toBe('600m');
    expect(boxText({ v: 125, u: 'FL', d: 'STD' })).toBe('FL125');
    expect(boxText({ v: 0, u: 'ft', d: 'GND' })).toBe('SFC');
  });

  it('tags short name, class and floor', () => {
    expect(tagText('CTR ANNECY', 'D', { v: 0, u: 'ft', d: 'GND' }, { v: 4000, u: 'ft', d: 'MSL' })).toBe('CTR ANNECY D SFC–4000ft');
    expect(tagText('R 99', '', { v: 500, u: 'ft', d: 'GND' }, { v: 1000, u: 'ft', d: 'GND' })).toBe('R 99 500ft AGL');
  });
});
