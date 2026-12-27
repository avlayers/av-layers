import { describe, expect, it } from 'vitest';
import { lightingOf, towardsSun } from './lighting.ts';
import type { Conditions } from './scene.ts';

const conditions = (own: Partial<Conditions> = {}): Conditions => ({
  sun: { height: 50, from: 180 },
  overcast: 0,
  isDark: false,
  isRaining: false,
  inversion: null,
  layers: [],
  storm: null,
  lines: [0, 0, 0],
  heights: () => [null, null, null],
  ...own
});
const total = (parts: readonly number[]): number => parts.reduce((sum, part) => sum + part, 0);

it.each([
  [90, 0, [1, 0, 0]],
  [180, 0, [0, 0, 1]],
  [270, 0, [-1, 0, 0]],
  [0, 90, [0, 1, 0]]
] as const)('the sun from %s° at a height of %s° is in the direction %s', (from, height, [east, up, south]) => {
  const near = (value: number): number => expect.closeTo(value, 6) as number;
  expect(towardsSun({ from, height })).toEqual([near(east), near(up), near(south)]);
});
describe('the light', () => {
  it('is gone below the horizon and weaker below a grey sky', () => {
    const sunlight = (own: Partial<Conditions>): number => total(lightingOf(conditions(own)).sun);
    expect(sunlight({ sun: { height: -2, from: 290 } })).toBe(0);
    expect(sunlight({ overcast: 1 })).toBeLessThan(sunlight({}) / 4);
  });
  it('is red at sunset', () => {
    const redness = (height: number): number => {
      const [red, , blue] = lightingOf(conditions({ sun: { height, from: 290 } })).sun;
      return red / blue;
    };
    expect(redness(5)).toBeGreaterThan(redness(50) * 1.5);
  });
});
