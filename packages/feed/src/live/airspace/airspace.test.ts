import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import { describe, expect, it } from 'vitest';
import { boxAround, boxOf, inRing, isUnder, latLon, limitsOver, xy, zoneOnGround, type Box, type Pos } from '@av/pilot';
import { until } from '../../../test/until.ts';
import type { Airspace } from '../../feed.ts';
import { blank, lackOf, LOADING, ready, valueOf } from '../../reading.ts';
import { RequestCache } from '../requests.ts';
import { createAirspace } from './index.ts';
import { boundOf, SIDE } from './tile.ts';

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
      zone('across', { f: '' }, square(11.1, 47.2, 11.4, 47.3)),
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
    expect(across.floor).toEqual({ metres: 0, overGround: false });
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
    expect(boundOf('0 m GND')).toEqual({ metres: 0, overGround: true });
    expect(boundOf('0 m MSL')).toEqual({ metres: 0, overGround: false });
    expect(boundOf('UNL').metres).toBe(Infinity);
    expect(boundOf('95 FL STD')).toEqual({ metres: expect.closeTo(3451, 0) as number, overGround: false, level: 95 });
    expect(boundOf('1000 ft GND')).toEqual({ metres: 304.8, overGround: true });
    expect(boundOf('300 m MSL')).toEqual({ metres: 300, overGround: false });
  });
});

/** Central 60% rectangle and surface nogo polygon for z7 tile `(tx, ty)`. */
const centerRect = (tx: number, ty: number) => {
  const nw = latLon([(tx + 0.2) * SIDE, (ty + 0.2) * SIDE]);
  const se = latLon([(tx + 0.8) * SIDE, (ty + 0.8) * SIDE]);
  return square(nw.lon, se.lat, se.lon, nw.lat);
};
const centerNogo = (id: string, tx: number, ty: number) =>
  zone(id, { k: 'nogo', c: '', s: `P ${id}`, f: '0 ft GND', t: '5000 ft MSL', lo: 0 }, centerRect(tx, ty));
const tileCenter = (tx: number, ty: number): Pos => [(tx + 0.5) * SIDE, (ty + 0.5) * SIDE];
const tileBox = (w: number, n: number, e: number, s: number): Box => [w * SIDE, n * SIDE, e * SIDE, s * SIDE];
const namesOf = (zones: readonly Airspace[]) => zones.map(({ name }) => name).sort();
const readComplete = (over: ReturnType<typeof createAirspace>, box: Box): Promise<readonly Airspace[]> => {
  over(box);
  return until(() => {
    const reading = over(box);
    expect(lackOf(reading)).toBeNull();
    return valueOf(reading)!;
  });
};

function tileServer(features: ReturnType<typeof zone>[]) {
  const vt = new GeoJSONVT({ type: 'FeatureCollection', features } as never, {
    maxZoom: 7,
    indexMaxZoom: 7,
    indexMaxPoints: 0,
    tolerance: 1,
    extent: 8192,
    buffer: 64
  });
  const coords = [67, 68].flatMap(col =>
    [44, 45].filter(row => vt.getTile(7, col, row)?.features.length).map(row => col * 128 + row)
  );
  const asked: string[] = [];
  const serve = (url: string | URL | Request): Response => {
    const text = String(url);
    asked.push(text);
    if (text.endsWith('tiles.json')) return Response.json(coords);
    const [x, y] = (/7\/(\d+)\/(\d+)\.pbf/.exec(text) ?? []).slice(1).map(Number);
    const tile = x === undefined ? null : vt.getTile(7, x, y!);
    return tile
      ? new Response(fromGeojsonVt({ area: tile } as never, { version: 2, extent: 8192 }).slice().buffer as ArrayBuffer)
      : new Response(null, { status: 404 });
  };
  return { asked, serve };
}

it('never applies the old floor of one tile to the current part of the same zone', async () => {
  const across = square(10.8, 47.3, 11.9, 47.6);
  const now = tileServer([zone('same', { k: 'nogo' }, across)]);
  const before = tileServer([zone('same', { k: 'nogo', f: '9000 ft MSL', lo: 2700 }, across)]);
  const over = airspaceFrom(async url => {
    if (!String(url).includes('/67/')) return now.serve(url);
    const fallback = before.serve(url);
    fallback.headers.set('x-av-device', '1');
    return fallback;
  });
  const east = xy(47.45, 11.7);
  const west = xy(47.45, 11);
  const route = boxOf([west, east], 10);
  await until(() => {
    const reading = over(route);
    expect(reading).toMatchObject({ state: 'ready', rest: blank('offline') });
    const zones = valueOf(reading)!;
    expect(zoneOnGround(west, 1050, zones)).toBeNull();
    expect(zoneOnGround(east, 1050, zones)?.name).toBe('same');
  });
  expect(zoneOnGround(east, 1050, await readComplete(over, boxOf([east], 10)))?.name).toBe('same');
});

it.each(['index', 'tile', 'both'])('keeps a superseded %s partial until reconnect', async stale => {
  const now = tileServer([centerNogo('new ban', 68, 44)]);
  const before = tileServer(stale === 'index' ? [] : [zone('upper zone', { f: '9000 ft MSL' }, centerRect(68, 44))]);
  let online = false;
  const requests = new RequestCache();
  const over = airspaceFrom(async url => {
    if (online || (stale === 'tile' && String(url).endsWith('.json'))) return now.serve(url);
    const fallback = before.serve(url);
    fallback.headers.set('x-av-device', '1');
    return fallback;
  }, requests);
  const box = tileBox(68.1, 44.1, 68.9, 44.9);
  await until(() => {
    const reading = over(box);
    expect(reading).toMatchObject({ state: 'ready', rest: blank('offline') });
    expect(namesOf(valueOf(reading)!)).toEqual(stale === 'index' ? [] : ['upper zone']);
  });
  online = true;
  requests.retry();
  expect(lackOf(over(box))).not.toBeNull();
  const fresh = await readComplete(over, box);
  expect(zoneOnGround(tileCenter(68, 44), 500, fresh)?.name).toBe('new ban');
  expect(now.asked).toHaveLength(2);
  requests.dispose();
});

describe('airspace list cache tile identity', () => {
  const BOX_2X1 = tileBox(67.1, 44.1, 68.9, 44.9);
  const BOX_1X2 = tileBox(67.1, 44.1, 67.9, 45.9);
  const [NW, EAST, SOUTH] = [tileCenter(67, 44), tileCenter(68, 44), tileCenter(67, 45)];
  const nwFeatures = {
    absent: [] as ReturnType<typeof zone>[],
    empty: [zone('NZC999 Ignored CFZ', { c: 'B' }, centerRect(67, 44))],
    filled: [centerNogo('nw-nogo', 67, 44)]
  };
  const baseTiles = () => [
    centerNogo('nw-nogo', 67, 44),
    centerNogo('east-nogo', 68, 44),
    centerNogo('south-nogo', 67, 45)
  ];

  for (const nwState of ['absent', 'empty', 'filled'] as const) {
    for (const order of ['2x1-then-1x2', '1x2-then-2x1'] as const) {
      it(`keeps 2x1 and 1x2 views distinct (${order}, common tile ${nwState})`, async () => {
        const { asked, serve } = tileServer([
          ...nwFeatures[nwState],
          centerNogo('east-nogo', 68, 44),
          centerNogo('south-nogo', 67, 45)
        ]);
        const over = airspaceFrom(async url => serve(url));
        const expectedNw = nwState === 'filled' ? 'nw-nogo' : null;
        const east = {
          box: BOX_2X1,
          expected: nwState === 'filled' ? ['east-nogo', 'nw-nogo'] : ['east-nogo'],
          own: EAST,
          ownName: 'east-nogo',
          other: SOUTH
        };
        const south = {
          box: BOX_1X2,
          expected: nwState === 'filled' ? ['nw-nogo', 'south-nogo'] : ['south-nogo'],
          own: SOUTH,
          ownName: 'south-nogo',
          other: EAST
        };
        const [first, second] = order === '2x1-then-1x2' ? [east, south] : [south, east];

        const firstCold = await readComplete(over, first.box);
        expect(namesOf(firstCold)).toEqual(first.expected);
        expect(zoneOnGround(first.own, 500, firstCold)?.name).toBe(first.ownName);
        expect(zoneOnGround(first.other, 500, firstCold)).toBeNull();
        expect(zoneOnGround(NW, 500, firstCold)?.name ?? null).toBe(expectedNw);

        const afterFirst = asked.length;
        expect(valueOf(over(first.box))).toBe(firstCold);
        expect(asked).toHaveLength(afterFirst);

        const secondCold = await readComplete(over, second.box);
        expect(secondCold).not.toBe(firstCold);
        expect(namesOf(secondCold)).toEqual(second.expected);
        expect(zoneOnGround(second.own, 500, secondCold)?.name).toBe(second.ownName);
        expect(zoneOnGround(second.other, 500, secondCold)).toBeNull();
        expect(zoneOnGround(NW, 500, secondCold)?.name ?? null).toBe(expectedNw);

        const afterSecond = asked.length;
        expect(valueOf(over(second.box))).toBe(secondCold);
        expect(valueOf(over(first.box))).toBe(firstCold);
        expect(asked).toHaveLength(afterSecond);
      });
    }
  }

  it('preserves lack and list identity while a tile is delayed, then invalidates once complete', async () => {
    const { asked, serve } = tileServer(baseTiles());
    let releaseEast!: () => void;
    const eastGate = new Promise<void>(resolve => {
      releaseEast = resolve;
    });
    const over = airspaceFrom(async url => {
      if (String(url).includes('/68/44.pbf')) await eastGate;
      return serve(url);
    });

    over(BOX_2X1);
    const partial = await until(() => {
      const reading = over(BOX_2X1);
      expect(reading).toMatchObject({ state: 'ready', rest: LOADING });
      return valueOf(reading)!;
    });
    expect(namesOf(partial)).toEqual(['nw-nogo']);
    expect(zoneOnGround(EAST, 500, partial)).toBeNull();

    const beforeWarm = asked.length;
    expect(over(BOX_2X1)).toMatchObject({ state: 'ready', rest: LOADING });
    expect(valueOf(over(BOX_2X1))).toBe(partial);
    expect(asked).toHaveLength(beforeWarm);

    /* Reading the perpendicular 1x2 view while 2x1 is partial does not collide */
    const southList = await readComplete(over, BOX_1X2);
    expect(namesOf(southList)).toEqual(['nw-nogo', 'south-nogo']);
    expect(valueOf(over(BOX_2X1))).toBe(partial);

    releaseEast();
    const complete = await readComplete(over, BOX_2X1);
    expect(complete).not.toBe(partial);
    expect(namesOf(complete)).toEqual(['east-nogo', 'nw-nogo']);
    expect(zoneOnGround(EAST, 500, complete)?.name).toBe('east-nogo');
    expect(zoneOnGround(SOUTH, 500, complete)).toBeNull();

    const afterComplete = asked.length;
    expect(valueOf(over(BOX_2X1))).toBe(complete);
    expect(valueOf(over(BOX_1X2))).toBe(southList);
    expect(asked).toHaveLength(afterComplete);
  });

  it('preserves failed lack until retry succeeds, then invalidates and retains identity', async () => {
    const { asked, serve } = tileServer(baseTiles());
    let eastDown = true;
    const requests = new RequestCache();
    const over = airspaceFrom(async url => {
      if (eastDown && String(url).includes('/68/44.pbf')) {
        asked.push(String(url));
        return new Response('down', { status: 503 });
      }
      return serve(url);
    }, requests);

    over(BOX_2X1);
    const partial = await until(() => {
      const reading = over(BOX_2X1);
      expect(reading).toMatchObject({ state: 'ready', rest: blank('failed') });
      return valueOf(reading)!;
    });
    expect(namesOf(partial)).toEqual(['nw-nogo']);
    expect(zoneOnGround(EAST, 500, partial)).toBeNull();

    const beforeWarm = asked.length;
    expect(valueOf(over(BOX_2X1))).toBe(partial);
    expect(asked).toHaveLength(beforeWarm);

    const southList = await readComplete(over, BOX_1X2);
    expect(namesOf(southList)).toEqual(['nw-nogo', 'south-nogo']);
    expect(valueOf(over(BOX_2X1))).toBe(partial);

    eastDown = false;
    requests.retry();
    const retrying = over(BOX_2X1);
    expect(retrying).toMatchObject({ state: 'ready', rest: LOADING });
    expect(valueOf(retrying)).toBe(partial);

    const complete = await readComplete(over, BOX_2X1);
    expect(complete).not.toBe(partial);
    expect(namesOf(complete)).toEqual(['east-nogo', 'nw-nogo']);
    expect(zoneOnGround(EAST, 500, complete)?.name).toBe('east-nogo');
    expect(zoneOnGround(SOUTH, 500, complete)).toBeNull();

    const afterRetry = asked.length;
    expect(valueOf(over(BOX_2X1))).toBe(complete);
    expect(valueOf(over(BOX_1X2))).toBe(southList);
    expect(asked).toHaveLength(afterRetry);
  });

  it('returns exact tile selection for route and glide boxes after a wider map read', async () => {
    const { asked, serve } = tileServer([...baseTiles(), centerNogo('se-nogo', 68, 45)]);
    const over = airspaceFrom(async url => serve(url));

    const wideBox = tileBox(67.1, 44.1, 68.9, 45.9);
    const wideList = await readComplete(over, wideBox);
    expect(namesOf(wideList)).toEqual(['east-nogo', 'nw-nogo', 'se-nogo', 'south-nogo']);
    const afterWide = asked.length;

    const eastReading = over(boxOf([NW, EAST], 10));
    const southReading = over(boxOf([NW, SOUTH], 10));
    const glideReading = over(boxAround(SOUTH, 5000));
    expect([lackOf(eastReading), lackOf(southReading), lackOf(glideReading)]).toEqual([null, null, null]);
    expect(namesOf(valueOf(eastReading)!)).toEqual(['east-nogo', 'nw-nogo']);
    expect(namesOf(valueOf(southReading)!)).toEqual(['nw-nogo', 'south-nogo']);
    expect(namesOf(valueOf(glideReading)!)).toEqual(['south-nogo']);
    expect(zoneOnGround(SOUTH, 500, valueOf(glideReading)!)?.name).toBe('south-nogo');
    expect(zoneOnGround(EAST, 500, valueOf(southReading)!)).toBeNull();
    expect(zoneOnGround(SOUTH, 500, valueOf(eastReading)!)).toBeNull();

    expect(valueOf(over(wideBox))).toBe(wideList);
    expect(asked).toHaveLength(afterWide);
  });
});
