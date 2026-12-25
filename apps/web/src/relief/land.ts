/** The land as a picture for the ground in 3D, with the colours of the layer or of the reach on it. */
import { valueOf } from '@av/feed';
import { landPicture } from '@av/map';
import type { Box } from '@av/pilot';
import { isDark, S } from '../core/state.ts';
import { feed } from '../core/world.ts';
import { drawnColours } from '../map/colours.ts';
import { mapStage } from '../map/MapView.tsx';
import { reachOver } from './plans.ts';

/** Metres in a unit, near enough for shading, and the height of ground nobody knows, m. */
const UNIT_M = 73;
const UNKNOWN_M = 500;
/** Land by height, where the ground of the map cannot be asked for a picture: at half the size. */
function painted([x0, y0, x1, y1]: Box, size: number): HTMLCanvasElement {
  const side = size / 2;
  const cell = (x1 - x0) / side;
  const relief = valueOf(feed().relief([x0, y0, x1, y1], cell * UNIT_M));
  const at = (column: number, row: number): number =>
    relief?.at(x0 + (column + 0.5) * cell, y0 + (row + 0.5) * cell) ?? UNKNOWN_M;
  const heights = Float32Array.from({ length: side * side }, (_, i) => at(i % side, Math.floor(i / side)));
  const ground = {
    cols: side,
    rows: side,
    metres: cell * UNIT_M,
    at: (i: number, j: number) => heights[j * side + i]!
  };
  const land = landPicture(ground, S.theme === 'sat' ? 'stone' : S.theme);
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  canvas.getContext('2d')!.drawImage(land, 0, 0, size, size);
  return canvas;
}
/** A picture that lies on a part of the map. */
interface Overlay {
  readonly picture: CanvasImageSource;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
export function landUnder(box: Box, size: number): HTMLCanvasElement {
  const canvas = mapStage()?.land?.picture?.(box, size) ?? painted(box, size);
  const pen = canvas.getContext('2d')!;
  const scale = size / (box[2] - box[0]);
  const lay = ({ picture, x, y, w, h }: Overlay): void => {
    pen.drawImage(picture, (x - box[0]) * scale, (y - box[1]) * scale, w * scale, h * scale);
  };
  const reach = reachOver();
  const colours = reach ? null : drawnColours();
  if (reach) lay({ ...reach, w: reach.size, h: reach.size });
  if (colours) {
    pen.globalCompositeOperation = isDark() ? 'source-over' : 'multiply';
    pen.globalAlpha = S.map.fade;
    lay(colours);
  }
  return canvas;
}
