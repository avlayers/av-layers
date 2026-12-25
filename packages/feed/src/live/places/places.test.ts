import { describe, expect, it, vi } from 'vitest';
import { SITE_TILES } from '@av/client/site-version';
import { isBare, xy, type Box, type Relief } from '@av/pilot';
import { blank, LOADING, ready, valueOf, type Reading } from '../../reading.ts';
import { Asks } from '../asks.ts';
import { createPlaces } from './index.ts';

const [ex, ey] = xy(47.0986, 11.3243);
const here: Box = [ex - 200, ey - 200, ex + 200, ey + 200];
const close: Box = [ex - 4, ey - 4, ex + 4, ey + 4];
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
function setUp(relief: (view: Box, cell: number) => Reading<Relief> = () => ready(slope), file: object = square) {
  const asked: string[] = [];
  const fetchImpl = (async (url: string | URL | Request) => {
    asked.push(String(url));
    if (String(url).endsWith('index.json')) return Response.json(index);
    if (String(url).endsWith('/2198.json')) return Response.json(file);
    return new Response('<html>', { headers: { 'content-type': 'text/html' } });
  }) as typeof fetch;
  return { asked, places: createPlaces({ asks: new Asks(), base: '', fetchImpl, relief }) };
}

describe('launches', () => {
  it('stand on the ground with the winds somebody listed', async () => {
    const { places, asked } = setUp();
    expect(places.launches(here)).toBe(LOADING);
    const list = await vi.waitFor(() => {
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
    /* these files are from before the build wrote down what is closed */
    expect(list.map(({ closed }) => closed)).toEqual([false, null]);
    expect(asked).toContain(`/sites/${SITE_TILES.version}/2198.json`);
    expect(valueOf(places.launches(here))).toBe(list);
  });
  it('are closed or open where the files say so', async () => {
    const { places } = setUp(undefined, { pge: { ...square.pge, shut: [1] } });
    places.launches(here);
    await vi.waitFor(() => {
      expect(valueOf(places.launches(here))?.map(({ closed }) => closed)).toEqual([false, true]);
    });
  });
  it('get an exact height once one of them is looked at closely', async () => {
    const { places } = setUp((_view, cell) => ready({ at: (x, y) => slope.at(x, y)! + (cell < 50 ? 37 : 0) }));
    places.launches(here);
    await vi.waitFor(() => expect(valueOf(places.launches(here))?.[0]?.alt).toBe(1800));
    expect(valueOf(places.launches(close))?.[0]?.alt).toBe(1835);
    expect(valueOf(places.launches(here))?.[0]?.alt).toBe(1835);
  });
  it('are never asked for where the list has none', () => {
    const { places, asked } = setUp();
    const [ox, oy] = xy(-40, -120);
    expect(places.launches([ox - 9, oy - 9, ox + 9, oy + 9])).toEqual(ready([]));
    expect(asked).toEqual([]);
  });
  it('are too many from far away', () => {
    expect(setUp().places.launches([0, 0, 200_000, 200_000])).toEqual(ready([]));
  });
  it('are only names until their ground is known, or when it never comes', async () => {
    for (const ground of [LOADING, blank('failed')]) {
      const { places } = setUp(() => ground);
      places.launches(here);
      await vi.waitFor(() =>
        expect(valueOf(places.launches(here))?.map(spot => [spot.name, isBare(spot)])).toEqual([
          ['Elfer', true],
          ['Kreuzjoch', true]
        ])
      );
    }
  });
});
describe('any other place', () => {
  it('is as good as a launch', () => {
    expect(valueOf(setUp().places.spot({ lat: 47.05, lon: 11.3 }))).toMatchObject({
      kind: 'pin',
      name: '',
      id: '47.05000,11.30000'
    });
  });
  it('is found by the beginning of its name, launches first', async () => {
    const { places } = setUp();
    const near = { lat: 47.1, lon: 11.3 };
    places.find('neus', near);
    await vi.waitFor(() =>
      expect(valueOf(places.find('neus', near))).toEqual([
        { kind: 'town', name: 'Neustift im Stubaital', area: 'Tirol', place: { lat: 47.11, lon: 11.31 } }
      ])
    );
    expect(valueOf(places.find('elf', near))?.map(({ kind, name }) => [kind, name])).toEqual([['launch', 'Elfer']]);
    expect(valueOf(places.find(' ', { lat: 47.15, lon: 11.3 }))?.map(({ name }) => name)).toEqual([
      'Kreuzjoch',
      'Elfer'
    ]);
  });
});
