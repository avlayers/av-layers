import { expect, it } from 'vitest';
import { liftBlend, liftStep, scales, stepOf } from './scales.ts';

it('a value has reached the last step at or below it', () => {
  const { climb } = scales;
  expect([0.4, 0.5, 1.4, 1.5, 9].map(value => stepOf(climb, value))).toEqual([0, 1, 1, 2, 5]);
  expect([0, 0.4, 0.5, 9].map(liftStep)).toEqual(['1', '1', '1', '5']);
});
it('the colour of a gradient changes evenly between the steps', () => {
  const position = (climb: number): number => {
    const { lift, blend } = liftBlend(climb);
    return Number(lift) + blend / 100;
  };
  expect([0, 1, 1.5, 2, 3, 4.25, 6, 9].map(position)).toEqual([1, 1, 1.5, 2, 3, 4, 5, 5]);
  const climbs = Array.from({ length: 80 }, (_, i) => i / 10);
  climbs.slice(1).forEach((climb, i) => {
    expect(position(climb) - position(climbs[i]!)).toBeGreaterThanOrEqual(0);
    expect(position(climb) - position(climbs[i]!)).toBeLessThan(0.12);
  });
});
