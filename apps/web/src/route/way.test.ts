import { expect, it } from 'vitest';
import { flownPath } from './way.ts';

/** Heights of the corners of a path, px. */
const heightsOf = (path: string): readonly number[] =>
  [...path.matchAll(/[ML][\d.-]+ ([\d.-]+)/g)].map(([, y]) => Number(y));

it('draws a climb as a spiral, and a glide as a line', () => {
  const path = flownPath([
    [10, 100],
    [10, 60],
    [90, 90]
  ]);
  const heights = heightsOf(path);
  expect(heights.length).toBeGreaterThan(20);
  expect([heights[0], heights.at(-2), heights.at(-1)]).toEqual([100, 60, 90]);
});
