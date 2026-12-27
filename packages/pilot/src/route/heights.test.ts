import { describe, expect, it } from 'vitest';
import { country, fly, GROUND, HIGHEST, lift, options, over, routeEast } from '../../test/routes.ts';
import { distance, lengthOf } from '../geo.ts';
import { flyRoute, passingAt } from './index.ts';

const { ratio } = options.wing;
/** The greatest loss on a stretch, m. */
const STRETCH = 900 / ratio;
describe('the heights that are drawn', () => {
  it.each([[[20.8, 2.7, 2]], [[25.3, 6.2, 27]], [[1, 1, 1, 17]], [[12, 12, 12]]])(
    'go forward and lose what the wing loses, with legs of %j km',
    legs => {
      const { way, metres: length } = routeEast(legs).flown;
      expect(way.at(-1)![0]).toBeCloseTo(length, 3);
      for (const [i, [metres, z]] of way.entries()) {
        const before = way[i - 1];
        if (!before || i === way.length - 1) continue;
        expect(metres).toBeGreaterThanOrEqual(before[0]);
        if (metres > before[0]) expect(before[1] - z).toBeCloseTo((metres - before[0]) / ratio, 3);
      }
    }
  );
  it('use 900 m of the lift, and all of it on the last glide', () => {
    const { way } = routeEast([20, 3, 9]).flown;
    const climbs = way.flatMap(([metres, z], i) => (way[i - 1]?.[0] === metres ? [[way[i - 1]![1], z] as const] : []));
    expect(climbs.length).toBeGreaterThan(2);
    for (const [from, to] of climbs.slice(1)) {
      expect(to).toBe(HIGHEST);
      expect(HIGHEST - 900 - from).toBeGreaterThan(0);
      expect(HIGHEST - 900 - from).toBeLessThan(STRETCH);
    }
    /* the last glide ends 50 m or more above the landing; the picture ends at the landing */
    const [metres] = way.findLast(([, z]) => z === HIGHEST)!;
    expect(HIGHEST - (way.at(-1)![0] - metres) / ratio).toBeGreaterThan(GROUND + 50);
    expect(way.at(-1)![1]).toBe(GROUND + 20);
  });
  it('have climbs only where there is lift, and are above the ground everywhere', () => {
    const { points } = routeEast([40]);
    const still = points[0]![0] + 100;
    const { way, stretches } = flyRoute(
      points,
      13,
      options,
      country(([x]) => over(x < still ? undefined : lift(null, 0)))
    );
    const climbs = way.filter(([metres, z], i) => way[i - 1]?.[0] === metres && z > way[i - 1]![1]);
    const inLift = stretches.filter(({ top }) => top !== null).map(({ metres }) => metres);
    expect([inLift.length > 1, inLift.length < stretches.length - 5]).toEqual([true, true]);
    expect(climbs.filter(([metres]) => !inLift.includes(metres))).toEqual([]);
    expect(Math.min(...way.map(([, z]) => z))).toBeGreaterThan(GROUND);
  });
});
describe('a place on the way', () => {
  it('has its position, its time and the height of the wing', () => {
    const { points, flown } = routeEast([4, 6]);
    const { times, metres } = flown;
    for (const share of [0, 0.31, 0.5, 1]) {
      const { at, t, z } = passingAt(flown, share * metres);
      expect(distance(points[0]!, at)).toBeCloseTo(share * metres, -1);
      expect(t).toBeCloseTo(times[0]! + share * (times.at(-1)! - times[0]!), 3);
      expect(z).toBeGreaterThan(GROUND);
    }
  });
  it('is reached after the climb there', () => {
    /* climbs start after the same number of stretches, so some of them are at a turnpoint */
    const climbs = Array.from({ length: 60 }, (_, i) => routeEast([2 + i * 0.3, 5, 5])).flatMap(({ points, flown }) => {
      const metres = lengthOf(points.slice(0, 2));
      const at = flown.way.filter(([one]) => Math.abs(one - metres) < 0.01).map(([, z]) => z);
      return at.length > 1 ? [[passingAt(flown, metres).z, Math.max(...at)]] : [];
    });
    expect(climbs.length).toBeGreaterThan(2);
    for (const [here, after] of climbs) expect(here).toBeCloseTo(after!, 6);
  });
  it('has no height without a forecast', () => {
    const { points } = routeEast([10]);
    const middle = (points[0]![0] + points[1]![0]) / 2;
    const half = flyRoute(
      points,
      13,
      options,
      country(([x]) => (x < middle ? over() : null))
    );
    expect([0.2, 0.8].map(share => passingAt(half, share * half.metres).z === null)).toEqual([false, true]);
    expect(passingAt(fly(null), 0).z).toBeNull();
  });
});
