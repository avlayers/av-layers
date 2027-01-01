/** Routes, limits of airspace and the storage are the same in v1 and v2. */
import { beforeEach, describe, expect, it } from 'vitest';
import { decodeLine, distance, encodeLine, encodePoints, IMPERIAL, latLon, lengthOf, METRIC, xy } from '@av/pilot';
import { taskFile, waypoints, xctrackCode, xctrackLink } from '@av/client/route/tasks';
import { ROUTE_CONTROLLED_KEY, ROUTE_KEY, storedRoute } from '@av/versions';
import { firstPlace, reset, S } from '@av/state/testing';
import { restore, save, syncWindows } from '@av/state/store';
import { waypoints as before } from '../../../preview/src/features/route/route-export';
import { TASK_FORMATS, cumulativeM, decodeRoute, encodeRoute } from '../../../../packages/client/src/route/model.ts';
import { boundOf } from '../../../../packages/feed/src/live/airspace/tile.ts';
import { firstVisitArea } from '../../../preview/src/app/first-visit';
import { ceilingHighM, limitKey, type AirspaceLimit } from '../../../../packages/contracts/src/airspace.ts';
import { readStoredView } from '../../../preview/src/features/navigation/stored-view';
import { createSavedPlaces } from '../../../preview/src/features/sites/saved-places';
import { readSavedUnitPreferences, writeUnitPreferences } from '../../../preview/src/platform/units';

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
  it('has the same files, codes and links', () => {
    const now = waypoints(
      NAMED.map((place, i) => ({ ...place, altM: Number.isNaN(HEIGHTS[i]!) ? null : HEIGHTS[i]! }))
    );
    const then = before(NAMED, HEIGHTS);
    expect(now.map(({ name, altM }) => [name, altM])).toEqual(then.map(({ name, altM }) => [name, altM]));
    for (const format of TASK_FORMATS) expect(taskFile(format, now), format).toEqual(taskFile(format, then));
    expect(xctrackLink(now)).toBe(xctrackLink(then));
    const whole = [now[0]!, now[1]!, now[3]!];
    const thenWhole = [then[0]!, then[1]!, then[3]!];
    expect(xctrackCode(whole)).toBe(xctrackCode(thenWhole));
    expect([xctrackCode(now), xctrackCode(then)]).toEqual([null, null]);
  });
  it('keeps short date-line crossings continuous in both directions and closed loops with parity export', () => {
    const cases: readonly {
      readonly label: string;
      readonly points: readonly { readonly lat: number; readonly lon: number; readonly name?: string }[];
      readonly heights: readonly number[];
    }[] = [
      {
        label: 'eastbound',
        points: [
          { lat: 65.9, lon: 179.9, name: 'Anadyr' },
          { lat: 65.9, lon: -179.9 }
        ],
        heights: [420, 610]
      },
      {
        label: 'westbound',
        points: [
          { lat: 65.9, lon: -179.9, name: 'Bering' },
          { lat: 65.9, lon: 179.9 }
        ],
        heights: [610, 420]
      },
      {
        label: 'closed out-and-return',
        points: [
          { lat: 65.9, lon: 179.9, name: 'Anadyr' },
          { lat: 65.9, lon: -179.9 },
          { lat: 65.9, lon: 179.9 }
        ],
        heights: [420, 610, 420]
      }
    ];

    for (const { label, points, heights } of cases) {
      const encoded = encodeRoute(points);
      expect(encodeLine(points), label).toBe(encoded);
      const v1 = decodeRoute(encoded);
      const v2 = decodeLine(encoded);
      expect([v1 !== null, v2 !== null], label).toEqual([true, true]);
      expect(encodePoints(v2!), label).toBe(encoded);
      const v2Places = v2!.map(latLon);
      for (const [i, p] of v2Places.entries()) {
        expect(p.lon >= -180 && p.lon < 180, `${label}[${i}]`).toBe(true);
        expect(p.lat, `${label}[${i}]`).toBeCloseTo(v1![i]!.lat, 5);
        expect(p.lon, `${label}[${i}]`).toBeCloseTo(v1![i]!.lon, 5);
      }
      const v1M = cumulativeM(v1!).at(-1)!;
      const v2M = lengthOf(v2!);
      expect(Math.abs(v2M - v1M) / v1M, label).toBeLessThan(0.01);

      const now = waypoints(
        v2Places.map((p, i) => ({
          ...p,
          ...(points[i]!.name ? { name: points[i]!.name } : {}),
          altM: heights[i]!
        }))
      );
      const then = before(
        v1!.map((p, i) => ({ ...p, ...(points[i]!.name ? { name: points[i]!.name } : {}) })),
        heights
      );
      const checkExport = (format: 'xctsk' | 'gpx') => {
        const exported = taskFile(format, now);
        expect(exported, `${label} ${format}`).toEqual(taskFile(format, then));
        if (format === 'xctsk') {
          const parsed = JSON.parse(exported.text) as { turnpoints: { waypoint: { lon: number; name: string } }[] };
          expect(parsed.turnpoints.every(({ waypoint }) => waypoint.lon >= -180 && waypoint.lon < 180)).toBe(true);
          if (points.length === 3)
            expect(parsed.turnpoints[2]!.waypoint.name).toBe(parsed.turnpoints[0]!.waypoint.name);
          return;
        }
        expect(exported.text).toContain('lon="179.900000"');
        expect(exported.text).toContain('lon="-179.900000"');
      };
      checkExport('xctsk');
      checkExport('gpx');
      expect(xctrackCode(now), label).toBe(xctrackCode(then));
      expect(xctrackLink(now), label).toBe(xctrackLink(then));
    }

    for (const bad of [
      '',
      '?',
      '~~~~~~~~',
      encodeRoute([
        { lat: 65.9, lon: 179.9 },
        { lat: 65.9, lon: -165 }
      ]),
      encodeRoute(Array.from({ length: 31 }, (_, i) => ({ lat: 65.9, lon: i % 2 ? -179.95 : 179.95 }))),
      encodeRoute([
        { lat: 65.9, lon: 180.01 },
        { lat: 65.9, lon: 179.9 }
      ])
    ]) {
      expect([decodeLine(bad), decodeRoute(bad)], bad).toEqual([null, null]);
    }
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
    const bare = own.get(ROUTE_KEY)!;
    expect(decodeRoute(bare)).toHaveLength(2);
    expect(decodeLine(bare)).toHaveLength(2);
  });
  it('preserves the warning across both readers, including a legacy write with the same line', () => {
    restore(store, HOME);
    const points = [xy(47.1, 11.3), xy(47.2, 11.4)];
    const line = encodePoints(points);
    S.route.points = points;
    S.route.controlled = 'include';
    save(store);
    const warned = own.get(ROUTE_KEY)!;
    expect(storedRoute(warned, store)).toEqual({ line, controlled: true });
    // The unchanged decoders used in older builds cannot mistake a marked record for a plain route.
    expect(decodeRoute(warned)).toBeNull();
    expect(decodeLine(warned)).toBeNull();
    // Another tab writes the legacy pair. Disabling the warning must work even if that pair's cleanup fails.
    store.setItem(ROUTE_KEY, line);
    store.setItem(ROUTE_CONTROLLED_KEY, line);
    S.route.controlled = undefined;
    save({
      ...store,
      removeItem: () => {
        throw new Error('blocked');
      }
    });
    const cleared = own.get(ROUTE_KEY)!;
    expect(decodeRoute(cleared)).toBeNull();
    expect(decodeLine(cleared)).toBeNull();
    expect(storedRoute(cleared, store)).toEqual({ line, controlled: false });
    // A later edit in the older tab remains intact through an unrelated save in this one.
    store.setItem(ROUTE_KEY, line);
    S.units = IMPERIAL;
    save(store);
    expect(own.get(ROUTE_KEY)).toBe(line);
    restore(store, HOME);
    expect(S.route.controlled).toBe('include');
  });
});
