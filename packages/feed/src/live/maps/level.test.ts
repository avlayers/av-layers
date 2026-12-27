import { expect, it } from 'vitest';
import type { Grid } from '@av/contracts/geometry';
import { metresPerUnit, xy, type Box } from '@av/pilot';
import { fineCellMetres, selectLiftStride } from '../../../../client/src/client-numeric-mosaic.ts';
import { viewOf } from '../view.ts';
import { leveled, mayAverage } from './level.ts';

const DEGREES = { kind: 'regular-latlon', lon0: -20, lat0: 70, width: 1100, height: 700 } as const;
const [EARTH, STRIDES] = [6_371_229, [1, 2, 4, 8, 16, 32]];
/** A grid of a sixteenth of a degree, like ICON-EU. */
const GRID: Grid = { ...DEGREES, dx: 0.0625, dy: -0.0625, earthRadiusM: EARTH, wrapLongitude: false };
const over = (lat: number): Box => {
  const [x, y] = xy(lat, 11);
  return [x - 500, y - 800, x + 500, y + 800];
};
const strideFor = (lat: number, step: number, isWhole: boolean, before?: number): number =>
  selectLiftStride(
    STRIDES,
    fineCellMetres(GRID),
    leveled(viewOf(over(lat)), step, isWhole).metresPerPixel(GRID),
    before
  );
/** The sides of a cell of the grid in world units. */
function cellAt(lat: number): readonly [across: number, down: number] {
  const [, y] = xy(lat, 11);
  return [0.0625 * 1024, (0.0625 * 111_195) / metresPerUnit(y)];
}
const LATITUDES = [28, 47, 60];

it('has cells so wide that each contains a place, for what must not be missed', () => {
  for (const lat of LATITUDES)
    for (const step of [16, 32, 64, 128, 256, 512]) {
      const stride = strideFor(lat, step, true);
      const narrow = Math.min(...cellAt(lat)) * stride;
      expect(narrow, `${lat}° ${step}`).toBeGreaterThan(step * 0.95);
      if (stride > 1) expect(narrow, `${lat}° ${step}`).toBeLessThan(step * 2.1);
    }
});
it('has about one cell for each place otherwise, and all cells close up', () => {
  for (const lat of LATITUDES) {
    expect([0, 8, 32].map(step => strideFor(lat, step, false))).toEqual([1, 1, 1]);
    for (const step of [128, 256, 512]) {
      const [across, down] = cellAt(lat);
      const size = Math.sqrt(across * down) * strideFor(lat, step, false);
      expect([size > step * 0.65, size < step * 1.5], `${lat}° ${step}`).toEqual([true, true]);
    }
  }
});
it('does not depend on the level of the last request', () => {
  for (const step of [16, 64, 256])
    for (const isWhole of [true, false])
      expect(new Set(STRIDES.map(before => strideFor(47, step, isWhole, before))).size).toBe(1);
});
it('has averaged winds only where two cells are closer together than two places', () => {
  /* a cell is about 78 units wide */
  const from = [0, 100, 150, 160, 400].map(step => mayAverage(GRID, viewOf(over(47)), step));
  expect(from).toEqual([false, false, false, true, true]);
});
