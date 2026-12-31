import { describe, expect, it } from 'vitest';
import { windAt } from '@av/air';
import { blow, inWords, noon, QUIET } from '../../test/noon.ts';
import { country, FIRM, fly, GROUND, lift, options, over, routeEast, say, type Weather } from '../../test/routes.ts';
import { KREUZJOCH, NEDER, sea, square, zoneOn } from '../../test/zones.ts';
import type { Settled } from '../call/index.ts';
import type { Country } from '../country.ts';
import type { AirAt } from '../facts.ts';
import type { Pos } from '../geo.ts';
import { kmh } from '../limits.ts';
import { flyingHeights } from './heights.ts';
import { flyRoute, passingAt, type Flight, type RouteOptions } from './index.ts';

const FINE = over();
/** Minutes from the start to the landing. */
const minutesOf = ({ times }: Flight): number => (times.at(-1)! - times[0]!) * 60;
describe('flight time of a route', () => {
  it('depends on the wind', () => {
    const still = fly(FINE);
    expect(minutesOf(still)).toBeCloseTo(still.metres / kmh(24) / 60, -1);
    expect(still.verdict).toBe('ok');
    const there = (air: AirAt): number => minutesOf(flyRoute([KREUZJOCH, NEDER], 11, options, country(air)));
    /* Neder is to the south-west */
    expect(there(over(noon({ from: 225, speed: 11 })))).toBeGreaterThan(there(FINE) * 1.2);
  });
  it('decides the hour at which each stretch is checked', () => {
    const storm = over(noon({ speed: 0, storm: 3 }));
    const flown = fly((_at, t) => (t > 11.8 ? storm : FINE));
    expect([flown.verdict, flown.reason]).toEqual(['no', 'storm']);
    const { t, middle } = flown.stretches.find(({ verdict }) => verdict === 'no')!;
    expect(t).toBeGreaterThan(11.8);
    expect(flown.worst!.middle).toBe(middle);
  });
  it('checks progress at wing airspeed even with an assigned ground speed', () => {
    const { points } = routeEast([12.1]);
    const air = country(over(noon({ speed: 21, from: 0 })));
    const wing = { ...options.wing, speed: kmh(20) };
    for (const overGround of [true, false]) {
      for (const speed of [20, 30]) {
        const trip = flyRoute(points, 13, { ...options, wing, speed: kmh(speed), overGround }, air);
        expect(inWords(trip)).toBe('no slow-ground');
        expect(trip.times.every(Number.isFinite)).toBe(true);
        expect(trip.stalledAt).toBe(!overGround && speed === 20 ? 0 : null);
      }
    }
    expect(inWords(flyRoute(points, 13, { ...options, overGround: true }, air))).toBe('ok');
  });
  it('records stalledAt on the first stretch where set air speed makes no progress', () => {
    const [x, y] = KREUZJOCH;
    /* Leg 1 south (tailwind), Leg 2 north (headwind), Leg 3 east */
    const points: readonly Pos[] = [KREUZJOCH, [x, y + 40], KREUZJOCH, [x + 40, y]];
    const atWind = (speed: number, change: Partial<RouteOptions> = {}) =>
      flyRoute(points, 13, { ...options, speed: kmh(20), ...change }, country(over(noon({ from: 0, speed }))));
    const stalled = atWind(25);
    const leg2Start = stalled.stretches.find(({ leg }) => leg === 2)!.metres;
    expect([inWords(stalled), stalled.stalledAt, stalled.times.every(Number.isFinite)]).toEqual([
      'no slow-ground',
      leg2Start,
      true
    ]);
    expect(atWind(12).stalledAt).toBeNull();
    expect(atWind(25, { overGround: true }).stalledAt).toBeNull();
    expect(atWind(25, { overGround: true, legSpeeds: [kmh(25), kmh(15), kmh(25)] }).stalledAt).toBeNull();
  });
});

describe('checks of a stretch', () => {
  it.each<readonly [string, AirAt]>([
    ['no rain', over(noon({ speed: 0, rain: 1 }))],
    ['care light-rain', over(noon({ speed: 0, rain: 0.9 }))],
    ['no showers', over(noon({ speed: 0, risks: { ...QUIET, showers: 2 } }))],
    ['no storm-near', over(noon({ speed: 0, risks: { ...QUIET, storm: 2 } }))],
    ['care storm-grow', over(noon({ speed: 0, risks: { ...QUIET, grows: true } }))],
    ['no aloft', over(noon({ speed: 0, risks: { ...QUIET, wind: 2 } }))],
    ['care aloft', over(noon({ speed: 0, risks: { ...QUIET, wind: 1 } }))],
    ['care low-cloud', over(noon({ speed: 0, risks: { ...QUIET, lowCloud: true } }))],
    ['no gust-far', over(noon({ speed: 0, gust: kmh(60) }))],
    ['care gust', over(noon({ speed: 0, gust: kmh(35) }))],
    ['no no-lift', over(lift(1300, 0.1))],
    ['care weak-lift', over(lift(2800, 0.4))],
    ['care low-top', over(lift(GROUND + 300, 2))],
    ['no low-top', over(lift(GROUND + 50, 2))],
    ['no low-top', over(lift(GROUND - 200, 2))],
    ['care dusk', over(noon({ speed: 0 }), { light: 'dusk' })],
    ['no dark', over(noon({ speed: 0 }), { light: 'dark' })]
  ])('%s', (said, air) => {
    expect(say(air)).toBe(said);
  });
  it('have a no for a wind at flying height far over the limits', () => {
    const windy = (speed: number) =>
      say(over({ ...noon(), levels: noon().levels.map(one => ({ ...one, ...blow(0, speed) })) }));
    expect([windy(5), windy(40)]).toEqual(['ok', 'no wind-far']);
  });
  it('have a no for a closed layer that ends the lift below it', () => {
    const cover = { all: 0.9, low: 0.9, mid: 0, high: 0 };
    const closed = over(noon({ speed: 0, wet: [[1700, 2100]], cover }));
    expect(fly(closed).stretches[0]!.top).toBeLessThan(1800);
    expect(say(closed)).toBe('care low-top');
  });
});

describe('thresholds', () => {
  const room = (metres: number): AirAt => over(lift(GROUND + metres, 2));
  const climb = (rate: number): AirAt => over(lift(2800, rate));
  /** Wind from the north at flying height, km/h: a headwind on the way back. */
  const wind = (speed: number): AirAt =>
    over({ ...noon(), levels: noon().levels.map(one => ({ ...one, ...blow(0, one.z > 1500 ? speed : 5) })) });
  it.each<readonly [string, AirAt, AirAt, string, string]>([
    ['height to climb in', room(500), room(499), 'ok', 'care low-top'],
    ['hardly any height', room(150), room(149), 'care low-top', 'no low-top'],
    ['climbs that hardly carry', climb(0.5), climb(0.49), 'ok', 'care weak-lift'],
    ['climbs that do not carry', climb(0.35), climb(0.34), 'care weak-lift', 'no no-lift']
  ])('%s', (_name, before, after, still, then) => {
    expect([say(before), say(after)]).toEqual([still, then]);
  });
  const [x, y] = KREUZJOCH;
  /** To the south, before the wind. */
  const withWind = (speed: number): string =>
    inWords(flyRoute([KREUZJOCH, [x, y + 60]], 11, options, country(wind(speed))));
  it('wind over the limits for launch and for gusts', () => {
    expect([33.4, 33.6, 36.4, 36.6].map(withWind)).toEqual(['ok', 'care wind', 'care wind', 'no wind-far']);
  });
  it('cloud at the least flying height', () => {
    const under = (base: number): string =>
      say(over(noon({ speed: 0, lift: { ...lift(GROUND + base, 2).lift, base: GROUND + base, clouds: 'cumulus' } })));
    expect([under(225), under(224)]).toEqual(['care low-top', 'no in-cloud']);
  });
  it('wind on the ground, only at the end of the route', () => {
    const valley = (speed: number) => {
      const levels = noon().levels.map(one => ({ ...one, ...blow(0, one.z < 1400 ? speed : 0) }));
      const { reason, worst, stretches } = fly(over({ ...noon({ speed: 0 }), levels }));
      return [reason, stretches.findIndex(({ middle }) => middle === worst?.middle) - stretches.length];
    };
    expect([valley(25), valley(26), valley(40)]).toEqual([
      [null, expect.any(Number)],
      ['wind', -1],
      ['wind-far', -1]
    ]);
  });
  it('weaker climbs never make a route better', () => {
    const verdictAt = (rate: number, metres: number): string => say(over(lift(GROUND + metres, rate)));
    for (const metres of [100, 300, 800]) {
      const words = [2, 0.6, 0.4, 0.3, 0.2].map(rate => verdictAt(rate, metres).split(' ')[0]!);
      expect(
        words.map(word => ['ok', 'care', 'no'].indexOf(word)),
        `${metres} m`
      ).toEqual(words.map(word => ['ok', 'care', 'no'].indexOf(word)).toSorted());
    }
    expect(verdictAt(0.4, 100)).toBe('no low-top');
  });
  it('headwind', () => {
    const against = (speed: number): string | null =>
      flyRoute([[x, y + 60], KREUZJOCH], 11, options, country(wind(speed))).reason;
    expect([against(12.9), against(13.1)]).toEqual([null, 'headwind']);
  });
  it('wind that lets the wing make no progress, from ahead or from the side', () => {
    /* 24 km/h in still air, and at least 5 over the ground */
    const to = (goal: Pos, speed: number) => {
      const { verdict, reason, stretches } = flyRoute([KREUZJOCH, goal], 11, options, country(wind(speed)));
      return [verdict, reason, Number.isFinite(stretches[0]!.speed)];
    };
    const [north, east]: readonly Pos[] = [
      [x, y - 60],
      [x + 60, y]
    ];
    expect([to(north!, 18.9), to(north!, 19.1)]).toEqual([
      ['care', 'headwind', true],
      ['no', 'slow-ground', true]
    ]);
    expect([to(east!, 23.4), to(east!, 23.5)]).toEqual([
      ['ok', null, true],
      ['no', 'slow-ground', true]
    ]);
  });
  it('airspace that leaves too little height', () => {
    const [low, high] = [GROUND + 200, 2900 - 100];
    const left = (metres: number): string =>
      say(over(lift(2900, 2)), {
        zones: [zoneOn(square(NEDER, 20), { floor: sea(low + metres), ceiling: sea(high) })]
      });
    expect([left(320), left(319)]).toEqual(['ok', 'care airspace']);
    /* twice 300 m, below and above a zone, are not 600 m */
    const between = [zoneOn(square(NEDER, 20), { floor: sea(low + 300), ceiling: sea(high - 300) })];
    expect(say(over(lift(2900, 2)), { zones: between })).toBe('care airspace');
    /* low lift leaves little height by itself, but not because of a zone far above it */
    const above = [zoneOn(square(NEDER, 20), { floor: sea(4000), ceiling: sea(5000) })];
    expect(say(over(lift(GROUND + 520, 2)), { zones: above })).toBe('ok');
  });
});

describe('flight along a route', () => {
  const [x, y] = KREUZJOCH;
  const WAYS: Readonly<Record<string, Pos>> = {
    east: [x + 60, y],
    west: [x - 60, y],
    north: [x, y - 60],
    south: [x, y + 60]
  };
  const oneWay = (to: Pos, weather: Weather = FINE) => flyRoute([KREUZJOCH, to], 11, options, country(weather));
  it('has the right component of the wind on every leg', () => {
    /* 20 km/h from the south-west, on legs to the north and to the east */
    const windy = over(noon({ from: 225, speed: 20 }));
    const push = (way: string): number => oneWay(WAYS[way]!, windy).stretches[0]!.tailwind;
    const share = kmh(20) * Math.SQRT1_2;
    expect(push('east')).toBeCloseTo(share, 3);
    expect(push('north')).toBeCloseTo(share, 3);
    expect(push('west')).toBeCloseTo(-share, 3);
    expect(push('south')).toBeCloseTo(-share, 3);
  });
  it('uses the wind in the middle of the heights flown', () => {
    const hour = noon();
    const levels = hour.levels.map(level => ({ ...level, ...blow(225, level.z / 100) }));
    const at = (top: number): number => {
      const [stretch] = oneWay(WAYS['east']!, over({ ...hour, levels, lift: { ...hour.lift, top } })).stretches;
      return stretch!.wind!.speed;
    };
    /* from 100 m below the top of the lift 900 m down, but not lower than 200 m above the ground */
    expect(at(2500)).toBeCloseTo(windAt({ ...hour, levels }, 1950)!.speed, 6);
    expect(at(GROUND + 500)).toBeCloseTo(windAt({ ...hour, levels }, GROUND + 300)!.speed, 6);
  });
  it('has equal stretches along the whole line', () => {
    const { stretches, metres } = oneWay(WAYS['east']!);
    expect(stretches[0]!.from).toEqual(KREUZJOCH);
    expect(stretches.at(-1)!.to[0]).toBeCloseTo(x + 60, 6);
    for (const [i, next] of stretches.slice(1).entries()) {
      const before = stretches[i]!;
      expect(next.from[0]).toBeCloseTo(before.to[0], 6);
      expect(next.metres).toBeCloseTo(((i + 1) * metres) / stretches.length, 3);
      expect(next.t).toBeGreaterThan(before.t);
      expect((before.from[0] + before.to[0]) / 2).toBeCloseTo(before.middle[0], 6);
    }
    /* shorter than the resolution of the weather */
    expect(metres / stretches.length).toBeLessThanOrEqual(900);
  });
  it('loses speed in a crosswind', () => {
    const [calm, windy] = [0, 12].map(speed => oneWay(WAYS['east']!, over(noon({ from: 0, speed }))));
    const { speed } = calm!.stretches[0]!;
    const cross = windy!.stretches[0]!.wind!.speed;
    expect(cross).toBeGreaterThan(kmh(8));
    expect(windy!.stretches[0]!.speed).toBeCloseTo(Math.sqrt(speed ** 2 - cross ** 2), 6);
    expect(minutesOf(windy!)).toBeGreaterThan(minutesOf(calm!));
  });
  it('has the mean speed that the pilot has set, whatever the climbs', () => {
    for (const climb of [0.5, 1, 3]) {
      const flight = oneWay(WAYS['east']!, over(lift(2800, climb)));
      expect(flight.metres / 1000 / (minutesOf(flight) / 60)).toBeCloseTo(24, 1);
    }
  });
});

describe('the last glide', () => {
  const [x, y] = KREUZJOCH;
  /** 11.8 km to the east. */
  const FAR = 160;
  const EAST: Pos = [x + FAR, y];
  const NONE = over(lift(null, 0));
  /** Lift up to 2,900 m on the first part of the way, over level ground unless a test has its own. */
  const until = (
    units: number,
    { groundAt, change = {} }: { groundAt?: Country['groundAt']; change?: Partial<RouteOptions> } = {}
  ): Flight =>
    flyRoute(
      [KREUZJOCH, EAST],
      11,
      { ...options, ...change },
      country(([at]) => (at - x < units ? over(lift(2900, 2)) : NONE), groundAt)
    );
  it('needs no lift from where the landing is in reach', () => {
    /* from 2,800 m the wing glides 12.4 km until it is 50 m above the landing */
    expect(inWords(until(10))).toBe('ok');
    expect(inWords(until(0))).toBe('no no-lift');
    /* and 9.2 km from 2,400 m */
    const low = (units: number): string =>
      inWords(
        flyRoute(
          [KREUZJOCH, EAST],
          11,
          options,
          country(([at]) => (at - x < units ? over(lift(2500, 2)) : NONE))
        )
      );
    expect([low(50), low(60)]).toEqual(['no no-lift', 'ok']);
  });
  it('has to clear every ridge on the way', () => {
    const ridge =
      (height: number): Country['groundAt'] =>
      ([at]) =>
        at - x > 140 && at - x < 142 ? height : GROUND;
    /* the wing is at 1,500 m there */
    expect([1400, 1480].map(height => inWords(until(10, { groundAt: ridge(height) })))).toEqual(['ok', 'no no-lift']);
  });
  it('does not reach a summit above the lift', () => {
    const summit =
      (height: number): Country['groundAt'] =>
      ([at]) =>
        at - x > FAR - 1 ? height : GROUND;
    const to = (height: number): string => inWords(until(FAR + 1, { groundAt: summit(height) }));
    expect([to(1500), to(2600), to(2800), to(3300)]).toEqual(['ok', 'care low-top', 'no low-top', 'no low-top']);
  });
  it('is checked at the heights where it is flown', () => {
    /* 20 units before the landing the wing is at 1,500 m, over the ground at 1,200 m */
    const zoneFrom = (floor: number, ceiling: number): string =>
      inWords(
        until(10, {
          change: {
            zones: [zoneOn(square([x + 140, y], 4), { floor: sea(floor), ceiling: sea(ceiling), kind: 'nogo' })]
          }
        })
      );
    expect([zoneFrom(1000, 1500), zoneFrom(1450, 3000), zoneFrom(1900, 3000)]).toEqual([
      'no airspace',
      'no airspace',
      'ok'
    ]);
  });
  it('checks the height of the last glide through a cloud deck', () => {
    const { points } = routeEast([12.1]);
    const layer = over(
      noon({
        speed: 0,
        wet: [[1900, 2450]],
        cover: { all: 0.99, low: 0.99, mid: 0, high: 0 },
        lift: lift(null, 0).lift
      })
    );
    const flight = flyRoute(
      points,
      13,
      options,
      country(([east]) => (east > x + 10 ? layer : FINE))
    );
    const { z, stretch } = passingAt(flight, 4321);
    expect(z).toBeCloseTo(2260, 0);
    expect(inWords(stretch)).toBe('no in-cloud');
  });
  it('checks the entire climb between clear endpoints', () => {
    const layer = over(noon({ speed: 0, wet: [[1900, 2100]], cover: { all: 0.45, low: 0.45, mid: 0, high: 0 } }));
    const flight = flyRoute(
      [KREUZJOCH, EAST],
      13,
      options,
      country(([east]) => (east < x + 10 ? layer : FINE))
    );
    expect(flight.way.slice(0, 2)).toEqual([
      [0, 1260],
      [0, 2800]
    ]);
    expect(inWords(flight)).toBe('care in-cloud');
  });
  it('ends in the cloud on the ground if there is fog at the landing', () => {
    const foggy = over({ ...lift(2900, 2), ground: GROUND, sight: 100 });
    const at = flyRoute(
      [KREUZJOCH, EAST],
      11,
      options,
      country(([to]) => (to - x > FAR - 6 ? foggy : FINE))
    );
    expect(inWords(at)).toBe('no in-cloud');
  });
  it('is drawn without climbs, down to the landing', () => {
    const { way, stretches } = until(10);
    const climbs = way.filter(([metres, z], i) => way[i - 1]?.[0] === metres && z > way[i - 1]![1]);
    expect(climbs).toEqual([[0, 2800]]);
    expect(way.at(-1)).toEqual([expect.closeTo(stretches.at(-1)!.metres + stretches.at(-1)!.length), GROUND + 20]);
    /* the checks have the same heights, but at least 300 m above the ground */
    for (const { heights, metres } of stretches.slice(1))
      expect(heights!.high).toBeCloseTo(Math.max(1500, 2800 - metres / 8), 3);
  });
});

it('has climbs of at least 100 m, 200 m above the ground', () => {
  expect(flyingHeights(GROUND, GROUND + 250)).toEqual({ floor: 1400, low: 1400, high: 1500 });
  expect(flyingHeights(GROUND, null)).toEqual(flyingHeights(GROUND, GROUND));
  expect(flyingHeights(GROUND, 2800)).toEqual({ floor: 1400, low: 1800, high: 2700 });
  /* a wing that comes from higher lift stays higher */
  expect(flyingHeights(GROUND, 2800, 3000, 110)).toEqual({ floor: 1400, low: 2890, high: 3000 });
});
describe('missing data', () => {
  it('make a route unknown if the air is missing', () => {
    expect(say(null)).toBe('unknown missing');
    expect(say(over(lift(2800, null)))).toBe('unknown missing');
    expect(say(over(lift(null, 2)))).toBe('unknown missing');
    expect(say(over(noon({ speed: 0, rain: null })))).toBe('unknown missing');
    expect(say(over({ ...noon(), u: null, v: null, levels: [] }))).toBe('unknown missing');
  });
  it('do not hide a no', () => {
    expect(say(over({ ...noon(), u: null, v: null, levels: [], storm: 3 }))).toBe('no storm');
    expect(say(over(lift(null, 0)))).toBe('no no-lift');
  });
  it('make it incomplete if airspace, hazard checks or gusts are missing, with the reason', () => {
    expect(say(FINE, { hasAllZones: false })).toBe('ok? air-unchecked');
    expect(say(over(noon({ speed: 0, risks: null })))).toBe('ok? storm-unchecked');
    expect(say(over(noon({ speed: 0, gust: null })))).toBe('ok? gust-unchecked');
    expect(say(over(noon({ speed: 0, rough: 'outlook' })))).toBe('ok? outlook');
  });
  it('have the same effect on one stretch and on all', () => {
    const unchecked = over(noon({ speed: 0, risks: null }));
    expect(say((_at, t) => (t > 11.8 ? unchecked : FINE))).toBe('ok? storm-unchecked');
  });
});

describe('the launch at the start', () => {
  const from = (launch: Partial<Settled>, air = FINE) => fly(air, { launch: { ...FIRM, ...launch } });
  it('decides if it is a no', () => {
    const { verdict, reason, worst } = from({ verdict: 'no', reason: 'behind' }, over(noon({ speed: 0, storm: 3 })));
    expect([verdict, reason, worst!.middle, worst!.metres]).toEqual(['no', 'behind', KREUZJOCH, 0]);
  });
  it('adds its warnings, and is as incomplete as on its own page', () => {
    const words = (launch: Partial<Settled>) => {
      const { verdict, reason, soft } = from(launch);
      return [verdict, reason, soft];
    };
    expect(words({ verdict: 'care', reason: 'across' })).toEqual(['care', 'across', false]);
    expect(words({ verdict: 'unknown', reason: 'missing', soft: true })).toEqual(['unknown', 'missing', true]);
    expect(words({ reason: 'lee-unchecked', soft: true })).toEqual(['ok', 'lee-unchecked', true]);
    expect(words({})).toEqual(['ok', null, false]);
  });
  it('does not decide if a stretch has a stronger warning', () => {
    const grows = over(noon({ speed: 0, risks: { ...QUIET, grows: true } }));
    expect(from({ verdict: 'care', reason: 'across' }, grows).reason).toBe('storm-grow');
  });
});
