import { describe, expect, it } from 'vitest';
import { GROUND, HIGHEST, options, routeEast } from '../../test/routes.ts';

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
});
