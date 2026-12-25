/** A saved area as a small picture: its land, or the strip along a route. */
import type { Extent } from '@av/feed';
import type { Pos } from '@av/pilot';
import { shapes } from '@av/sky';
import { drawing, path } from '@av/sky/svg';
import { Svg } from '@av/ui';
import { miniLand } from '../map/mini.ts';

const SIZE = 56;
/** Free space around a strip, px. */
const ROOM = 18;
function stripArt(line: readonly Pos[]): string {
  const range = (axis: 0 | 1): readonly [least: number, most: number] => {
    const values = line.map(at => at[axis]);
    return [Math.min(...values), Math.max(...values)];
  };
  const [[x0, x1], [y0, y1]] = [range(0), range(1)];
  const scale = (SIZE - ROOM) / Math.max(x1 - x0, y1 - y0, 1);
  const points = line.map(([x, y]): shapes.Pt => [
    SIZE / 2 + (x - (x0 + x1) / 2) * scale,
    SIZE / 2 + (y - (y0 + y1) / 2) * scale
  ]);
  const d = shapes.polyline(points);
  return path('area-strip', d) + path('area-line', d);
}
function landArt([x0, y0, x1, y1]: Extract<Extent, { readonly box: unknown }>['box']): string {
  return miniLand([(x0 + x1) / 2, (y0 + y1) / 2], SIZE, SIZE, SIZE / (x1 - x0));
}
export const Thumb = ({ extent }: { readonly extent: Extent }) => (
  <Svg
    of={drawing(
      'area-thumb',
      { width: SIZE, height: SIZE },
      'line' in extent ? stripArt(extent.line) : landArt(extent.box)
    )}
  />
);
