import { expect, it } from 'vitest';
import { sideOf, type Fit } from './slope.ts';

const ALL_AROUND = [0, 45, 90, 135, 180, 225, 270, 315];
it('is that of the slope if nothing else is known', () => {
  const south = { faces: 180 };
  expect([180, 239, 240, 281, 282, 0].map(from => sideOf(from, south))).toEqual([
    'front',
    'front',
    'side',
    'side',
    'behind',
    'behind'
  ]);
  expect(ALL_AROUND.map(from => sideOf(from, { faces: null }))).toEqual(Array(8).fill('front'));
});
it('never contradicts the listed directions of a launch', () => {
  /* a ridge with one launch to the south and one to the north-west, good from there and possible beside it */
  const sectors: readonly Fit[] = [1, 0, 0, 1, 2, 0, 1, 2];
  const sides = ALL_AROUND.map(from => sideOf(from, { faces: 235, sectors }));
  expect(sides).toEqual(['side', 'behind', 'behind', 'side', 'front', 'side', 'front', 'front']);
});
