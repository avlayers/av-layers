/** Hatching on the ground of the 3D view where something is not known. */
import { cellsWhere, hatch, placesOver, sampleGrid, type Rect } from '@av/map';
import type { Box } from '@av/pilot';
import { drawn, type Hatching } from '@av/tokens';

/** Distance between two samples, in shares of the ground. */
const STEP = 1 / 45;
/** The parts of a square of the ground where something is not known. */
export function lostParts(box: Box, isLost: (x: number, y: number) => boolean): readonly Rect[] {
  const places = placesOver(box, (box[2] - box[0]) * STEP);
  return cellsWhere(
    sampleGrid((x, y) => (isLost(x, y) ? 1 : null), places),
    value => value === 1
  );
}
/** `pen` draws a square picture of the ground in `box`, `size` px wide. */
export function hatchLost(
  pen: CanvasRenderingContext2D,
  [x0, y0, x1]: Box,
  size: number,
  lost: readonly Rect[],
  style: Hatching = drawn.noData
): void {
  const scale = size / (x1 - x0);
  const areas = lost.map(([left, top, right, bottom]) => {
    return [(left - x0) * scale, (top - y0) * scale, (right - x0) * scale, (bottom - y0) * scale] as const;
  });
  hatch(pen, areas, style);
}
