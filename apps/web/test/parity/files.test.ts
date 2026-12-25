/** Routes, airspace limits and the phone's memory mean the same in v1 and in v2. */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  decodeLine,
  distance,
  encodeLine,
  homeOf,
  IMPERIAL,
  TASK_FORMATS,
  taskFile,
  waypoints,
  xctrackCode,
  xctrackLink,
  xy
} from '@av/pilot';
import { boundOf } from '../../../../packages/feed/src/live/airspace/tile.ts';
import { firstVisitArea } from '../../../preview/src/app/first-visit';
import { ceilingHighM, limitKey, type AirspaceLimit } from '../../../preview/src/features/airspace/airspace-format';
import { readStoredView } from '../../../preview/src/features/navigation/stored-view';
import {
  routeFile,
  waypoints as before,
  xctrackLink as linkBefore,
  xctrackQrText
} from '../../../preview/src/features/route/route-export';
import { ROUTE_KEY } from '../../../preview/src/features/route/route-key';
import { decodeRoute, encodeRoute } from '../../../preview/src/features/route/route-model';
import { createSavedPlaces } from '../../../preview/src/features/sites/saved-places';
import { readSavedUnitPreferences } from '../../../preview/src/platform/units';
import { reset, S } from '../../src/core/state.ts';
import { keep, restore } from '../../src/core/store/index.ts';

const NAMED = [
  { lat: 47.1451, lon: 11.3078, name: 'Kreuzjoch (Schlick 2000)' },
  { lat: 47.0608, lon: 11.247, name: 'Kreuzjoch' },
  { lat: -36.9999993, lon: -11.3, name: 'Größe & <Co>' },
  { lat: 47.1451, lon: 11.3078 }
];
const HEIGHTS = [2100.4, 1960, NaN, 2100.4];

describe('a route', () => {
  it('has the same text in a link', () => {
    const near = NAMED.filter(({ lat }) => lat > 0);
    expect(encodeLine(near)).toBe(encodeRoute(near));
    const text = encodeRoute(near);
    decodeLine(text)!.forEach((at, i) => {
      expect(distance(at, xy(decodeRoute(text)![i]!.lat, decodeRoute(text)![i]!.lon))).toBeLessThan(0.01);
    });
    for (const bad of [
      '',
      '?',
      'abc',
      '~~~~~~~~',
      encodeRoute([
        { lat: 0, lon: 0 },
        { lat: 20, lon: 20 }
      ])
    ])
      expect([decodeLine(bad), decodeRoute(bad)], bad).toEqual([null, null]);
  });
  it('makes the same files, codes and links', () => {
    const now = waypoints(NAMED.map((place, i) => ({ ...place, alt: Number.isNaN(HEIGHTS[i]!) ? null : HEIGHTS[i]! })));
    const then = before(NAMED, HEIGHTS);
    expect(now.map(({ name, alt }) => [name, alt])).toEqual(then.map(({ name, altM }) => [name, altM]));
    for (const format of TASK_FORMATS) expect(taskFile(format, now), format).toEqual(routeFile(format, then));
    expect(xctrackLink(now)).toBe(linkBefore(then));
    const whole = [now[0]!, now[1]!, now[3]!];
    const thenWhole = [then[0]!, then[1]!, then[3]!];
    expect(xctrackCode(whole)).toBe(xctrackQrText(thenWhole));
    expect([xctrackCode(now), xctrackQrText(then)]).toEqual([null, null]);
  });
});
it('puts a ceiling at the same height', () => {
  const limits: AirspaceLimit[] = [
    { u: 'UNL' },
    { v: 95, u: 'FL', d: 'STD' },
    { v: 4500, u: 'ft', d: 'MSL' },
    { v: 1000, u: 'ft', d: 'GND' },
    { v: 300, u: 'm', d: 'GND' },
    { v: 2000, u: 'm', d: 'MSL' }
  ];
  for (const limit of limits) {
    const { metres, overGround } = boundOf(limitKey(limit));
    expect(metres + (overGround ? 1200 : 0), limitKey(limit)).toBeCloseTo(ceilingHighM(limit, 1200), 6);
  }
});
it('starts a first visit over the same area', () => {
  const zones = [
    ...Intl.supportedValuesOf('timeZone'),
    'Asia/Calcutta',
    'Europe/Kiev',
    'America/Buenos_Aires',
    'Mars/Base'
  ];
  const there = zones.filter(homeOf);
  expect(there.length).toBeGreaterThan(50);
  for (const zone of zones) {
    const area = firstVisitArea(zone);
    expect(homeOf(zone), zone).toEqual(area && { lat: area.lat, lon: area.lon });
  }
});
describe('the phone', () => {
  const own = new Map<string, string>();
  const shelf = {
    getItem: (key: string) => own.get(key) ?? null,
    setItem: (key: string, value: string) => {
      own.set(key, value);
    },
    removeItem: (key: string) => {
      own.delete(key);
    }
  };
  const HOME = { language: 'de', zone: 'Europe/Berlin', now: 0 };
  beforeEach(() => {
    own.clear();
    reset();
  });
  it('has the same places', () => {
    const v1 = createSavedPlaces(shelf);
    v1.toggle({ name: 'Elfer', lat: 47.0986, lon: 11.3243 });
    v1.toggle({ name: '', lat: 47.05, lon: 11.3, own: true, wind: 21 });
    restore(shelf, HOME);
    expect(S.saved.map(({ name, kind }) => [name, kind])).toEqual([
      ['47.050°, 11.300°', 'pin'],
      ['Elfer', 'launch']
    ]);
    const list = v1.list.peek();
    keep(shelf);
    expect(createSavedPlaces(shelf).list.peek()).toEqual(list);
  });
  it('has the same view, units and route', () => {
    restore(shelf, HOME);
    S.units = IMPERIAL;
    Object.assign(S.map, { x: xy(47.1, 11.3)[0], y: xy(47.1, 11.3)[1], k: 1.5 });
    S.route.points = [xy(47.1, 11.3), xy(47.2, 11.4)];
    keep(shelf);
    expect(readStoredView(shelf)!.camera).toEqual({
      center: [expect.closeTo(11.3, 3), expect.closeTo(47.1, 3)],
      zoom: expect.closeTo(Math.log2(1.5 * 720), 1)
    });
    expect(readSavedUnitPreferences(shelf)).toMatchObject({ system: 'imperial' });
    expect(decodeRoute(own.get(ROUTE_KEY)!)).toHaveLength(2);
  });
});
