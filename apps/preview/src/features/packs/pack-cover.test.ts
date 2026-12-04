import { expect, it } from 'vitest';
import { coverage, covers } from './pack-cover';

const area = (boxes: ReturnType<typeof coverage>) => boxes.reduce((sum, [west, south, east, north]) => sum + (east - west) * (north - south), 0);

it('covers overlapping areas once', () => {
  const cells = coverage([[0, 0, 2, 2], [1, 1, 3, 3], [10, 0, 11, 1]]);
  // Two 2 by 2 boxes sharing a 1 by 1 corner, and one apart.
  expect(area(cells)).toBe(8);
  for (const [index, a] of cells.entries()) for (const b of cells.slice(index + 1)) expect(a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]).toBe(false);
  expect(coverage([])).toEqual([]);
  // Over the antimeridian the box runs east past 180.
  expect(coverage([[179, 0, -179, 1]])).toEqual([[179, 0, 181, 1]]);
});

it('knows a frame the held areas cover between them', () => {
  const held = [[0, 0, 2, 2], [2, 0, 4, 2]] as const;
  expect(covers(held, [1, 0.5, 3, 1.5])).toBe(true);
  expect(covers(held, [0, 0, 4, 2])).toBe(true);
  expect(covers(held, [1, 0.5, 4.5, 1.5])).toBe(false);
  expect(covers(held, [1, 1, 3, 2.5])).toBe(false);
  expect(covers([], [0, 0, 1, 1])).toBe(false);
  // A frame read back from the screen sits a hair off the area it was downloaded as.
  expect(covers([[0, 0, 2, 2]], [-0.00001, 0.000004, 2.00001, 2.000004])).toBe(true);
  expect(covers([[0, 0, 2, 2]], [0.02, 0, 2.02, 2])).toBe(false);
  // A gap between two areas is not covered.
  expect(covers([[0, 0, 1, 2], [1.5, 0, 3, 2]], [0.5, 0.5, 2, 1])).toBe(false);
  expect(covers([[179, 0, -179, 1]], [-179.8, 0.2, -179.2, 0.8])).toBe(true);
});
