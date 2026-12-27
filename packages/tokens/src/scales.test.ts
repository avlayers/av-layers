import { expect, it } from 'vitest';
import { liftStep, scales, stepOf } from './scales.ts';

it('gives the last step at or below a value', () => {
  const { climb } = scales;
  expect([0.3, 0.35, 0.74, 0.75, 9].map(value => stepOf(climb, value))).toEqual([0, 1, 1, 2, 6]);
  expect([0, 0.35, 0.75, 9].map(liftStep)).toEqual(['1', '1', '2', '6']);
  /* 3.5 has one colour */
  expect([3.44, 3.46, 3.54].map(liftStep)).toEqual(['4', '5', '5']);
});
