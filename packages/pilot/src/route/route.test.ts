import { describe, expect, it } from 'vitest';
import { read, type Hour } from '@av/sky';
import { blow, noon, QUIET } from '../../test/noon.ts';
import { ground, KREUZJOCH, NEDER, sea, square, zoneOn } from '../../test/zones.ts';
import type { AirZone } from '../airspace.ts';
import { distance, type Pos } from '../geo.ts';
import { kmh, PILOTS } from '../limits.ts';
import { flyRoute, simplify, type RouteAir, type RouteOptions } from './index.ts';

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

it("keeps the corners of a finger's line", () => {
  const [ax, ay] = KREUZJOCH;
  const drawn: Pos[] = Array.from({ length: 80 }, (_, i) => (i < 40 ? [ax + i, ay] : [ax + 40, ay + i - 40]));
  const kept = simplify(drawn, 1);
  expect(kept.length).toBeLessThan(8);
  expect(kept[0]).toEqual(drawn[0]);
  expect(distance(KREUZJOCH, NEDER)).toBeGreaterThan(10_000);
});
