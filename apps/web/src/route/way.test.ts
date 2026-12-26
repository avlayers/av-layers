import { describe, expect, it } from 'vitest';
import { lengthOf } from '@av/pilot';
import { GROUND, HIGHEST, routeEast } from '../../../../packages/pilot/test/routes.ts';
import { heightOn, wingOn } from './way.ts';

describe('the heights of a route', () => {
  it('at a turnpoint are those after a climb there', () => {
    /* climbs start after the same number of stretches, so some of them are at a turnpoint */
    const climbs = Array.from({ length: 60 }, (_, i) => routeEast([2 + i * 0.3, 5, 5])).flatMap(({ points, flown }) => {
      const metres = lengthOf(points.slice(0, 2));
      const at = flown.way.filter(([one]) => Math.abs(one - metres) < 0.01).map(([, z]) => z);
      return at.length > 1 ? [[heightOn(flown.way, metres), Math.max(...at)]] : [];
    });
    expect(climbs.length).toBeGreaterThan(2);
    for (const [here, after] of climbs) expect(here).toBeCloseTo(after!, 6);
  });
  it('have the wing in a long glide of the second half', () => {
    const { way, metres: length } = routeEast([20, 3, 9]).flown;
    const [metres, z] = wingOn(way)!;
    expect(metres).toBeGreaterThan(length / 2);
    expect([z > GROUND, z < HIGHEST]).toEqual([true, true]);
  });
});
