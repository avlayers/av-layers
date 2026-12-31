import { CLIMB_BANDS } from '@av/contracts/units';
import { expect, it } from 'vitest';
import { liftFrom, liftStep, scales, stepOf } from './scales.ts';

it('shares each climb boundary with the Windgram above the marginal lift cutoff', () => {
  expect(scales.climb.steps).toEqual([0.35, 0.75, 1.5, 2.5, 3.5, 4.5]);
  expect(scales.climb.steps.slice(1)).toEqual(CLIMB_BANDS.slice(1).map(band => band.minMps));
  expect(scales.climb.steps.slice(1)).toEqual(CLIMB_BANDS.slice(0, -1).map(band => band.maxMps));
});

it('gives the last step at or below a value', () => {
  const { climb } = scales;
  expect([0.3, 0.35, 0.74, 0.75, 9].map(value => stepOf(climb, value))).toEqual([0, 1, 1, 2, 6]);
  expect([0, 0.35, 0.75, 9].map(liftStep)).toEqual(['1', '1', '2', '6']);
  /* 3.5 has one colour */
  expect([3.44, 3.46, 3.54].map(liftStep)).toEqual(['4', '5', '5']);
  /* also at the edge of an area */
  const edges = climb.steps.slice(1).map(liftFrom);
  expect(edges.map(edge => [edge - 0.001, edge + 0.001].map(liftStep).join())).toEqual([
    '1,2',
    '2,3',
    '3,4',
    '4,5',
    '5,6'
  ]);
});
