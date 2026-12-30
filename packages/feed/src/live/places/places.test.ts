import { describe, expect, it, vi } from 'vitest';
import { SITE_TILES } from '@av/client/site-version';
import { bareSpot, isBare, WORLD, xy, type Box, type Relief } from '@av/pilot';
import { until } from '../../../test/until.ts';
import { blank, LOADING, ready, valueOf, type Reading } from '../../reading.ts';
import { hasMissingParts } from '../../retry.ts';
import { RequestCache } from '../requests.ts';
import { createFind } from './find.ts';
import { sitesFrom } from './squares.ts';
import { createPlaces } from './index.ts';

const ELFER = { lat: 47.0986, lon: 11.3243 };
const [ex, ey] = xy(ELFER.lat, ELFER.lon);
const here: Box = [ex - 200, ey - 200, ex + 200, ey + 200];
const deltas = (values: number[]): number[] =>
  values.map((v, i) => Math.round(v * 1e5) - (i ? Math.round(values[i - 1]! * 1e5) : 0));
const square = {
  pge: {
    name: ['Elfer', 'Kreuzjoch'],
    lat: deltas([47.0986, 47.1451]),
    lon: deltas([11.3243, 11.3078]),
    wind: [0b0000000000011001, 0],
    est: [0, 1],
    ref: [77, 0]
  }
};
const index = {
  regions: [['Tirol', 'AT']],
  pge: { ...square.pge, rg: [0, 0] },
  places: { name: ['Neustift im Stubaital'], lat: deltas([47.11]), lon: deltas([11.31]), rg: [0] }
};
const slope: Relief = { at: (_x, y) => 1800 + (y - ey) * 20 };
/** The same slope with a gap at the launches, from a failed height tile. */
const holed: Relief = { at: (x, y) => (Math.hypot(x - ex, y - ey) < 30 ? null : slope.at(x, y)) };
interface Outside {
  readonly relief?: (view: Box, cell: number) => Reading<Relief>;
  readonly file?: object;
  /** The response for a file that does not exist. */
  readonly other?: () => Response;
  readonly landAfter?: Promise<unknown>;
}
const page = (status: number) => (): Response =>
  new Response('<html>', { status, headers: { 'content-type': 'text/html' } });
function setUp({
  relief = () => ready(slope),
  file = square,
  other = page(200),
  landAfter = Promise.resolve()
}: Outside = {}) {
  const asked: string[] = [];
  const fetchImpl = (async (url: string | URL | Request) => {
    asked.push(String(url));
    if (String(url).endsWith('index.json')) return Response.json(index);
    return String(url).endsWith('/2198.json') ? Response.json(file) : other();
  }) as typeof fetch;
  return { asked, places: createPlaces({ requests: new RequestCache(), base: '', fetchImpl, relief, landAfter }) };
}

describe('listed launches', () => {
  it('have the terrain and their listed wind directions', async () => {
    const { places, asked } = setUp();
    expect(places.launches(here)).toBe(LOADING);
    const list = await until(() => {
      const value = valueOf(places.launches(here));
      expect(value).toHaveLength(2);
      return value!;
    });
    expect(list[0]).toMatchObject({
      name: 'Elfer',
      alt: 1800,
      sectors: [1, 2, 1, 0, 0, 0, 0, 0],
      guessed: false,
      page: 'https://www.paraglidingearth.com/?site=77'
    });
    expect(list[1]).toMatchObject({ name: 'Kreuzjoch', guessed: true });
    /* files from before the build stored closed launches */
    expect(list.map(({ closed }) => closed)).toEqual([false, null]);
    expect(asked).toContain(`/sites/${SITE_TILES.version}/2198.json`);
    expect(valueOf(places.launches(here))).toBe(list);
  });
  it('are closed or open as the files say', async () => {
    const { places } = setUp({ file: { pge: { ...square.pge, shut: [1] } } });
    places.launches(here);
    await until(() => {
      expect(valueOf(places.launches(here))?.map(({ closed }) => closed)).toEqual([false, true]);
    });
  });
  it('with a listed height need no terrain for their marks', async () => {
    const relief = vi.fn(() => LOADING);
    const { places } = setUp({ relief, file: { pge: { ...square.pge, wind: [25, 25], alt: [1790, 2100] } } });
    places.launches(here);
    await until(() => {
      expect(valueOf(places.launches(here))?.map(({ alt }) => alt)).toEqual([1790, 2100]);
    });
    expect(relief).not.toHaveBeenCalled();
  });
  it('without a listed height load the terrain around them, and without directions only in a near view', async () => {
    const relief = vi.fn(() => ready(slope));
    const { places } = setUp({ relief, file: { pge: { ...square.pge, wind: [25, 0], alt: [0, 2100] } } });
    const wide: Box = [ex - 360, ey - 200, ex + 360, ey + 200];
    const [high, listed] = await until(() => {
      const list = valueOf(places.launches(wide))!;
      expect(list.map(({ alt }) => alt)).toEqual([1800, 2100]);
      return list;
    });
    expect([high, listed].map(spot => [isBare(spot!), places.isLost(spot!)])).toEqual([
      [false, false],
      [true, true]
    ]);
    const [[[x0, , x1]]] = relief.mock.calls as unknown as [[Box]];
    expect([relief.mock.calls.length, x1 - x0 < 40]).toEqual([1, true]);
    expect(valueOf(places.launches(here))?.map(({ alt, sectors }) => [alt, sectors.length])).toEqual([
      [1800, 8],
      [2100, 8]
    ]);
    /* kept for the wide view */
    expect(valueOf(places.launches(wide))?.some(isBare)).toBe(false);
  });
  it('wait for the terrain until the first look is complete', async () => {
    const relief = vi.fn(() => ready(slope));
    let end = (): void => {};
    const landAfter = new Promise<void>(done => {
      end = done;
    });
    const { places } = setUp({ relief, landAfter });
    const [spot] = await until(() => {
      const list = valueOf(places.launches(here))!;
      expect(list).toHaveLength(2);
      return list;
    });
    expect([isBare(spot!), places.isLost(spot!), relief.mock.calls.length]).toEqual([true, false, 0]);
    /* an opened place does not wait */
    expect(valueOf(places.spot(ELFER))?.alt).toBe(1800);
    end();
    await landAfter;
    expect(valueOf(places.launches(here))?.some(isBare)).toBe(false);
  });
  it('at sea level appear once their terrain has loaded', async () => {
    let land: Reading<Relief> = LOADING;
    const { places } = setUp({ relief: () => land });
    await until(() => {
      expect(valueOf(places.launches(here))?.every(isBare)).toBe(true);
    });
    land = ready({ at: () => 0 });
    expect(valueOf(places.launches(here))?.map(spot => [spot.alt, isBare(spot)])).toEqual([
      [0, false],
      [0, false]
    ]);
  });
  it('are requested only for squares that have launches', () => {
    const { places, asked } = setUp();
    const [ox, oy] = xy(-40, -120);
    expect(places.launches([ox - 9, oy - 9, ox + 9, oy + 9])).toEqual(ready([]));
    expect(asked).toEqual([]);
  });
  it('are not loaded for a view that is too large', () => {
    expect(setUp().places.launches([0, 0, 200_000, 200_000])).toEqual(blank('outside'));
  });
  it('have only a name while their terrain is loading or missing', async () => {
    for (const ground of [LOADING, blank('failed')]) {
      const { places } = setUp({ relief: () => ground });
      places.launches(here);
      await until(() =>
        expect(valueOf(places.launches(here))?.map(spot => [spot.name, isBare(spot)])).toEqual([
          ['Elfer', true],
          ['Kreuzjoch', true]
        ])
      );
    }
  });
});
describe('launches on a slow connection', () => {
  it.each([
    ['a gateway that is down', page(502)],
    ['a server that has enough', () => new Response('Too many requests', { status: 429 })],
    ["the page of a hotel's network", page(200)]
  ])('are not taken for none by %s', async (_name, other) => {
    const { places } = setUp({ other });
    /* the square to the west has launches as well */
    const beside: Box = [ex - 500, ey - 20, ex - 400, ey + 20];
    const both: Box = [ex - 500, ey - 20, ex + 20, ey + 20];
    places.launches(beside);
    await until(() => {
      expect(places.launches(beside)).toEqual(blank('failed'));
      expect(places.launches(both)).toMatchObject({ state: 'ready', rest: blank('failed') });
    });
    expect(valueOf(places.launches(both))?.map(({ name }) => name)).toEqual(['Elfer']);
  });
  it('cancels discarded non-JSON and error response bodies', async () => {
    let cancelled = 0;
    const other = (): Response =>
      new Response(
        new ReadableStream<Uint8Array>({
          cancel() {
            cancelled++;
          }
        }),
        { status: 502, headers: { 'content-type': 'text/html' } }
      );
    const { places } = setUp({ other });
    const beside: Box = [ex - 500, ey - 20, ex - 400, ey + 20];
    places.launches(beside);
    await until(() => expect(places.launches(beside)).toEqual(blank('failed')));
    expect(cancelled).toBe(1);
  });
  it('are missing only where their terrain failed', async () => {
    const { places } = setUp({ relief: () => ready(holed, blank('failed')) });
    places.launches(here);
    const list = await until(() => {
      const value = valueOf(places.launches(here));
      expect(value).toHaveLength(2);
      return value!;
    });
    expect(list.filter(places.isLost).map(({ name }) => name)).toEqual(['Elfer']);
  });
  it('finds launches across ±180° from adjacent world copies without mutating cached rows', async () => {
    const fiji = { lat: -35.5, lon: 179.9 };
    const [fx, fy] = xy(fiji.lat, fiji.lon);
    const key = 63 * 64 + Math.floor(fy / (WORLD / 64));
    const file = {
      pge: { name: ['Fiji Ridge'], lat: deltas([fiji.lat]), lon: deltas([fiji.lon]), wind: [0b11], est: [0], ref: [1] }
    };
    const places = createPlaces({
      requests: new RequestCache(),
      base: '',
      relief: () => ready({ at: () => 500 }),
      landAfter: Promise.resolve(),
      fetchImpl: (async (url: string | URL | Request) =>
        String(url).endsWith(`/${key}.json`)
          ? Response.json(file)
          : new Response(null, { status: 404 })) as typeof fetch
    });
    const westBox: Box = [-300, fy - 200, 300, fy + 200];
    places.launches(westBox);
    const fromWest = await until(() => {
      const value = valueOf(places.launches(westBox));
      expect(value).toHaveLength(1);
      return value!;
    });
    expect(fromWest[0]!.name).toBe('Fiji Ridge');
    /* Cached Row.at stays canonical inside [0, WORLD) */
    expect(fromWest[0]!.at[0]).toBeCloseTo(fx, 4);
    /* Also visible from the east side straddling WORLD */
    const eastBox: Box = [WORLD - 300, fy - 200, WORLD + 300, fy + 200];
    expect(valueOf(places.launches(eastBox))?.map(({ name }) => name)).toEqual(['Fiji Ridge']);
  });
});
describe('any other place', () => {
  it('is assessed like a launch', () => {
    expect(valueOf(setUp().places.spot({ lat: 47.05, lon: 11.3 }))).toMatchObject({
      kind: 'pin',
      name: '',
      id: '47.05000,11.30000'
    });
  });
  it('has the height of the terrain, also if it is a saved place without one', () => {
    const saved = bareSpot({ ...ELFER, id: 'mine', name: 'Mine', area: '', kind: 'pin' });
    expect(valueOf(setUp().places.spot(saved, 'Mine'))).toMatchObject({ alt: 1800, guessed: true });
  });
  it('waits for its terrain, and is outside only if there is none', () => {
    const spotOver = (relief: Reading<Relief>) => setUp({ relief: () => relief }).places.spot(ELFER);
    expect(spotOver(LOADING)).toBe(LOADING);
    expect(spotOver(ready(holed, blank('failed')))).toEqual(blank('failed'));
    expect(spotOver(ready({ at: () => null }))).toEqual(blank('outside'));
  });
  it.each(['reconnect', 'dispose'])('tracks a missing search module until %s without reloading names', async action => {
    const requests = new RequestCache();
    const fetchIndex = vi.fn(async () => Response.json(index));
    const { search } = await import('./search.ts');
    const load = vi.fn(async () => search).mockRejectedValueOnce(new Error('offline'));
    const find = createFind(requests, sitesFrom('', fetchIndex), load);
    vi.useFakeTimers();
    try {
      expect(find('elf', ELFER)).toBe(LOADING);
      await vi.advanceTimersByTimeAsync(10);
      expect(hasMissingParts()).toBe(true);
      if (action === 'dispose') requests.dispose();
      await vi.advanceTimersByTimeAsync(2000);
      expect(hasMissingParts()).toBe(false);
      expect(load).toHaveBeenCalledTimes(action === 'dispose' ? 1 : 2);
      if (action === 'reconnect') expect(valueOf(find('elf', ELFER))?.[0]?.name).toBe('Elfer');
      expect(fetchIndex).toHaveBeenCalledTimes(1);
    } finally {
      requests.dispose();
      vi.useRealTimers();
    }
  });
  it('shares one index across searches while the first result is loading', async () => {
    const { places, asked } = setUp();
    expect(asked).toHaveLength(0);
    expect(places.find('elf', ELFER)).toBe(LOADING);
    expect(places.find('neus', ELFER)).toBe(LOADING);
    await until(() => expect(valueOf(places.find('neus', ELFER))?.[0]?.kind).toBe('town'));
    expect(valueOf(places.find('elf', ELFER))?.[0]?.name).toBe('Elfer');
    expect(asked).toEqual([expect.stringMatching(/index\.json$/)]);
  });
  it('is found by the start of its name, launches first', async () => {
    const { places } = setUp();
    const near = { lat: 47.1, lon: 11.3 };
    places.find('neus', near);
    await until(() =>
      expect(valueOf(places.find('neus', near))).toEqual([
        { kind: 'town', name: 'Neustift im Stubaital', area: 'Tirol', place: { lat: 47.11, lon: 11.31 } }
      ])
    );
    expect(valueOf(places.find('elf', near))?.map(({ kind, name }) => [kind, name])).toEqual([['launch', 'Elfer']]);
    /* inside of a word only if there is nothing better */
    expect(['e', 'zjoch'].map(text => valueOf(places.find(text, near))?.map(({ name }) => name))).toEqual([
      ['Elfer'],
      ['Kreuzjoch']
    ]);
    expect(valueOf(places.find(' ', { lat: 47.15, lon: 11.3 }))?.map(({ name }) => name)).toEqual([
      'Kreuzjoch',
      'Elfer'
    ]);
  });
});
