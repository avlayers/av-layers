/** Airspace across the date line: world-copy alignment without mutating cached tiles, failure handling, and bounded fetches. */
import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import { describe, expect, it } from 'vitest';
import { boxOf, isUnder, routeLine, WORLD, xy, zoneOnGround } from '@av/pilot';
import { until } from '../../../test/until.ts';
import { blank, lackOf, ready, valueOf } from '../../reading.ts';
import { RequestCache } from '../requests.ts';
import { createAirspace } from './index.ts';
import { SIDE } from './tile.ts';

const square = (w: number, s: number, e: number, n: number): number[][] => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
  [w, s]
];
const prohibited = (id: string, w: number, s: number, e: number, n: number) => ({
  type: 'Feature' as const,
  properties: { id, k: 'nogo', c: '', n: id, s: `P ${id}`, f: '0 ft GND', t: '5000 ft MSL', lo: 0, r: 4000 },
  geometry: { type: 'Polygon' as const, coordinates: [square(w, s, e, n)] }
});

const LAT = 65.9;
const TY = Math.floor(xy(LAT, 179.9)[1] / SIDE);
const EAST_COLS = [0, 67, 68, 127] as const;

function buildServer(failCol?: () => number | null) {
  const vt = new GeoJSONVT(
    {
      type: 'FeatureCollection',
      features: [
        /* Prohibited zone strictly on the far side of ±180° (in tile x = 0) */
        prohibited('far-prohibited', -179.95, LAT - 0.05, -179.85, LAT + 0.05),
        /* Prohibited zone on the +179.9° side (in tile x = 127) */
        prohibited('near-prohibited', 179.85, LAT - 0.05, 179.95, LAT + 0.05),
        /* Equal-length control zones straddling the 11.25° tile border (tiles 67 & 68) */
        prohibited('ctrl-west', 11.1, LAT - 0.05, 11.2, LAT + 0.05),
        prohibited('ctrl-east', 11.3, LAT - 0.05, 11.4, LAT + 0.05)
      ]
    } as never,
    { maxZoom: 7, indexMaxZoom: 7, indexMaxPoints: 0, tolerance: 1, extent: 8192, buffer: 64 }
  );
  const coords = EAST_COLS.filter(col => vt.getTile(7, col, TY)?.features.length).map(col => col * 128 + TY);
  const asked: string[] = [];
  const fetchImpl = (async (url: string | URL | Request): Promise<Response> => {
    const text = String(url);
    asked.push(text);
    if (text.endsWith('tiles.json')) return Response.json(coords);
    const [x, y] = (/7\/(\d+)\/(\d+)\.pbf/.exec(text) ?? []).slice(1).map(Number);
    if (x !== undefined && failCol?.() === x) return new Response('down', { status: 503 });
    const tile = x === undefined ? null : vt.getTile(7, x, y!);
    return tile
      ? new Response(fromGeojsonVt({ area: tile } as never, { version: 2, extent: 8192 }).slice().buffer as ArrayBuffer)
      : new Response(null, { status: 404 });
  }) as typeof fetch;
  return { asked, fetchImpl };
}

describe('airspace across the date line', () => {
  const east = routeLine([
    { lat: LAT, lon: 179.9 },
    { lat: LAT, lon: -179.9 }
  ]);
  const west = routeLine([
    { lat: LAT, lon: -179.9 },
    { lat: LAT, lon: 179.9 }
  ]);
  const control = routeLine([
    { lat: LAT, lon: 11.15 },
    { lat: LAT, lon: 11.35 }
  ]);

  it('detects a prohibited zone on the far side in both directions without mutating cached tiles, with bounded fetches', async () => {
    const { asked, fetchImpl } = buildServer();
    const over = createAirspace({ requests: new RequestCache(), base: '', release: 'r1', fetchImpl });

    const eastBox = boxOf(east, 60);
    over(eastBox);
    const eastZones = await until(() => {
      const reading = over(eastBox);
      expect(lackOf(reading)).toBeNull();
      return valueOf(reading)!;
    });
    const pbfCount = (urls: readonly string[]) => urls.filter(u => u.endsWith('.pbf')).length;
    const crossingFetches = pbfCount(asked);

    const farEast = eastZones.find(({ name }) => name === 'far-prohibited')!;
    expect(farEast).toBeDefined();
    expect(isUnder(farEast, east[1]!)).toBe(true);
    expect(zoneOnGround(east[1]!, 500, eastZones)?.name).toBe('far-prohibited');
    /* Shifted into world copy +1 (> WORLD), not left at x ≈ 102 */
    expect(farEast.rings[0]![0]![0]).toBeGreaterThan(WORLD);

    /* Reading the base world copy at -179.9° reuses cached tile 0 without re-fetching or mutating the +1 copy */
    const baseAt = xy(LAT, -179.9);
    const baseBox = boxOf([baseAt], 60);
    const baseReading = over(baseBox);
    expect(lackOf(baseReading)).toBeNull();
    expect(pbfCount(asked)).toBe(crossingFetches);
    const baseZones = valueOf(baseReading)!;
    expect(baseZones).not.toBe(eastZones);
    const farBase = baseZones.find(({ name }) => name === 'far-prohibited')!;
    expect(isUnder(farBase, baseAt)).toBe(true);
    expect(farBase.rings[0]![0]![0]).toBeLessThan(SIDE);
    /* Previously returned +1 copy was not mutated */
    expect(isUnder(farEast, east[1]!)).toBe(true);
    expect(farEast.rings[0]![0]![0]).toBeGreaterThan(WORLD);

    /* Westbound crossing (-179.9 -> +179.9) shifts tile 127 into world copy -1 (< 0) without extra fetches */
    const westBox = boxOf(west, 60);
    const westZones = valueOf(over(westBox))!;
    expect(lackOf(over(westBox))).toBeNull();
    expect(pbfCount(asked)).toBe(crossingFetches);
    const nearWest = westZones.find(({ name }) => name === 'near-prohibited')!;
    expect(isUnder(nearWest, west[1]!)).toBe(true);
    expect(zoneOnGround(west[1]!, 500, westZones)?.name).toBe('near-prohibited');
    expect(nearWest.rings[0]![0]![0]).toBeLessThan(0);

    /* Tile fetch count matches the equal-length control route at the same latitude */
    const beforeCtrl = pbfCount(asked);
    const ctrlBox = boxOf(control, 60);
    over(ctrlBox);
    await until(() => expect(lackOf(over(ctrlBox))).toBeNull());
    const ctrlFetches = pbfCount(asked) - beforeCtrl;
    expect(crossingFetches).toBe(ctrlFetches);
  });

  it('reports incomplete coverage when the far-side airspace tile fails, then recovers on retry', async () => {
    let down: number | null = 0;
    const { fetchImpl } = buildServer(() => down);
    const requests = new RequestCache();
    const over = createAirspace({ requests, base: '', release: 'r1', fetchImpl });

    const eastBox = boxOf(east, 60);
    over(eastBox);
    const partial = await until(() => {
      const reading = over(eastBox);
      expect(reading).toMatchObject({ state: 'ready', rest: blank('failed') });
      return valueOf(reading)!;
    });
    expect(zoneOnGround(east[1]!, 500, partial)).toBeNull();

    down = null;
    requests.retry();
    const full = await until(() => {
      const reading = over(eastBox);
      expect(reading).toEqual(ready(valueOf(reading)));
      return valueOf(reading)!;
    });
    expect(zoneOnGround(east[1]!, 500, full)?.name).toBe('far-prohibited');
  });
});
