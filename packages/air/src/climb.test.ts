import { describe, expect, it } from 'vitest';
import { climbAt, climbIn, dryTopOf, mixedFor, mixedUpTo } from './climb.ts';

const GROUND = 1000;
const TOP = 2800;
const lift = { top: TOP, mixed: mixedFor(TOP, GROUND, 1.5) };
describe('the climb rate by height', () => {
  it('is greatest in the lower third, and 0 at the ground, at the top and outside', () => {
    const heights = Array.from({ length: 200 }, (_, i) => GROUND + (i / 199) * (TOP - GROUND));
    const best = heights.reduce((a, b) => (climbAt(lift, b) > climbAt(lift, a) ? b : a));
    expect(climbAt(lift, best)).toBeCloseTo(1.5, 2);
    expect((best - GROUND) / (TOP - GROUND)).toBeCloseTo(0.3, 1);
    expect([GROUND, TOP, TOP + 1, GROUND - 100].map(z => climbAt(lift, z))).toEqual([0, expect.closeTo(0), 0, 0]);
    expect(climbAt(null, 1500)).toBe(0);
  });
  it('is not 0 at a top that is the base of a cloud', () => {
    expect(climbAt({ ...lift, top: 2000 }, 2000)).toBeGreaterThan(0.5);
    expect(dryTopOf(lift.mixed)).toBeCloseTo(TOP);
  });
  it('is negative above the top of dry thermals', () => {
    expect(climbIn(lift.mixed, TOP + 100)).toBeLessThan(0);
  });
});
it('has no thermals that are weaker than the sink rate', () => {
  expect(mixedUpTo(TOP, GROUND, 0.3)).toBeNull();
  expect(mixedUpTo(GROUND, GROUND, 3)).toBeNull();
});
