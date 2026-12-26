import { expect, it } from 'vitest';
import { liftBlend, liftStep, scales, stepOf } from './scales.ts';

it('gives the last step at or below a value', () => {
  const { climb } = scales;
  expect([0.3, 0.35, 0.74, 0.75, 9].map(value => stepOf(climb, value))).toEqual([0, 1, 1, 2, 6]);
  expect([0, 0.35, 0.75, 9].map(liftStep)).toEqual(['1', '1', '2', '6']);
  /* 3.5 has one colour */
  expect([3.44, 3.46, 3.54].map(liftStep)).toEqual(['4', '5', '5']);
});
it('blends the colours of a gradient evenly between the steps', () => {
  const position = (climb: number): number => {
    const { lift, blend } = liftBlend(climb);
    return Number(lift) + blend / 100;
  };
  expect([0, 0.55, 1.125, 2, 2.5, 3, 4, 5.5, 9].map(position)).toEqual([1, 1, 2, 3, 3.5, 4, 5, 6, 6]);
  const climbs = Array.from({ length: 80 }, (_, i) => i / 10);
  climbs.slice(1).forEach((climb, i) => {
    expect(position(climb) - position(climbs[i]!)).toBeGreaterThanOrEqual(0);
    expect(position(climb) - position(climbs[i]!)).toBeLessThan(0.19);
  });
});
