import { expect, it } from 'vitest';
import { barbPath, halfFeathers } from './wind.ts';

/** Flags, full and half feathers of a barb. */
function feathers(speed: number): readonly [number, number, number] | null {
  const shape = barbPath(halfFeathers(speed, 5), 100);
  if (!shape) return null;
  const lengths = [...shape.line.matchAll(/l(\d+)/g)].map(([, long]) => Number(long));
  return [
    shape.flag.split('Z').length - 1,
    lengths.filter(long => long > 30).length,
    lengths.filter(long => long < 30).length
  ];
}
it('a barb has two half feathers in a full one, and five full ones in a flag', () => {
  expect([2, 5, 10, 15, 30, 65].map(feathers)).toEqual([null, [0, 0, 1], [0, 1, 0], [0, 1, 1], [0, 3, 0], [1, 1, 1]]);
});
