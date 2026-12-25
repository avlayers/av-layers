import { describe, expect, it } from 'vitest';
import { read, windAt, type Hour } from '@av/sky';
import { blow, noon, QUIET } from '../../test/noon.ts';
import { ground, KREUZJOCH, NEDER, sea, square, zoneOn } from '../../test/zones.ts';
import type { AirZone } from '../airspace.ts';
import type { Pos } from '../geo.ts';
import { kmh, PILOTS } from '../limits.ts';
import { flyRoute, type RouteAir, type RouteOptions } from './index.ts';

const GROUND = 1200;
const over = (hour: Hour = noon({ speed: 0 }), change: Partial<RouteAir> = {}): RouteAir => ({
  air: read(hour),
  ground: GROUND,
  dark: false,
  ...change
});
const FINE = over();
const options: RouteOptions = { speed: kmh(24), overGround: false, limits: PILOTS.local, zones: [], hasAllZones: true };
const LINE = [KREUZJOCH, NEDER, KREUZJOCH] as const;
const fly = (air: RouteAir | null | ((t: number) => RouteAir), change: Partial<RouteOptions> = {}) =>
  flyRoute(LINE, 11, { ...options, ...change }, (_at, t) => (typeof air === 'function' ? air(t) : air));
const say = (...flight: Parameters<typeof fly>): string => {
  const { verdict, soft, reason } = fly(...flight);
  return [verdict + (soft && verdict !== 'unknown' ? '?' : ''), reason ?? ''].join(' ').trim();
};
/** An hour with other lift, m above the sea and m/s. */
const lift = (top: number | null, climb: number | null): Hour =>
  noon({ speed: 0, lift: { ...noon().lift, top, climb } });

describe('flying a route in time', () => {
  it('takes the time the wind leaves it', () => {
    const still = fly(FINE);
    expect(still.minutes).toBeCloseTo(still.metres / kmh(24) / 60, -1);
    expect(still.verdict).toBe('ok');
    const there = (air: RouteAir): number => flyRoute([KREUZJOCH, NEDER], 11, options, () => air).minutes;
    /* Neder lies to the south-west */
    expect(there(over(noon({ from: 225, speed: 11 })))).toBeGreaterThan(there(FINE) * 1.2);
  });
  it('checks every stretch at the hour it is flown', () => {
    const storm = over(noon({ speed: 0, storm: 3 }));
    const flown = fly(t => (t > 11.8 ? storm : FINE));
    expect([flown.verdict, flown.reason]).toEqual(['no', 'storm']);
    expect(flown.worst!.t).toBeGreaterThan(11.8);
  });
});

describe('what stands in the way', () => {
  it.each<readonly [string, RouteAir]>([
    ['no rain', over(noon({ speed: 0, rain: 1 }))],
    ['care rain', over(noon({ speed: 0, rain: 0.9 }))],
    ['no rain', over(noon({ speed: 0, risks: { ...QUIET, showers: true } }))],
    ['care storm', over(noon({ speed: 0, risks: { ...QUIET, grows: true } }))],
    ['no wind', over(noon({ speed: 0, risks: { ...QUIET, wind: 2 } }))],
    ['care wind', over(noon({ speed: 0, risks: { ...QUIET, wind: 1 } }))],
    ['care cloud', over(noon({ speed: 0, risks: { ...QUIET, lowCloud: true } }))],
    ['no no-lift', over(lift(1300, 0.1))],
    ['care no-lift', over(lift(2800, 0.4))],
    ['care low-top', over(lift(GROUND + 300, 2))],
    ['no low-top', over(lift(GROUND + 50, 2))],
    ['no low-top', over(lift(GROUND - 200, 2))],
    ['no dark', over(noon({ speed: 0 }), { dark: true })]
  ])('%s', (said, air) => {
    expect(say(air)).toBe(said);
  });
  it('is a wind at flying height far over the limits of the pilot', () => {
    const windy = (speed: number) =>
      say(over({ ...noon(), levels: noon().levels.map(one => ({ ...one, ...blow(0, speed) })) }));
    expect([windy(5), windy(40)]).toEqual(['ok', 'no wind']);
  });
  it('is a closed layer that ends the lift under it', () => {
    const cover = { all: 0.9, low: 0.9, mid: 0, high: 0 };
    const closed = over(noon({ speed: 0, wet: [[1700, 2100]], cover }));
    expect(fly(closed).stretches[0]!.top).toBeLessThan(1800);
    expect(say(closed)).toBe('care low-top');
  });
});

describe('where a rule begins', () => {
  const room = (metres: number): RouteAir => over(lift(GROUND + metres, 2));
  const climb = (rate: number): RouteAir => over(lift(2800, rate));
  /** Wind from the north at every height, km/h: against the way back. */
  const wind = (speed: number): RouteAir =>
    over({ ...noon(), levels: noon().levels.map(one => ({ ...one, ...blow(0, speed) })) });
  it.each<readonly [string, RouteAir, RouteAir, string, string]>([
    ['height to climb in', room(500), room(499), 'ok', 'care low-top'],
    ['hardly any height', room(150), room(149), 'care low-top', 'no low-top'],
    ['climbs that hardly carry', climb(0.5), climb(0.49), 'ok', 'care no-lift'],
    ['climbs that do not carry', climb(0.25), climb(0.24), 'care no-lift', 'no no-lift'],
    ['wind over the limit for launch', wind(32.9), wind(33.1), 'care headwind', 'care wind'],
    ['wind over the limit for gusts', wind(35.9), wind(36.1), 'care wind', 'no wind']
  ])('%s', (_name, before, after, still, then) => {
    expect([say(before), say(after)]).toEqual([still, then]);
  });
  it('cloud as low as where wings turn back to lift', () => {
    const under = (base: number): string =>
      say(over(noon({ speed: 0, lift: { ...lift(GROUND + base, 2).lift, base: GROUND + base, clouds: 'cumulus' } })));
    expect([under(225), under(224)]).toEqual(['care low-top', 'no cloud']);
  });
  it('wind against the line', () => {
    const [x, y] = KREUZJOCH;
    const against = (speed: number): string | null =>
      flyRoute([[x, y + 60], KREUZJOCH], 11, options, () => wind(speed)).reason;
    expect([against(12.9), against(13.1)]).toEqual([null, 'headwind']);
  });
  it('airspace that leaves too little height to work in', () => {
    const [low, high] = [GROUND + 200, 2900 - 100];
    const left = (metres: number): string =>
      say(over(lift(2900, 2)), {
        zones: [zoneOn(square(NEDER, 20), { floor: sea(low + metres), ceiling: sea(high) })]
      });
    expect([left(320), left(319)]).toEqual(['ok', 'care airspace']);
  });
});

describe('how a route is flown', () => {
  const [x, y] = KREUZJOCH;
  const WAYS: Readonly<Record<string, Pos>> = {
    east: [x + 60, y],
    west: [x - 60, y],
    north: [x, y - 60],
    south: [x, y + 60]
  };
  const oneWay = (to: Pos, air: RouteAir = FINE) => flyRoute([KREUZJOCH, to], 11, options, () => air);
  it('has the wind in the back where it blows to', () => {
    /* 20 km/h from the south-west: to the north and to the east */
    const windy = over(noon({ from: 225, speed: 20 }));
    const push = (way: string): number => oneWay(WAYS[way]!, windy).stretches[0]!.push;
    const share = kmh(20) * Math.SQRT1_2;
    expect(push('east')).toBeCloseTo(share, 3);
    expect(push('north')).toBeCloseTo(share, 3);
    expect(push('west')).toBeCloseTo(-share, 3);
    expect(push('south')).toBeCloseTo(-share, 3);
  });
  it('reads that wind where wings fly: under the top of the lift, and well over the ground', () => {
    const hour = noon();
    const levels = hour.levels.map(level => ({ ...level, ...blow(225, level.z / 100) }));
    const at = (top: number): number => {
      const [stretch] = oneWay(WAYS['east']!, over({ ...hour, levels, lift: { ...hour.lift, top } })).stretches;
      return Math.hypot(...stretch!.wind!);
    };
    expect(at(2500)).toBeCloseTo(windAt({ ...hour, levels }, 2500 - 350)!.speed, 6);
    expect(at(GROUND + 300)).toBeCloseTo(windAt({ ...hour, levels }, GROUND + 250)!.speed, 6);
  });
  it('covers the whole line in even pieces, one after the other', () => {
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
    /* none longer than what one hour of weather stands for */
    expect(metres / stretches.length).toBeLessThanOrEqual(900);
  });
  it('loses time in weak climbs, and gains a little in strong ones', () => {
    const minutes = (climb: number): number => oneWay(WAYS['east']!, over(lift(2800, climb))).minutes;
    expect(minutes(1) / minutes(2.25)).toBeCloseTo(1 / 0.75, 3);
    expect(minutes(2.25) / minutes(3)).toBeCloseTo(1.15, 3);
    expect(minutes(5)).toBeCloseTo(minutes(3), 6);
  });
  it('needs no lift for the glide in to the landing', () => {
    const { stretches } = oneWay(WAYS['east']!);
    const without = (last: number) =>
      flyRoute([KREUZJOCH, WAYS['east']!], 11, options, ([at]) =>
        at > stretches.at(-last)!.from[0] ? over(lift(null, 0)) : FINE
      );
    expect([without(2).verdict, without(3).verdict]).toEqual(['ok', 'no']);
  });
});

describe('something nobody knows', () => {
  it('makes a route unknown when it is the air itself', () => {
    expect(say(null)).toBe('unknown');
    expect(say(over(lift(2800, null)))).toBe('unknown');
    expect(say(over(lift(null, 2)))).toBe('unknown');
    expect(say(over(noon({ speed: 0, rain: null })))).toBe('unknown');
    expect(say(over({ ...noon(), u: null, v: null, levels: [] }))).toBe('unknown');
  });
  it('does not hide what forbids it', () => {
    expect(say(over({ ...noon(), u: null, v: null, levels: [], storm: 3 }))).toBe('no storm');
    expect(say(over(lift(null, 0)))).toBe('no no-lift');
  });
  it('makes it dashed when it is the airspace, or the storms around', () => {
    expect(say(FINE, { hasAllZones: false })).toBe('ok?');
    expect(say(over(noon({ speed: 0, risks: null })))).toBe('ok?');
  });
});

describe('airspace on the way', () => {
  const through = (at: Pos, change: Partial<AirZone>): string => say(FINE, { zones: [zoneOn(square(at, 20), change)] });
  it('asks for care or forbids by its kind, and only where it takes the working height', () => {
    expect(through(NEDER, {})).toBe('care airspace');
    expect(through(NEDER, { kind: 'nogo' })).toBe('no airspace');
    expect(through(NEDER, { kind: 'notice' })).toBe('ok');
    expect(through(NEDER, { kind: 'nogo', ceiling: ground(300) })).toBe('ok');
    expect(through(NEDER, { kind: 'nogo', floor: sea(4000), ceiling: sea(5000) })).toBe('ok');
  });
  it('counts from the ground up where one takes off and lands', () => {
    expect(through(KREUZJOCH, { kind: 'nogo', ceiling: ground(300) })).toBe('no airspace');
    expect(through(KREUZJOCH, { kind: 'nogo', floor: ground(100), ceiling: ground(300) })).toBe('no airspace');
    expect(through(KREUZJOCH, { kind: 'nogo', floor: ground(200), ceiling: ground(300) })).toBe('ok');
  });
  it('takes the same height only once, however many zones lie there', () => {
    const [low, high] = [sea(GROUND + 300), sea(GROUND + 1000)];
    const same = Array.from({ length: 4 }, () => zoneOn(square(NEDER, 20), { floor: low, ceiling: high }));
    expect(say(over(lift(2900, 2)), { zones: same })).toBe('ok');
  });
});
