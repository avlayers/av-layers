/** Hatching over an area without data. */
import type { Hatching } from '@av/tokens';
import type { ValueGrid } from './colours.ts';
import type { Rect } from './room.ts';

/** The squares around some samples of a grid, joined within a row, in units of the grid. */
export function cellsWhere(
  { x0, y0, step, cols, rows, v }: ValueGrid,
  isIn: (value: number) => boolean
): readonly Rect[] {
  const cells: Rect[] = [];
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const from = i;
      while (i < cols && isIn(v[j * cols + i]!)) i++;
      if (i > from)
        cells.push([x0 + (from - 0.5) * step, y0 + (j - 0.5) * step, x0 + (i - 0.5) * step, y0 + (j + 0.5) * step]);
    }
  return cells;
}
/** Diagonal lines over some rectangles, in px. Their places do not depend on the rectangles, so neighbours have the same lines. */
export function hatch(
  c: CanvasRenderingContext2D,
  areas: readonly Rect[],
  { color, width, gap, cross, halo, haloWidth }: Hatching
): void {
  if (!areas.length) return;
  const [left, top] = [0, 1].map(i => Math.min(...areas.map(area => area[i]!))) as [number, number];
  const [right, bottom] = [2, 3].map(i => Math.max(...areas.map(area => area[i]!))) as [number, number];
  c.save();
  c.beginPath();
  for (const [x0, y0, x1, y1] of areas) c.rect(x0, y0, x1 - x0, y1 - y0);
  c.clip();
  c.beginPath();
  for (let sum = Math.ceil((left + top) / gap) * gap; sum < right + bottom; sum += gap) {
    c.moveTo(sum - top, top);
    c.lineTo(sum - bottom, bottom);
  }
  if (cross) {
    for (let diff = Math.ceil((left - bottom) / gap) * gap; diff < right - top; diff += gap) {
      c.moveTo(diff + top, top);
      c.lineTo(diff + bottom, bottom);
    }
  }
  if (halo && haloWidth) {
    c.strokeStyle = halo;
    c.lineWidth = haloWidth;
    c.stroke();
  }
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
  c.restore();
}
