import { expect, it } from 'vitest';
import { barbKnots, barbPath } from './wind.ts';

const KNOT = 1852 / 3600;
/** Flags, full and half feathers of a barb. */
function feathers(knots: number): readonly [number, number, number] | null {
  const shape = barbPath(barbKnots(knots * KNOT), 100);
  if (!shape) return null;
  const lengths = [...shape.line.matchAll(/l(\d+)/g)].map(([, long]) => Number(long));
  return [
    shape.flag.split('Z').length - 1,
    lengths.filter(long => long > 30).length,
    lengths.filter(long => long < 30).length
  ];
}
it('a barb has a flag for 50 kt, a feather for 10 and half a feather for 5', () => {
  expect([2, 5, 10, 15, 30, 65].map(feathers)).toEqual([null, [0, 0, 1], [0, 1, 0], [0, 1, 1], [0, 3, 0], [1, 1, 1]]);
});
