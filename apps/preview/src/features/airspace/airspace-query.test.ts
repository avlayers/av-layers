import { describe, expect, it, vi } from 'vitest';
import { build, tiles, type OpenAipAirspace } from '../../../../../scripts/airspace';
import { airspaceSamples } from '../route/route-profile';
import { cumulativeM } from '../route/route-model';
import { airspaceAlong, airspaceAt } from './airspace-query';

const served = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock('./airspace-tiles', () => ({ airspaceTile: async (x: number, y: number) => served.get(`${x}/${y}`)?.slice().buffer ?? null }));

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

  it('lists the airspace over a point lowest first, flight levels on pressure, holes left out', async () => {
    expect(await airspaceAt(45.93, 6.1)).toEqual([
      { tag: 'CTR ANNECY D SFC–4000ft', nogo: false, floor: null, ceiling: { m: 1219.2 } },
      { tag: 'TMA ANNECY C FL65', nogo: false, floor: { m: expect.closeTo(1400, 0), fl: 65 }, ceiling: { m: expect.closeTo(4110, 0), fl: 115 } }
    ]);
    expect((await airspaceAt(45.9, 6.1)).map(zone => zone.tag)).toEqual(['TMA ANNECY C FL65']);
    expect(await airspaceAt(45.9, 6.4)).toEqual([
      { tag: 'R 99 500ft AGL', nogo: true, floor: { m: 152.4, agl: true }, ceiling: { m: 304.8, agl: true } }
    ]);
    expect(await airspaceAt(40, 6.1)).toEqual([]);
  });

  it('splits a route into stretches reaching halfway to the next sample, AGL limits on the stretch ground', async () => {
    const samples = [6.05, 6.25, 6.4, 6.42, 6.6].map((lon, i) => ({ atM: i * 1000, lat: 45.9, lon, groundM: 400 + i * 100 }));
    expect((await airspaceAlong(samples)).map(({ tag, fromM, toM, floorM, ceilingM }) => [tag, fromM, toM, floorM && Math.round(floorM), ceilingM && Math.round(ceilingM)])).toEqual([
      ['CTR ANNECY D SFC–4000ft', 0, 500, null, 1219],
      ['TMA ANNECY C FL65', 0, 1500, 1400, 4110],
      ['R 99 500ft AGL', 1500, 3500, 752, 1005]
    ]);
  });

  it('finds a zone smaller than the route ground step, edges within the read step, and leaves an AGL ceiling over unknown ground open', async () => {
    const points = [{ lat: 45.7, lon: 6.5 }, { lat: 45.7, lon: 6.7 }], cumulative = cumulativeM(points), groundAt = [0, 7800, 15_600];
    const samples = airspaceSamples({ points, cumulative, groundAt, ground: new Float32Array([500, NaN, 500]) });
    expect(samples.length).toBeGreaterThan(150);
    const [p7] = await airspaceAlong(samples);
    expect(p7).toMatchObject({ tag: 'P 7 SFC–3000ft', nogo: true, floorM: null, ceilingM: expect.closeTo(914.4, 3) });
    // Within a read step, plus the tile's grid (~30 m here) on each edge.
    expect(Math.abs(p7!.toM - p7!.fromM - 600)).toBeLessThan(samples[1]!.atM + 60);
    const [r99] = await airspaceAlong([6.38, 6.4, 6.42].map((lon, i) => ({ atM: i * 1000, lat: 45.9, lon, groundM: NaN })));
    expect(r99).toMatchObject({ floorM: 152.4, ceilingM: null });
  });
});
