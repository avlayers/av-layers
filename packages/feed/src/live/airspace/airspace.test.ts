import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import { describe, expect, it } from 'vitest';
import { inRing, isUnder, limitsOver, xy, type Box } from '@av/pilot';
import { until } from '../../../test/until.ts';
import type { Airspace } from '../../feed.ts';
import { blank, ready, valueOf } from '../../reading.ts';
import { RequestCache } from '../requests.ts';
import { createAirspace } from './index.ts';
import { boundOf } from './tile.ts';

/* a zone across the border of two tiles (11.25° E), one with a hole, and one with a class of New Zealand */
const zone = (id: string, change: Record<string, string | number>, ...rings: number[][][]) => ({
  type: 'Feature' as const,
  properties: { id, k: 'ctl', c: 'D', n: id, s: id, f: '0 ft GND', t: '7000 ft MSL', lo: 0, r: 4000, ...change },
  geometry: { type: 'Polygon' as const, coordinates: rings }
});
const square = (w: number, s: number, e: number, n: number): number[][] => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
  [w, s]
];
const index = new GeoJSONVT(
  {
    type: 'FeatureCollection',
    features: [
      zone('across', {}, square(11.1, 47.2, 11.4, 47.3)),
      zone(
        'ring',
        { k: 'nogo', c: '', s: 'LF-R 45', t: '1000 ft GND' },
        square(11.5, 47.3, 11.9, 47.6),
        square(11.6, 47.4, 11.8, 47.5)
      ),
      zone('NZC123 Somewhere CFZ', { c: 'B' }, square(11.5, 47.0, 11.6, 47.1)),
      zone('NZB456 Elsewhere MBZ', { c: 'A' }, square(11.7, 47.0, 11.8, 47.1)),
      ...['P Schloss', 'EBD17', 'D Halltal', 'TMZ/RMZ Horta', 'Parkland'].map((s, i) =>
        zone(`area ${i}`, { k: i ? 'danger' : 'nogo', c: '', s }, square(11.9, 47.0 + i / 50, 11.95, 47.01 + i / 50))
      )
    ]
  } as never,
  { maxZoom: 7, indexMaxZoom: 7, indexMaxPoints: 0, tolerance: 1, extent: 8192, buffer: 64 }
);
const answer = async (url: string | URL | Request): Promise<Response> => {
  const [x, y] = (/7\/(\d+)\/(\d+)\.pbf/.exec(String(url)) ?? []).slice(1).map(Number);
  const tile = x === undefined ? null : index.getTile(7, x, y!);
  if (String(url).endsWith('tiles.json'))
    return Response.json(
      [67, 68].flatMap(col =>
        [44, 45].filter(row => index.getTile(7, col, row)?.features.length).map(row => col * 128 + row)
      )
    );
  return tile
    ? new Response(fromGeojsonVt({ area: tile } as never, { version: 2, extent: 8192 }).slice().buffer as ArrayBuffer)
    : new Response(null, { status: 404 });
};
const [x0, y0] = xy(47.7, 11);
const [x1, y1] = xy(46.95, 12);
const view: Box = [x0, y0, x1, y1];
const airspaceFrom = (fetchImpl: typeof answer, requests = new RequestCache()) =>
  createAirspace({ requests, base: '', release: 'r1', fetchImpl: fetchImpl as typeof fetch });
const read = async (): Promise<readonly Airspace[]> => {
  const over = airspaceFrom(answer);
  over(view);
  return until(() => {
    const list = valueOf(over(view));
    expect(list).not.toBeNull();
    expect(over(view)).toEqual(ready(list));
    return list!;
  });
};

describe('airspace from the tiles of the site', () => {
  it('joins the parts of an airspace, with borders only at its real edges', async () => {
    const across = (await read()).find(({ name }) => name === 'across')!;
    const inside = (lat: number, lon: number) => across.rings.filter(ring => inRing(xy(lat, lon), ring)).length;
    expect([
      inside(47.25, 11.2),
      inside(47.25, 11.25 - 1e-4),
      inside(47.25, 11.25 + 1e-4),
      inside(47.25, 11.35),
      inside(47.25, 11.45)
    ]).toEqual([1, 1, 1, 1, 0]);
    const seam = xy(47.25, 11.25)[0];
    for (const edge of across.edges!)
      edge
        .slice(1)
        .forEach((p, i) => expect(Math.abs(p[0] - seam) < 0.01 && Math.abs(edge[i]![0] - seam) < 0.01).toBe(false));
  });
  it('reports a tile that should have airspace but is empty', async () => {
    const empty = airspaceFrom(async url => (String(url).endsWith('.pbf') ? new Response(null) : answer(url)));
    await until(() => {
      expect(empty(view)).toEqual(blank('failed'));
    });
  });
  it('supports holes, heights and missing data', async () => {
    const ring = (await read()).find(({ name }) => name === 'ring')!;
    expect([isUnder(ring, xy(47.35, 11.7)), isUnder(ring, xy(47.45, 11.7))]).toEqual([true, false]);
    expect([ring.kind, ...limitsOver(ring, 1200).map(Math.round)]).toEqual(['nogo', 1200, 1505]);
    expect(ring.hours).toMatchObject({ state: 'blank', gap: 'airspace-hours' });
  });
  it('converts the classes of New Zealand', async () => {
    const list = await read();
    expect(list.some(({ name }) => name.startsWith('NZC'))).toBe(false);
    expect(list.find(({ name }) => name.startsWith('NZB'))).toMatchObject({ kind: 'radio', cls: 'G' });
  });
  it('has the code of an area without a class', async () => {
    const list = await read();
    const codes = ['ring', 0, 1, 2, 3, 4].map(id => list.find(({ name }) => name === id || name === `area ${id}`)!.cls);
    expect(codes).toEqual(['R', 'P', 'Q', 'Q', 'TMZ', '']);
  });
  it('is not empty for a build without airspace, or for a view that is too large', () => {
    const over = (release: string) =>
      createAirspace({ requests: new RequestCache(), base: '', release, fetchImpl: fetch });
    expect(over('')(view)).toMatchObject({ state: 'blank' });
    const wide = airspaceFrom(answer);
    const europe: Box = [...xy(60, -5), ...xy(40, 25)];
    wide(europe);
    return until(() => {
      expect(wide(europe)).toMatchObject({ state: 'blank', why: 'outside' });
    });
  });
  it('requests all tiles at once and shows the loaded ones', async () => {
    const asked: string[] = [];
    let isDown = true;
    const requests = new RequestCache();
    const over = airspaceFrom(async url => {
      asked.push(String(url));
      return isDown && String(url).includes('/67/') ? new Response('down', { status: 503 }) : answer(url);
    }, requests);
    over(view);
    await until(() => {
      expect(over(view)).toMatchObject({ state: 'ready', rest: blank('failed') });
    });
    /* first the list of tiles, then all three together */
    expect(asked).toHaveLength(4);
    expect(valueOf(over(view))?.map(({ name }) => name)).toContain('ring');
    isDown = false;
    requests.retry();
    await until(() => {
      const whole = over(view);
      expect(whole).toEqual(ready(valueOf(whole)));
    });
    const across = valueOf(over(view))!.find(({ name }) => name === 'across')!;
    expect(isUnder(across, xy(47.25, 11.2))).toBe(true);
  });
  it('cancels discarded non-OK response bodies', async () => {
    let cancelled = 0;
    const over = airspaceFrom(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              cancelled++;
            }
          }),
          { status: 503 }
        )
    );
    over(view);
    await until(() => expect(over(view)).toEqual(blank('failed')));
    expect(cancelled).toBe(1);
  });
  it('uses the reference of each limit, and the greatest height of a flight level', () => {
    expect(boundOf('UNL').metres).toBe(Infinity);
    expect(boundOf('95 FL STD')).toEqual({ metres: expect.closeTo(3451, 0) as number, overGround: false, level: 95 });
    expect(boundOf('1000 ft GND')).toEqual({ metres: 304.8, overGround: true });
    expect(boundOf('300 m MSL')).toEqual({ metres: 300, overGround: false });
  });
});
