import { expect, it } from 'vitest';
import { longLines, type Piece } from './shape.ts';

it('leaves out the short remains of a line, also if its pieces are not in order', () => {
  const line: readonly Piece[] = [
    [
      [2, 0],
      [3, 1]
    ],
    [
      [1, 0],
      [0, 1]
    ],
    [
      [1, 0],
      [2, 0]
    ]
  ];
  const rest: Piece = [
    [7, 7],
    [8, 7]
  ];
  expect(new Set(longLines([rest, ...line], 3))).toEqual(new Set(line));
});
