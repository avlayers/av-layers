import { describe, expect, it } from 'vitest';
import type { AirZone } from './airspace.ts';
import { NO_CALL, type Reason, type Verdict } from './call.ts';
import { distance, latLon, xy, type Pos } from './geo.ts';
import { glideAgain, glideCall, glideMap, glideTo, margin, zoneOnWay } from './gliding.ts';
import { kmh, PILOTS, WINGS } from './limits.ts';
import { freshness, runsAt, witness } from './live.ts';
import { decodeLine, encodeLine, encodePoints, LONGEST_M, MOST_POINTS } from './polyline.ts';
import type { Relief } from './relief.ts';
import { flyRoute, simplify, type RouteAir, type RouteOptions } from './route.ts';
import { TASK_FORMATS, taskFile, waypoints, xctrackCode, xctrackLink } from './tasks.ts';

const A = xy(47.1451, 11.3078);
const B = xy(47.0608, 11.247);
const C = xy(47.1546, 11.355);
const box = (at: Pos, half: number): readonly (readonly Pos[])[] => [
  [
    [at[0] - half, at[1] - half],
    [at[0] + half, at[1] - half],
    [at[0] + half, at[1] + half],
    [at[0] - half, at[1] + half]
  ]
];

const sea = (metres: number) => ({ metres, overGround: false });
/** Controlled airspace from the ground to 3,000 m, unless a test changes it. */
const zoneOn = (rings: AirZone['rings'], change: Partial<AirZone> = {}): AirZone => ({
  name: 'CTR',
  kind: 'ctl',
  floor: sea(0),
  ceiling: sea(3000),
  rings,
  ...change
});

describe('gliding over real distances', () => {
  const plain: Relief = { at: () => 600 };
  const map = glideMap(plain, A, 1600, WINGS.std, () => [0, 0], 50)!;
  const goal: Pos = [A[0] + 60, A[1]];
  it('arrives with the height the wing leaves', () => {
    const glide = glideTo(map, goal)!;
    const metres = distance(A, goal);
    expect(glide.ok).toBe(true);
    expect(glide.arrive).toBeCloseTo(1000 - metres / 8, -2);
    expect(margin(glide, 50)).toBe('ok');
  });
  it('does not get there against a strong wind', () => {
    const glide = glideTo(map, goal)!;
    const again = glideAgain(map, glide, () => [-9.8, 0]);
    expect(again.ok && again.arrive >= 50).toBe(false);
    const far = glideTo(map, [A[0] + 400, A[1]]);
    expect(glideCall(far, 50, null, null)).toMatchObject({ verdict: 'no', reason: 'too-low' });
  });
  it('never says more than the launch it starts from', () => {
    const glide = glideTo(map, goal);
    const from = (verdict: Verdict, reason: Reason | null = null) =>
      glideCall(glide, 50, null, { ...NO_CALL, verdict, reason });
    expect(glideCall(glide, 50, null, null).verdict).toBe('ok');
    expect(
      [from('ok'), from('care', 'gust'), from('unknown'), from('no', 'storm')].map(({ verdict, reason }) => [
        verdict,
        reason
      ])
    ).toEqual([
      ['ok', null],
      ['care', 'gust'],
      ['unknown', null],
      ['no', 'storm']
    ]);
  });
  it('warns of airspace on the way', () => {
    const line = glideTo(map, goal)!;
    const zone = zoneOn(box([A[0] + 30, A[1]], 8));
    expect(zoneOnWay(line, [zone])).toBe(zone);
    expect(zoneOnWay(line, [{ ...zone, floor: sea(2500) }])).toBeNull();
    expect(zoneOnWay(line, [{ ...zone, kind: 'notice' }])).toBeNull();
    /* the wing passes 1,000 to 700 m over the plain at 600 m */
    expect(zoneOnWay(line, [{ ...zone, ceiling: { metres: 300, overGround: true } }])).toBeNull();
    expect(zoneOnWay(line, [{ ...zone, ceiling: { metres: 1000, overGround: true } }])).not.toBeNull();
  });
  it('is stopped by a closed zone behind an open one, whatever the launch says', () => {
    const line = glideTo(map, goal)!;
    const open = zoneOn(box([A[0] + 15, A[1]], 4));
    const closed = zoneOn(box([A[0] + 40, A[1]], 4), { name: 'R', kind: 'nogo' });
    expect(zoneOnWay(line, [open, closed])).toBe(closed);
    const nobodyKnows = { ...NO_CALL, verdict: 'unknown' } as const;
    expect(glideCall(line, 50, closed, nobodyKnows)).toEqual({ verdict: 'no', reason: 'airspace' });
    expect(glideCall(line, 50, open, null)).toEqual({ verdict: 'care', reason: 'airspace' });
  });
});

describe('flying a route in time', () => {
  const air = (change: Partial<RouteAir> = {}): RouteAir => ({
    ground: 1200,
    floor: 1000,
    top: 2800,
    climb: 2.25,
    base: null,
    wind: () => [0, 0],
    rain: 0,
    storm: 0,
    risks: null,
    dark: false,
    ...change
  });
  const QUIET = { storm: 0, grows: false, showers: false, wind: 0 } as const;
  const options: RouteOptions = { speed: kmh(24), overGround: false, limits: PILOTS.local, zones: [] };
  const line = [A, B, A] as const;
  it('takes the time the wind leaves it', () => {
    const still = flyRoute(line, 11, options, () => air());
    const against = flyRoute([A, B], 11, options, () => air({ wind: () => [kmh(8), kmh(8)] }));
    expect(still!.minutes).toBeCloseTo(still!.metres / kmh(24) / 60, 0);
    expect(still!.verdict).toBe('ok');
    expect(against!.minutes).toBeGreaterThan(flyRoute([A, B], 11, options, () => air())!.minutes * 1.2);
  });
  it('checks every stretch at the hour it is flown', () => {
    const flown = flyRoute(line, 11, options, (_at, t) => air(t > 11.8 ? { storm: 3 } : {}))!;
    expect([flown.verdict, flown.reason]).toEqual(['no', 'storm']);
    expect(flown.worst!.t).toBeGreaterThan(11.8);
  });
  it('sees no lift and closed airspace', () => {
    expect(flyRoute(line, 11, options, () => air({ climb: 0.1, top: 1300 })).reason).toBe('no-lift');
    const through = (change: Partial<AirZone>) => {
      const { verdict, reason } = flyRoute(line, 11, { ...options, zones: [zoneOn(box(B, 20), change)] }, () => air());
      return [verdict, reason];
    };
    expect(through({})).toEqual(['care', 'airspace']);
    expect(through({ kind: 'nogo' })).toEqual(['no', 'airspace']);
    expect(through({ kind: 'notice' })).toEqual(['ok', null]);
    /* 300 m over the ground leave room enough above */
    expect(through({ kind: 'nogo', ceiling: { metres: 300, overGround: true } })).toEqual(['ok', null]);
  });
  it('says unknown where no forecast is, or one without lift, wind or rain', () => {
    const said = (own: RouteAir | null) => flyRoute(line, 11, options, () => own).verdict;
    expect(said(null)).toBe('unknown');
    for (const gap of [{ climb: null }, { top: null }, { wind: () => null }, { rain: null }])
      expect(said(air(gap)), Object.keys(gap)[0]!).toBe('unknown');
    expect(said(air({ wind: () => null, storm: 3 }))).toBe('no');
    expect(said(air({ climb: 0, top: null }))).toBe('no');
  });
  it('is dashed while nobody knows the airspace, or the storms around', () => {
    const soft = (change: Partial<RouteOptions>, own: Partial<RouteAir>) =>
      flyRoute(line, 11, { ...options, ...change }, () => air({ risks: QUIET, ...own })).soft;
    expect([soft({}, {}), soft({ zones: null }, {}), soft({}, { risks: null })]).toEqual([false, true, true]);
  });
  it("keeps the corners of a finger's line", () => {
    const drawn: Pos[] = Array.from({ length: 80 }, (_, i) => (i < 40 ? [A[0] + i, A[1]] : [A[0] + 40, A[1] + i - 40]));
    const kept = simplify(drawn, 1);
    expect(kept.length).toBeLessThan(8);
    expect(kept[0]).toEqual(drawn[0]);
  });
});

describe('routes as text and files', () => {
  const places = [A, B, C].map(latLon);
  it('come back from a link', () => {
    const back = decodeLine(encodePoints([A, B, C]))!;
    expect(back).toHaveLength(3);
    back.forEach((at, i) => expect(distance(at, [A, B, C][i]!)).toBeLessThan(2));
    expect(encodeLine(places)).toBe(encodePoints([A, B, C]));
  });
  it('refuse what is no route', () => {
    for (const text of ['', '%', 'zzzzzzzz~~~~', '_p~iF']) expect(decodeLine(text), text).toBeNull();
    expect(MOST_POINTS).toBe(30);
    expect(LONGEST_M).toBe(500_000);
  });
  it('go into every instrument', () => {
    const points = waypoints(places.map((place, i) => ({ ...place, alt: 1500 + i * 100 })));
    for (const format of TASK_FORMATS) {
      const { name, text } = taskFile(format, points);
      expect(name).toBe(`route.${format}`);
      expect(text, format).toMatch(/47\.14510|47\.1451|4708\.706N/);
    }
    expect(JSON.parse(taskFile('xctsk', points).text)).toMatchObject({ taskType: 'CLASSIC', version: 1 });
    expect(xctrackCode(points)).toMatch(/^XCTSK:/);
    expect(xctrackLink(places)).toContain('xctrack.org/xcplanner?route=47.14510');
  });
});

describe('measured wind', () => {
  it('ages faster on a launch than on a mountain', () => {
    expect([
      freshness('freeflight', 3),
      freshness('freeflight', 9),
      freshness('freeflight', 20),
      freshness('mountain', 20),
      freshness('pws', null)
    ]).toEqual(['live', 'aging', 'stale', 'aging', 'stale']);
  });
  it('says how the day runs only with three readings', () => {
    const pair = (seen: number, said: number) => ({ seen, said });
    expect(runsAt([pair(5, 4), pair(6, 4)])).toBeNull();
    expect(runsAt([pair(5, 4), pair(7, 4), pair(6, 4), { seen: null, said: 4 }])).toBe(2);
  });
  it('speaks for a launch only from near by', () => {
    expect([witness(0.6, 40), witness(4, 300), witness(4, 900), witness(12, 0)]).toEqual([
      'here',
      'near',
      'far',
      'far'
    ]);
  });
});
