import { expect, it } from 'vitest';
import { weatherTime } from './time.ts';

it('has the air of the nearest hour and the rain of the later one, so the weather changes at half past', () => {
  expect([13, 13.01, 13.49, 13.5, 13.99].map(weatherTime)).toEqual([13, 13.25, 13.25, 14, 14]);
});
