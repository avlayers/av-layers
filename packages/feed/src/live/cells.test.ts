import { expect, it } from 'vitest';
import type { Grid } from '@av/contracts/geometry';
import { cellAt, keyOf } from './cells.ts';

/** Columns every 90°, and rows every half degree to the south. */
const GRID: Grid = {
  ...{ kind: 'regular-latlon', lon0: 0, lat0: 48, dx: 90, dy: -0.5, width: 4, height: 3 },
  ...{ earthRadiusM: 6_371_229, wrapLongitude: true }
};
const at = (lat: number, lon: number) => {
  const cell = cellAt(GRID, { lat, lon });
  return cell && keyOf(cell);
};

it('is the nearest one, the first of two at the same distance', () => {
  expect([at(47.8, 0), at(47.7, 0), at(47.75, 0)]).toEqual(['0,0', '0,1', '0,0']);
});
it('follows the last column with the first one', () => {
  expect([at(48, 300), at(48, 330), at(48, -10)]).toEqual(['3,0', '0,0', '0,0']);
});
it('does not exist outside of the grid', () => {
  expect(at(49, 0)).toBeNull();
});
