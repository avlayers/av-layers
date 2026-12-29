/** What is below a route: airspace, and the ground. */
import { describe, expect, it } from 'vitest';
import type { Hour } from '@av/sky';
import { mix } from '@av/sky/math';
import { inWords, noon } from '../../test/noon.ts';
import { country, GROUND, lift, options, over, say, type Weather } from '../../test/routes.ts';
import { ground, KREUZJOCH, NEDER, sea, square, zoneOn } from '../../test/zones.ts';
import type { AirZone } from '../airspace.ts';
import { wayReason } from '../call/index.ts';
import type { Country } from '../country.ts';
import { distance, type Pos } from '../geo.ts';
import { heightOn } from './heights.ts';
import { flyRoute, type Flight } from './index.ts';

const FINE = over();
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
  it('counts from the ground up at the launch and the landing, and in the climb', () => {
    expect(through(KREUZJOCH, { kind: 'nogo', ceiling: ground(300) })).toBe('no airspace');
    expect(through(KREUZJOCH, { kind: 'nogo', floor: ground(100), ceiling: ground(300) })).toBe('no airspace');
    expect(through(KREUZJOCH, { kind: 'nogo', floor: ground(400), ceiling: ground(600) })).toBe('no airspace');
    expect(through(KREUZJOCH, { kind: 'nogo', floor: ground(1700), ceiling: ground(2000) })).toBe('ok');
  });
  it('is met by a pilot on the ground at the start, at its own height', () => {
    const [x, y] = KREUZJOCH;
    /* the launch is at 1,500 m, over a valley at 1,200 m */
    const groundAt: Country['groundAt'] = ([at]) => (at - x < 1 ? 1500 : GROUND);
    const zones = [zoneOn(square(KREUZJOCH, 1), { floor: sea(1450), ceiling: sea(1600), kind: 'nogo' })];
    const { worst } = flyRoute([KREUZJOCH, [x + 60, y]], 11, { ...options, zones }, country(FINE, groundAt));
    expect(wayReason(worst!)).toBe('CTR');
  });
  describe('that leaves enough height', () => {
    const [x, y] = KREUZJOCH;
    /** 3 km wide, on a way of 13 km to the east. */
    const [WEST, EAST] = [70, 112];
    const past = (change: Partial<AirZone>, air: Weather = FINE, to = 180, ratio = options.wing.ratio) => {
      const zones = [zoneOn(square([x + (WEST + EAST) / 2, y], (EAST - WEST) / 2), { kind: 'nogo', ...change })];
      const wing = { ...options.wing, ratio };
      return flyRoute([KREUZJOCH, [x + to, y]], 11, { ...options, wing, zones }, country(air));
    };
    /** The heights that are drawn inside the zone. */
    const inside = ({ way, metres }: Flight, to = 180): readonly number[] =>
      Array.from({ length: 200 }, (_, i) => mix(WEST, EAST, i / 199)).map(at => heightOn(way, (at / to) * metres));
    it('is passed below it, 100 m away', () => {
      const flown = past({ floor: sea(2000), ceiling: sea(5000) });
      expect(flown.verdict).toBe('ok');
      expect(Math.max(...inside(flown))).toBeCloseTo(1900, 0);
      expect(Math.max(...flown.way.map(([, z]) => z))).toBeGreaterThan(2400);
    });
    it('is passed above it', () => {
      const flown = past({ ceiling: sea(2000) });
      expect(flown.verdict).toBe('ok');
      expect(Math.min(...inside(flown))).toBeGreaterThanOrEqual(2000);
    });
    it('is passed above it on the last glide too', () => {
      for (const ratio of [8, 10, 13]) {
        const flown = past({ ceiling: sea(2000) }, FINE, 125, ratio);
        expect(flown.verdict).toBe('ok');
        expect(Math.min(...inside(flown, 125))).toBeGreaterThanOrEqual(2000);
      }
    });
    it('is met from where the wing glides into it', () => {
      const { worst, way } = past({ ceiling: sea(2000) }, FINE, 110);
      expect(worst).toMatchObject({ verdict: 'no', reason: 'airspace' });
      const { metres, length } = worst!;
      expect(metres).toBeLessThan(distance([x, y], [x + 105, y]));
      expect(heightOn(way, metres)).toBeGreaterThan(2000);
      expect(heightOn(way, metres + length)).toBeLessThan(2000);
    });
    it('ends the last glide earlier', () => {
      /* lift only before the zone: from 2,800 m the landing is in reach, from below the zone it is not */
      const air: Weather = ([at]) => over(lift(at - x < WEST - 10 ? 2900 : null, at - x < WEST - 10 ? 2 : 0));
      expect(inWords(past({ floor: sea(4000), ceiling: sea(5000) }, air))).toBe('ok');
      expect(inWords(past({ floor: sea(1900), ceiling: sea(5000) }, air))).toBe('no no-lift');
    });
  });
  describe('a shelf with a wider band above than below', () => {
    const [x, y] = KREUZJOCH;
    const shelf = (east: number, change: Partial<AirZone> = {}) =>
      zoneOn(square([x + east, y], 22), { kind: 'nogo', floor: sea(2000), ceiling: sea(2300), ...change });
    const high = over(lift(4200, 2));
    const across = (zones: readonly AirZone[], weather: Weather = high, hasAllZones = true) =>
      flyRoute([KREUZJOCH, [x + 180, y]], 11, { ...options, zones, hasAllZones }, country(weather));
    it.each([0, 90, 180])('stays under the shelf at %i without crossing it to climb or land', east => {
      const air: Weather = ([at]) => (east === 90 && at - x < east ? FINE : high);
      const flown = across([shelf(east)], air);
      expect(flown.verdict).toBe('ok');
      const inside = flown.way.filter(([m]) => Math.abs((m * 180) / flown.metres - east) <= 22);
      expect(Math.max(...inside.map(([, z]) => z))).toBeLessThanOrEqual(1900);
      expect(flown.way.some(([m, z], i, way) => i > 0 && m === way[i - 1]![0] && z < way[i - 1]![1])).toBe(false);
    });
    it.each([1720, 2000])('keeps the setback as lift falls near the %i m floor', floor => {
      const flown = across([shelf(0, { floor: sea(floor) })], ([at]) =>
        at - x >= 10 ? over(lift(floor + 99, 2)) : high
      );
      expect(flown.verdict).toBe('ok');
      expect(heightOn(flown.way, flown.metres / 15)).toBeCloseTo(floor - 100);
    });
    it('requires room above the highest terrain throughout the crossing', () => {
      const air: Weather = ([at]) => (at - x >= 10 ? over(lift(2099, 2)) : high);
      const ridge: Country['groundAt'] = ([at]) => (at - x > 14 && at - x < 19 ? 1500 : GROUND);
      const flown = flyRoute([KREUZJOCH, [x + 180, y]], 11, { ...options, zones: [shelf(0)] }, country(air, ridge));
      expect(inWords(flown)).toBe('no airspace');
    });
    it('allows rounding in the glide to a landing beneath the shelf', () => {
      const wing = { ...options.wing, ratio: 11 };
      const flown = flyRoute([KREUZJOCH, [x + 170, y]], 11, { ...options, wing, zones: [shelf(170)] }, country(high));
      expect(flown.verdict).toBe('ok');
    });
    it('recomputes wind and arrival below an AGL shelf and keeps the later overflight', () => {
      const air = over(noon({ speed: 9, from: 270, aloft: 0, lift: lift(4200, 2).lift }));
      const zones = [shelf(0, { kind: 'ctl', floor: ground(800) }), shelf(110)];
      const flown = across(zones, air);
      const below = across([{ ...zones[0]!, ceiling: sea(5000) }, zones[1]!], air);
      expect(flown.verdict).toBe('ok');
      expect(flown.times).toEqual(below.times);
      expect(flown.way).toEqual(below.way);
      expect(heightOn(flown.way, (flown.metres * 110) / 180)).toBeGreaterThan(2300);
    });
    it('keeps the original crossing if the lower glide loses the forecast before landing', () => {
      const wind = over(noon({ speed: 9, from: 90, aloft: 0, lift: lift(4200, 2).lift }));
      const until = (across([], wind).times[1]! + across([shelf(0, { ceiling: sea(5000) })], wind).times[1]!) / 2;
      expect(inWords(across([shelf(0)], (_, t) => (t > until ? null : wind)))).toBe('no airspace');
    });
    it('keeps a separate controlled crossing on the lower route', () => {
      const ctr = zoneOn(square([x + 100, y], 5), { ceiling: sea(5000) });
      const flown = across([shelf(0), ctr]);
      expect(inWords(flown)).toBe('care airspace');
      expect(flown.worst?.zone).toBe(ctr);
      expect(heightOn(flown.way, 0)).toBe(1900);
    });
    it('rejects a lower glide that would need lift to clear a ridge', () => {
      const dead = over(lift(null, 0));
      const air: Weather = ([at]) => (at - x >= 50 && at - x <= 150 ? dead : high);
      const ridge: Country['groundAt'] = ([at]) => Math.max(GROUND, 1800 - 30 * Math.abs(at - x - 134));
      const zones = [shelf(180, { floor: sea(1720) })];
      expect(across(zones, air).verdict).toBe('ok');
      const flown = flyRoute([KREUZJOCH, [x + 180, y]], 11, { ...options, zones }, country(air, ridge));
      expect(inWords(flown)).toBe('no airspace');
    });
    it('keeps real restrictions and incomplete coverage visible', () => {
      expect(inWords(across([shelf(0, { floor: ground(350) })]))).toBe('no airspace');
      expect(across([shelf(0)], high, false).soft).toBe(true);
      expect(inWords(across([shelf(0), shelf(0, { floor: ground(0), ceiling: sea(1800) })]))).toBe('no airspace');
      expect(inWords(across([shelf(0, { kind: 'ctl', floor: ground(350) })]))).toBe('care airspace');
    });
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
    /* a wing from 2,200 m is at 2,060 m there */
    expect([1900, 2050, 2160].map(height => sayOver(ridge(height)))).toEqual(['ok', 'care low-top', 'no low-top']);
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
