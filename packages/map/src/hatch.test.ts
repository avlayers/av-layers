import { expect, it } from 'vitest';
import { recordingCanvas } from '../test/canvas.ts';
import { placesOver, sampleGrid } from './colours.ts';
import { cellsWhere, hatch } from './hatch.ts';

const LOOK = { color: 'grey', width: 1, gap: 10 };

it('joins the cells of a row', () => {
  /* samples 10 apart, with a value on the right of the diagonal and none in the first row */
  const grid = sampleGrid((x, y) => (y > 0 && x > y ? 1 : null), placesOver([0, 0, 39, 19], 8));
  expect(cellsWhere(grid, value => value === 1)).toEqual([
    [12, 4, 44, 12],
    [20, 12, 44, 20],
    [28, 20, 44, 28]
  ]);
});
it('draws lines at the same places for neighbours', () => {
  const endsOver = (...areas: Parameters<typeof hatch>[1]) => {
    const { c, ink } = recordingCanvas();
    hatch(c, areas, LOOK);
    return ink.flatMap(({ points }) => points.map(([x, y]) => (x + y) % LOOK.gap));
  };
  expect(endsOver([3, 5, 43, 45]).length).toBeGreaterThan(8);
  expect(new Set([...endsOver([3, 5, 43, 45]), ...endsOver([43, 5, 71, 45], [17, 45, 71, 61])])).toEqual(new Set([0]));
  expect(endsOver()).toEqual([]);
});
it('draws cross-hatching with a halo when configured', () => {
  const { c, ink } = recordingCanvas();
  hatch(c, [[0, 0, 30, 30]], { color: '#b3261e', width: 1.6, gap: 10, cross: true, halo: '#ffffff', haloWidth: 3.6 });
  expect(ink.length).toBeGreaterThanOrEqual(2);
  expect(ink.some(({ color, width }) => color === '#ffffff' && width === 3.6)).toBe(true);
  expect(ink.some(({ color, width }) => color === '#b3261e' && width === 1.6)).toBe(true);
  const segs = ink.at(-1)!.points;
  /* both +45° (x + y constant) and -45° (x - y constant) diagonals present */
  expect(segs.length).toBeGreaterThan(12);
});
