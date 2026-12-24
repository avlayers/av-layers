import type { Level } from '@av/sky';
import { describe, expect, it } from 'vitest';
import { windDown } from './hours.ts';

const level = (z: number, u: number, v = 0): Level => ({ z, temp: null, dew: null, u, v, up: null });
describe('the wind on a slope below the lowest served height', () => {
  it('goes on as it changes just above', () => {
    expect(windDown(1430, level(1844, 12.5), level(1994, 13.9), [1.2, 0])[0]).toBeCloseTo(8.6, 1);
  });
  it('is never calmer than the 10 m wind, and never turns round', () => {
    expect(windDown(1000, level(1100, 4), level(1250, 9), [3, 0])).toEqual([3, 0]);
    expect(windDown(1000, level(1100, 4, 1), level(1250, 14, 1), [0, 2])).toEqual([0, 2]);
  });
  it('does not guess further than half a kilometre', () => {
    expect(windDown(0, level(2000, 12), level(2150, 13), [1, 0])[0]).toBe(9);
  });
});
