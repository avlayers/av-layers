import { describe, expect, it } from 'vitest';
import { read, windAt, type Hour } from '@av/sky';
import { blow, noon, QUIET } from '../../test/noon.ts';
import { ground, KREUZJOCH, NEDER, sea, square, zoneOn } from '../../test/zones.ts';
import type { AirZone } from '../airspace.ts';
import type { Settled } from '../call/index.ts';
import type { AirAt } from '../facts.ts';
import type { Pos } from '../geo.ts';
import { kmh, PILOTS } from '../limits.ts';
import { flyingHeights } from './heights.ts';
import { flyRoute, type Country, type Flight, type RouteOptions } from './index.ts';

const GROUND = 1200;
const over = (hour: Hour = noon({ speed: 0 }), change: Partial<AirAt> = {}): AirAt => ({
  air: read(hour),
  dark: false,
  ...change
});
const FINE = over();
type Weather = AirAt | null | Country['airAt'];
/** The same air everywhere, or the air of a function, over level ground unless a test has its own. */
const country = (weather: Weather, groundAt: Country['groundAt'] = () => GROUND): Country => ({
  groundAt,
  airAt: typeof weather === 'function' ? weather : () => weather
});
const FIRM: Settled = { verdict: 'ok', reason: null, soft: false };
const options: RouteOptions = {
  speed: kmh(24),
  overGround: false,
  limits: PILOTS.local,
  zones: [],
  hasAllZones: true,
  launch: FIRM
};
const LINE = [KREUZJOCH, NEDER, KREUZJOCH] as const;
const fly = (weather: Weather, change: Partial<RouteOptions> = {}, groundAt?: Country['groundAt']) =>
  flyRoute(LINE, 11, { ...options, ...change }, country(weather, groundAt));
const inWords = ({ verdict, soft, reason }: Settled): string =>
  [verdict + (soft && verdict !== 'unknown' ? '?' : ''), reason ?? ''].join(' ').trim();
const say = (...flight: Parameters<typeof fly>): string => inWords(fly(...flight));
/** An hour with different lift, m above the sea and m/s. */
const lift = (top: number | null, climb: number | null): Hour =>
  noon({ speed: 0, lift: { ...noon().lift, top, climb } });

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
});

describe('checks of a stretch', () => {
  it.each<readonly [string, AirAt]>([
    ['no rain', over(noon({ speed: 0, rain: 1 }))],
    ['care showers', over(noon({ speed: 0, rain: 0.9 }))],
    ['no showers', over(noon({ speed: 0, risks: { ...QUIET, showers: true } }))],
    ['no storm-near', over(noon({ speed: 0, risks: { ...QUIET, storm: 2 } }))],
    ['care storm-grow', over(noon({ speed: 0, risks: { ...QUIET, grows: true } }))],
    ['no aloft', over(noon({ speed: 0, risks: { ...QUIET, wind: 2 } }))],
    ['care aloft', over(noon({ speed: 0, risks: { ...QUIET, wind: 1 } }))],
    ['care low-cloud', over(noon({ speed: 0, risks: { ...QUIET, lowCloud: true } }))],
    ['no gust-far', over(noon({ speed: 0, gust: kmh(60) }))],
    ['care gust', over(noon({ speed: 0, gust: kmh(35) }))],
    ['care strong', over(lift(2800, 3.2))],
    ['no no-lift', over(lift(1300, 0.1))],
    ['care no-lift', over(lift(2800, 0.4))],
    ['care low-top', over(lift(GROUND + 300, 2))],
    ['no low-top', over(lift(GROUND + 50, 2))],
    ['no low-top', over(lift(GROUND - 200, 2))],
    ['no dark', over(noon({ speed: 0 }), { dark: true })]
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
    /* 0.45 is shown as 0.5 */
    ['climbs that hardly carry', climb(0.46), climb(0.44), 'ok', 'care no-lift'],
    ['climbs that do not carry', climb(0.25), climb(0.24), 'care no-lift', 'no no-lift']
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
  it('wind at the landing, only at the end of the route', () => {
    const valley = (speed: number) => {
      const levels = noon().levels.map(one => ({ ...one, ...blow(0, one.z < 1400 ? speed : 0) }));
      const { reason, worst, stretches } = fly(over({ ...noon({ speed: 0 }), levels }));
      return [reason, stretches.findIndex(({ middle }) => middle === worst?.middle) - stretches.length];
    };
    expect([valley(25), valley(26), valley(40)]).toEqual([
      [null, expect.any(Number)],
      ['landing', -1],
      ['landing-far', -1]
    ]);
  });
  it('headwind', () => {
    const against = (speed: number): string | null =>
      flyRoute([[x, y + 60], KREUZJOCH], 11, options, country(wind(speed))).reason;
    expect([against(12.4), against(12.6)]).toEqual([null, 'headwind']);
  });
  it('wind that lets the wing make no progress, from ahead or from the side', () => {
    /* 22.8 km/h in still air, with climbs of 2 m/s */
    const to = (goal: Pos, speed: number) => {
      const { verdict, reason, stretches } = flyRoute([KREUZJOCH, goal], 11, options, country(wind(speed)));
      return [verdict, reason, Number.isFinite(stretches[0]!.speed)];
    };
    const [north, east]: readonly Pos[] = [
      [x, y - 60],
      [x + 60, y]
    ];
    expect([to(north!, 17.7), to(north!, 17.8)]).toEqual([
      ['care', 'headwind', true],
      ['no', 'wind-far', true]
    ]);
    expect([to(east!, 22.2), to(east!, 22.3)]).toEqual([
      ['ok', null, true],
      ['no', 'wind-far', true]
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
  it('is slower in weak climbs and slightly faster in strong ones', () => {
    const minutes = (climb: number): number => minutesOf(oneWay(WAYS['east']!, over(lift(2800, climb))));
    expect(minutes(1) / minutes(2.25)).toBeCloseTo(1 / 0.75, 3);
    expect(minutes(2.25) / minutes(3)).toBeCloseTo(1.15, 3);
    expect(minutes(5)).toBeCloseTo(minutes(3), 6);
  });
  it('needs no lift for the final glide', () => {
    const { stretches } = oneWay(WAYS['east']!);
    const without = (last: number) =>
      oneWay(WAYS['east']!, ([at]) => (at > stretches.at(-last)!.from[0] ? over(lift(null, 0)) : FINE));
    expect([without(2).verdict, without(3).verdict]).toEqual(['ok', 'no']);
  });
});

it('has climbs of at least 100 m, 200 m above the ground', () => {
  expect(flyingHeights(GROUND, GROUND + 250)).toEqual({ floor: 1400, low: 1400, high: 1500 });
  expect(flyingHeights(GROUND, null)).toEqual(flyingHeights(GROUND, GROUND));
  expect(flyingHeights(GROUND, 2800)).toEqual({ floor: 1400, low: 1800, high: 2700 });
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
  it('make it unsure if airspace, hazard checks or gusts are missing, with the reason', () => {
    expect(say(FINE, { hasAllZones: false })).toBe('ok? air-unchecked');
    expect(say(over(noon({ speed: 0, risks: null })))).toBe('ok? storm-unchecked');
    expect(say(over(noon({ speed: 0, gust: null })))).toBe('ok? gust-unchecked');
    expect(say(over(noon({ speed: 0, rough: true })))).toBe('ok? rough');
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
  it('adds its warnings, and is as unsure as on its own page', () => {
    const words = (launch: Partial<Settled>) => {
      const { verdict, reason, soft } = from(launch);
      return [verdict, reason, soft];
    };
    expect(words({ verdict: 'care', reason: 'across' })).toEqual(['care', 'across', false]);
    expect(words({ verdict: 'unknown', reason: 'unlisted', soft: true })).toEqual(['unknown', 'unlisted', true]);
    expect(words({ reason: 'lee-unchecked', soft: true })).toEqual(['ok', 'lee-unchecked', true]);
    expect(words({})).toEqual(['ok', null, false]);
  });
  it('does not decide if a stretch has a stronger warning', () => {
    const grows = over(noon({ speed: 0, risks: { ...QUIET, grows: true } }));
    expect(from({ verdict: 'care', reason: 'across' }, grows).reason).toBe('storm-grow');
  });
});

describe('airspace along the route', () => {
  const through = (at: Pos, change: Partial<AirZone>): string => say(FINE, { zones: [zoneOn(square(at, 20), change)] });
  it('is a care or a no, depending on its kind, only within the flying height', () => {
    expect(through(NEDER, {})).toBe('care airspace');
    expect(through(NEDER, { kind: 'nogo' })).toBe('no airspace');
    expect(through(NEDER, { kind: 'notice' })).toBe('ok');
    expect(through(NEDER, { kind: 'nogo', ceiling: ground(300) })).toBe('ok');
    expect(through(NEDER, { kind: 'nogo', floor: sea(4000), ceiling: sea(5000) })).toBe('ok');
  });
  it('includes every zone that the line crosses', () => {
    const [x, y] = KREUZJOCH;
    /** A closed zone of 2 units, 140 m, on a line with stretches of 900 m. */
    const past = (east: number, aside: number) => {
      const zones = [zoneOn(square([x + east, y + aside], 1), { kind: 'nogo' })];
      return flyRoute([KREUZJOCH, [x + 200, y]], 11, { ...options, zones }, country(FINE)).reason;
    };
    const along = Array.from({ length: 150 }, (_, i) => 30 + i);
    expect(new Set(along.map(east => past(east, 0.5)))).toEqual(new Set(['airspace']));
    expect(new Set(along.map(east => past(east, 1.5)))).toEqual(new Set([null]));
  });
  it('counts from the ground up at the launch and the landing', () => {
    expect(through(KREUZJOCH, { kind: 'nogo', ceiling: ground(300) })).toBe('no airspace');
    expect(through(KREUZJOCH, { kind: 'nogo', floor: ground(100), ceiling: ground(300) })).toBe('no airspace');
    expect(through(KREUZJOCH, { kind: 'nogo', floor: ground(200), ceiling: ground(300) })).toBe('ok');
  });
  it('is met by a pilot on the ground at the start, at its own height', () => {
    const [x, y] = KREUZJOCH;
    /* the launch is at 1,500 m, over a valley at 1,200 m */
    const groundAt: Country['groundAt'] = ([at]) => (at - x < 1 ? 1500 : GROUND);
    const zones = [zoneOn(square(KREUZJOCH, 1), { floor: sea(1450), ceiling: sea(1600), kind: 'nogo' })];
    const { reason } = flyRoute([KREUZJOCH, [x + 60, y]], 11, { ...options, zones }, country(FINE, groundAt));
    expect(reason).toBe('airspace');
  });
  it('counts overlapping zones once', () => {
    const [low, high] = [sea(GROUND + 300), sea(GROUND + 1000)];
    const same = Array.from({ length: 4 }, () => zoneOn(square(NEDER, 20), { floor: low, ceiling: high }));
    expect(say(over(lift(2900, 2)), { zones: same })).toBe('ok');
  });
});

describe('the ground along the route', () => {
  const [x, y] = KREUZJOCH;
  const EAST: Pos = [x + 60, y];
  const sayOver = (groundAt: Country['groundAt'], hour: Hour = lift(2300, 2), zones: readonly AirZone[] = []): string =>
    inWords(flyRoute([KREUZJOCH, EAST], 11, { ...options, zones }, country(over(hour), groundAt)));
  /** A ridge 140 m wide between two valleys. */
  const ridge =
    (height: number, from = 27): Country['groundAt'] =>
    ([at]) =>
      at - x > from && at - x < from + 2 ? height : GROUND;
  it('counts with its highest places, wherever they are', () => {
    expect([sayOver(ridge(1800)), sayOver(ridge(1801)), sayOver(ridge(2160))]).toEqual([
      'ok',
      'care low-top',
      'no low-top'
    ]);
    expect(new Set(Array.from({ length: 40 }, (_, i) => sayOver(ridge(2160, 5 + i / 2))))).toEqual(
      new Set(['no low-top'])
    );
    const cloudy = noon({ speed: 0, wet: [[2000, 2600]], cover: { all: 0.9, low: 0.9, mid: 0, high: 0 } });
    expect([sayOver(ridge(GROUND), cloudy), sayOver(ridge(1900), cloudy)]).toEqual(['ok', 'no in-cloud']);
  });
  it('raises and lowers airspace with limits above the ground', () => {
    const beside = square([x + 28, y], 6);
    /* from 1,800 m in the valley: closed for a wing over the ridge, which is 200 m above it and 700 m above the valley */
    const above = [zoneOn(beside, { floor: ground(600), ceiling: ground(3000), kind: 'nogo' })];
    expect([GROUND, 1700].map(height => sayOver(ridge(height), lift(2300, 2), above))).toEqual(['ok', 'no airspace']);
    /* up to 1,500 m in the valley, and up to 2,000 m on the ridge */
    const below = [zoneOn(beside, { ceiling: ground(300), kind: 'nogo' })];
    expect([GROUND, 1700].map(height => sayOver(ridge(height), lift(2300, 2), below))).toEqual(['ok', 'no airspace']);
  });
  it('makes a route unknown where it is not known', () => {
    expect(sayOver(([at]) => (at - x > 30 && at - x < 31 ? null : GROUND))).toBe('unknown missing');
  });
  it('has the worst airspace of the start and the way', () => {
    const open = zoneOn(square(KREUZJOCH, 3), { name: 'open' });
    const closed = zoneOn(square([x + 8, y], 3), { name: 'closed', kind: 'nogo', floor: sea(1300) });
    expect(sayOver(() => GROUND, lift(2900, 2), [open, closed])).toBe('no airspace');
  });
});
