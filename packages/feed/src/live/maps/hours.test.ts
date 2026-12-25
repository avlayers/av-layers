import { describe, expect, it } from 'vitest';
import type { Level } from '@av/sky';
import { windDown } from './hours.ts';

const level = (z: number, u: number, v = 0): Level => ({ z, temp: null, dew: null, u, v, up: null });
describe('the wind on a slope below the lowest served height', () => {
  it('goes on as it changes just above', () => {
    const { wind, rough } = windDown(1430, level(1844, 12.5), level(1994, 13.9), [1.2, 0]);
    expect(wind[0]).toBeCloseTo(8.6, 1);
    expect(rough).toBe(false);
  });
  it('is never calmer than a 10 m wind that blows the same way', () => {
    expect(windDown(1000, level(1100, 4), level(1250, 9), [3, 1])).toEqual({ wind: [3, 1], rough: false });
  });
  it('is a guess over a valley wind that blows another way', () => {
    const { wind, rough } = windDown(1530, level(1669, 0.7, 0.4), level(1819, 1.1, 0.6), [-3.8, -0.6]);
    expect([wind[0] > 0, rough]).toEqual([true, true]);
  });
  it('does not guess further than half a kilometre', () => {
    expect(windDown(0, level(2000, 12), level(2150, 13), [1, 0]).wind[0]).toBe(9);
  });
});
