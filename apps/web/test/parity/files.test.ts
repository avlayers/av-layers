/** Routes, limits of airspace and the storage are the same in v1 and v2. */
import { beforeEach, describe, expect, it } from 'vitest';
import { decodeLine, distance, encodeLine, IMPERIAL, METRIC, xy } from '@av/pilot';
import { decodeRoute, encodeRoute } from '../../../../packages/client/src/route/model.ts';
import { boundOf } from '../../../../packages/feed/src/live/airspace/tile.ts';
import { firstVisitArea } from '../../../preview/src/app/first-visit';
import { ceilingHighM, limitKey, type AirspaceLimit } from '../../../../packages/contracts/src/airspace.ts';
import { readStoredView } from '../../../preview/src/features/navigation/stored-view';
import { createSavedPlaces } from '../../../preview/src/features/sites/saved-places';
import { readSavedUnitPreferences, writeUnitPreferences } from '../../../preview/src/platform/units';
import { firstPlace } from '../../src/core/first.ts';
import { reset, S } from '../../src/core/state.ts';
import { restore, save, syncWindows } from '../../src/core/store/index.ts';

const NAMED = [
  { lat: 47.1451, lon: 11.3078, name: 'Kreuzjoch (Schlick 2000)' },
  { lat: 47.0608, lon: 11.247, name: 'Kreuzjoch' },
  { lat: -36.9999993, lon: -11.3, name: 'Größe & <Co>' },
  { lat: 47.1451, lon: 11.3078 }
];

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
});
it('has ceilings at the same height', () => {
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
it.each([
  ['Europe/Kiev', 'Europe/Bucharest', 45.45, 25.55, 'Bucegi'],
  ['America/Buenos_Aires', 'America/Argentina/Buenos_Aires', -30.97, -64.5, 'Córdoba'],
  ['Australia/ACT', 'Australia/Sydney', -32.5, 150.8, 'Hunter Valley']
] as const)('opens the example for %s', (zone, canonical, lat, lon, name) => {
  firstPlace(zone);
  expect([S.map.x, S.map.y]).toEqual(xy(lat, lon));
  expect(firstVisitArea(zone)).toMatchObject({ zone: canonical, lat, lon, name });
});

describe('stored data', () => {
  const own = new Map<string, string>();
  const store = {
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
  it('have the same places', () => {
    const v1 = createSavedPlaces(store);
    v1.toggle({ name: 'Elfer', lat: 47.0986, lon: 11.3243 });
    v1.toggle({ name: '', lat: 47.05, lon: 11.3, own: true, wind: 21 });
    restore(store, HOME);
    expect(S.saved.map(({ name, kind }) => [name, kind])).toEqual([
      ['47.050°, 11.300°', 'pin'],
      ['Elfer', 'launch']
    ]);
    const list = v1.list.peek();
    save(store);
    expect(createSavedPlaces(store).list.peek()).toEqual(list);
  });
  it.each(['metric', 'imperial'] as const)('respect resets to %s wind and climb in either version', system => {
    const base = system === 'metric' ? METRIC : IMPERIAL;
    const climb = system === 'metric' ? 'ft/min' : 'm/s';
    const wind = system === 'metric' ? 'mph' : 'km/h';
    writeUnitPreferences(store, { system });
    restore(store, HOME);
    S.units = { ...base, wind, climb };
    save(store);
    expect(readSavedUnitPreferences(store)).toEqual({ system, wind, climb });
    writeUnitPreferences(store, { system, climb });
    expect(syncWindows(store)).toBe(true);
    expect(S.units).toEqual({ ...base, climb });
    restore(store, HOME);
    expect(S.units).toEqual({ ...base, climb });
    writeUnitPreferences(store, { system });
    restore(store, HOME);
    expect(S.units).toEqual(base);
    writeUnitPreferences(store, { system, wind, climb });
    restore(store, HOME);
    expect(S.units).toEqual({ ...base, wind, climb });
    S.units = base;
    save(store);
    expect(readSavedUnitPreferences(store)).toEqual({ system });
  });
  it('keeps the wind and climb when only the height changes in v2', () => {
    restore(store, HOME);
    S.units = { ...METRIC, height: 'ft' };
    save(store);
    expect(readSavedUnitPreferences(store)).toEqual({ system: 'imperial', wind: 'km/h', climb: 'm/s' });
    restore(store, HOME);
    expect(S.units).toEqual({ ...METRIC, height: 'ft' });
  });
  it('have the same view, units and route', () => {
    restore(store, HOME);
    S.units = IMPERIAL;
    Object.assign(S.map, { x: xy(47.1, 11.3)[0], y: xy(47.1, 11.3)[1], k: 1.5 });
    S.route.points = [xy(47.1, 11.3), xy(47.2, 11.4)];
    save(store);
    expect(readStoredView(store)!.camera).toEqual({
      center: [expect.closeTo(11.3, 3), expect.closeTo(47.1, 3)],
      zoom: expect.closeTo(Math.log2(1.5 * 720), 1)
    });
    expect(readSavedUnitPreferences(store)).toMatchObject({ system: 'imperial' });
    expect(decodeRoute(own.get('av.route.v1')!)).toHaveLength(2);
  });
});
