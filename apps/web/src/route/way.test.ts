import { describe, expect, it } from 'vitest';
import { flyingHeights, flyRoute, kmh, lengthOf, PILOTS, step, xy, type Pos } from '@av/pilot';
import { read } from '@av/sky';
import { noon } from '../../../../packages/pilot/test/noon.ts';
import { flownWay, heightOn, wingOn } from './way.ts';

const GROUND = 1500;
/** The top of the lift in `noon`. */
const TOP = noon().lift.top;
const { low, high } = flyingHeights(GROUND, TOP);
const RATIO = 8;
/** A route to the east over level ground, with legs of these lengths, km, and lift up to `top`. */
function route({ legs, top = TOP }: { readonly legs: readonly number[]; readonly top?: number | null }) {
  const hour = noon({ lift: { ...noon().lift, top } });
  const points = legs.reduce<Pos[]>((all, km) => [...all, step(all.at(-1)!, 90, km * 1000)], [xy(47.1, 11.3)]);
  const flown = flyRoute(
    points,
    13,
    {
      ...{ speed: kmh(24), overGround: true, limits: PILOTS.xc, zones: [], hasAllZones: true },
      launch: { verdict: 'ok', reason: null, soft: false }
    },
    { groundAt: () => GROUND, airAt: () => ({ air: read(hour), dark: false }) }
  );
  return { flown, points, way: flownWay(flown, RATIO) };
}
describe('the heights of a route', () => {
  it.each([[[20.8, 2.7, 2]], [[25.3, 6.2, 27]], [[1, 1, 1, 17]], [[12, 12, 12]]])(
    'go forward and lose what the wing loses, with legs of %j km',
    legs => {
      const { flown, way } = route({ legs });
      expect(way.at(-1)![0]).toBeCloseTo(flown.metres, 3);
      for (const [i, [metres, z]] of way.entries()) {
        const before = way[i - 1];
        if (!before || i === way.length - 1) continue;
        expect(metres).toBeGreaterThanOrEqual(before[0]);
        if (metres > before[0]) expect(before[1] - z).toBeCloseTo((metres - before[0]) / RATIO, 3);
      }
    }
  );
  it('stay between the lowest climb and the top of the lift', () => {
    const { way } = route({ legs: [20, 3, 9] });
    const between = way.slice(1, -1).map(([, z]) => z);
    expect(Math.max(...between)).toBe(high);
    expect(Math.min(...between)).toBeGreaterThan(low - 900 / RATIO);
  });
  it('at a turnpoint are those after a climb there', () => {
    /* climbs start after the same number of stretches, so some of them are at a turnpoint */
    const climbs = Array.from({ length: 60 }, (_, i) => route({ legs: [2 + i * 0.3, 5, 5] })).flatMap(
      ({ points, way }) => {
        const metres = lengthOf(points.slice(0, 2));
        const at = way.filter(([one]) => Math.abs(one - metres) < 0.01).map(([, z]) => z);
        return at.length > 1 ? [[heightOn(way, metres), Math.max(...at)]] : [];
      }
    );
    expect(climbs.length).toBeGreaterThan(2);
    for (const [here, after] of climbs) expect(here).toBeCloseTo(after!, 6);
  });
  it('never go below the least height above the ground', () => {
    const { floor } = flyingHeights(GROUND, null);
    const { way } = route({ legs: [20], top: null });
    expect(Math.min(...way.slice(1, -1).map(([, z]) => z))).toBe(floor);
  });
  it('have the wing in a long glide of the second half', () => {
    const { way, flown } = route({ legs: [20, 3, 9] });
    const [metres, z] = wingOn(way)!;
    expect(metres).toBeGreaterThan(flown.metres / 2);
    expect([z > low - 900 / RATIO, z < high]).toEqual([true, true]);
  });
});
