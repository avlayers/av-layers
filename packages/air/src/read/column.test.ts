import { describe, expect, it } from 'vitest';
import { hour, levelsAt } from '../../test/make.ts';
import { RULES } from '../rules.ts';
import { airAt, bands, bandsOver, column, isSparseWind, jump, lapse, strongestWind, windAt } from './column.ts';

describe('column of air', () => {
  it('starts with the values at the ground and skips levels close to it', () => {
    const levels = levelsAt([590, 21, 9], [612, 20, 9], [613, 19, 9], [900, 17, 8]);
    const all = column(hour(12, { temp: 22, dew: 10, u: 1, v: 2, levels }));
    expect(all.map(({ z }) => z)).toEqual([602, 613, 900]);
    expect(all[0]).toEqual({ z: 602, temp: 22, dew: 10, u: 1, v: 2, up: null });
  });
  it('has a lapse rate in °C per km', () => {
    const [low, high] = levelsAt([1000, 20, 5], [1500, 15.1, 5]);
    expect(lapse(low!, high!)).toBeCloseTo(-9.8);
    expect([lapse(high!, low!), lapse(low!, low!), lapse(low!, { ...high!, temp: null })]).toEqual([null, null, null]);
  });
});

describe('layers of a value', () => {
  const steps = levelsAt([1000, 0, 0], [1100, 0, 0], [1200, 0, 0], [1300, 0, 0], [1400, 0, 0]);
  const strengths = (...of: (number | null)[]) => bands(steps, below => of[(below.z - 1000) / 100] ?? null, 100);
  it('extend from level to level with the strength of their strongest part', () => {
    expect(strengths(null, 2, 5)).toEqual([{ lo: 1100, hi: 1300, value: 5 }]);
    expect(strengths()).toEqual([]);
  });
  it('are joined across a small gap', () => {
    expect(strengths(3, null, 2)).toEqual([{ lo: 1000, hi: 1300, value: 3 }]);
    expect(strengths(3, null, null, 2)).toEqual([
      { lo: 1000, hi: 1100, value: 3 },
      { lo: 1300, hi: 1400, value: 2 }
    ]);
  });
  it('end exactly where the value crosses the threshold', () => {
    /* increases to 1 at 1,250 m and decreases again; unknown above 1,390 m */
    const hill = (z: number): number | null => (z > 1390 ? null : 1 - Math.abs(z - 1250) / 100);
    expect(bandsOver(steps, hill, 0.2)).toEqual([
      { lo: expect.closeTo(1170, 0), hi: expect.closeTo(1300, 0), value: 0.5 }
    ]);
    expect(bandsOver(steps, z => z / 1000, 1.25)).toEqual([{ lo: expect.closeTo(1250, 0), hi: 1400, value: 1.4 }]);
    expect(bandsOver(steps, z => 2 - z / 1000, 0.75)).toEqual([{ lo: 1000, hi: expect.closeTo(1250, 0), value: 1 }]);
    expect(bandsOver(steps, () => 0.1, 0.2)).toEqual([]);
  });
});

describe('values at a height', () => {
  /* ground at 600 m with 2 m/s from the west, 6 m/s at 900 m, 10 m/s from the south at 1,200 m */
  const windy = hour(12, { u: 2, v: 0, temp: 20, dew: 20, levels: levelsAt([900, 15, 7, 6, 0], [1200, 12, 5, 0, 10]) });
  it('interpolate the wind between levels, and towards the 10 m wind below them', () => {
    expect(windAt(windy, 751)).toMatchObject({ u: expect.closeTo(4), v: 0, from: expect.closeTo(270) });
    expect([windAt(windy, 500)!.speed, windAt(windy, 1200)!.from]).toEqual([2, expect.closeTo(180)]);
    expect([windAt(windy, 1351), windAt(hour(12, { u: null, v: null, levels: [] }), 700)]).toEqual([null, null]);
  });
  it('flags launch-height wind interpolated between the surface and a single level aloft', () => {
    const sparse = hour(12, { u: -2, v: 0, levels: levelsAt([1350, 10, 5, -3, 0]) });
    expect([isSparseWind(sparse, 630), isSparseWind(sparse, 1000)]).toEqual([true, true]);
    expect([isSparseWind(sparse, 602), isSparseWind(sparse, 550), isSparseWind(sparse, 1350)]).toEqual([
      false,
      false,
      false
    ]);
    expect(isSparseWind(windy, 751)).toBe(false);
    expect(isSparseWind(hour(12, { u: null, v: null, levels: sparse.levels }), 751)).toBe(false);
    expect(isSparseWind(hour(12, { u: -2, v: 0, levels: [] }), 630)).toBe(false);
  });
  it('include the levels within a layer for the strongest wind', () => {
    expect(strongestWind(windy, 700, 1100)).toBeCloseTo(Math.hypot(2, 6.667), 1);
    expect(strongestWind(windy, 800, 1000)).toBeCloseTo(6);
    expect(strongestWind(hour(12, { u: null, v: null, levels: [] }), 700, 900)).toBeNull();
  });
  it('have the change in wind between 50 and 300 m for a tow line', () => {
    const climb = (z: number): number => 2 + (4 * (z - 602)) / 298;
    expect(jump(windy, 600)).toBeCloseTo(climb(900) - climb(650));
    expect(jump(hour(12, { levels: [] }), 600)).toBeNull();
  });
  it('have a humidity where the dew point is known', () => {
    expect(airAt(windy, 602)).toEqual({ temp: 20, dew: 20, rh: 1 });
    expect(airAt(windy, 900)!.rh).toBeCloseTo(0.587, 2);
    expect(airAt(hour(12, { dew: null, levels: [] }), 602)).toMatchObject({ dew: null, rh: null });
    expect(airAt(windy, 3000)).toBeNull();
  });
});
it('has a jump in the wind for towing above calm ground, but not in steady wind', () => {
  const calm = hour(8, {
    knots: [
      [60, 12, 6, 1, 0],
      [150, 11, 6, 5, 0],
      [300, 11, 6, 9, 0],
      [1500, 4, -2, 10, 0]
    ]
  });
  const steady = hour(13);
  expect(jump(calm, calm.ground)).toBeGreaterThan(RULES.towJump);
  expect(jump(steady, steady.ground)).toBeLessThan(RULES.towJump);
});
