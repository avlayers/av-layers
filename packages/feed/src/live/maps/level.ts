/**
 * The level of the tiles for a map that reads a field at places some distance apart. In level n a cell stands for 2ⁿ × 2ⁿ cells of the grid,
 * with the strongest storm and gust or the mean cover and lift of them. So wide views load little, and no storm lies between two places.
 */
import { gridSpacingM, type Grid } from '@av/contracts/geometry';
import { metresPerUnit, xy } from '@av/pilot';
import { geometryOf } from '../cells.ts';
import type { View } from '../view.ts';

/** The narrow side and the mean side of a cell at a place, m. */
function sidesAt(grid: Grid, { lat, lon }: View['middle']): readonly [narrow: number, mean: number] {
  const metrics = geometryOf(grid).rotationAndMetrics(lat, lon);
  const [across, down] = metrics
    ? [metrics.metersPerColumn, metrics.metersPerRow]
    : [gridSpacingM(grid), gridSpacingM(grid)];
  return [Math.min(across, down), Math.sqrt(across * down)];
}
/**
 * The client takes the coarsest level with cells of up to 2 px, and sometimes keeps the one of its last request. With this many cells per px
 * it always takes the same.
 */
const PER_PIXEL = 0.7;
const metresOf = (step: number, { middle: { lat, lon } }: View): number => step * metresPerUnit(xy(lat, lon)[1]);
/** Side of the first averages of the winds, in cells. */
const AVERAGED = 2;
/** Whether averages of the winds are enough for places `step` world units apart. The winds of the cells are the largest tiles of the map. */
export const mayAverage = (grid: Grid, view: View, step: number): boolean =>
  AVERAGED * sidesAt(grid, view.middle)[1] <= metresOf(step, view);
/** The view for places `step` world units apart. With `isWhole` every cell contains one of them, else about as many cells as places are loaded. */
export function leveled(view: View, step: number, isWhole: boolean): View {
  const metres = metresOf(step, view);
  return {
    ...view,
    key: `${view.key}/${step}`,
    metresPerPixel(grid) {
      const [narrow, mean] = sidesAt(grid, view.middle);
      const level = isWhole ? Math.ceil(Math.log2(metres / narrow)) : Math.round(Math.log2(metres / mean));
      return PER_PIXEL * gridSpacingM(grid) * 2 ** Math.max(0, level);
    }
  };
}
