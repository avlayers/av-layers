/** Hatching on the ground of the 3D view where something is not known. */
import { cellsWith, hatch, sampleGrid } from '@av/map';
import type { Box } from '@av/pilot';
import { drawn } from '@av/tokens';

/** Distance between two samples, in shares of the ground. */
const STEP = 1 / 45;
/** `pen` draws a square picture of the ground in `box`, `size` px wide. */
export function hatchLost(
  pen: CanvasRenderingContext2D,
  box: Box,
  size: number,
  isLost: (x: number, y: number) => boolean
): void {
  const [x0, y0, x1] = box;
  const scale = size / (x1 - x0);
  const lost = cellsWith(sampleGrid((x, y) => (isLost(x, y) ? 1 : null), box, (x1 - x0) * STEP));
  const areas = lost.map(([left, top, right, bottom]) => {
    return [(left - x0) * scale, (top - y0) * scale, (right - x0) * scale, (bottom - y0) * scale] as const;
  });
  hatch(pen, areas, drawn.noData);
}
