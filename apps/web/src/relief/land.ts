/** The land as a picture for the ground in 3D, with the colours of the layer or of the reach on it. */
import { landPicture } from '@av/map';
import type { World } from '@av/map/relief';
import type { Box } from '@av/pilot';
import { isDark, S } from '../core/state.ts';
import { drawnColours } from '../map/colours.ts';
import { mapStage } from '../map/MapView.tsx';
import { reachOver } from './plans.ts';

/** Metres in a unit, near enough for shading. */
const UNIT_M = 73;
/** The ground of the map as a picture, where it can be asked for one; the sample can. */
const pictureOf = (box: Box, size: number): HTMLCanvasElement | null => mapStage()?.land?.picture?.(box, size) ?? null;
export const hasPhoto = (): boolean => S.theme === 'sat' && mapStage()?.land?.picture !== undefined;
/** Land by height, out of the heights the view itself stands on: at half the size. */
function painted(world: World, [x0, y0, x1]: Box, size: number): HTMLCanvasElement {
  const side = size / 2;
  const cell = (x1 - x0) / side;
  const heights = Float32Array.from({ length: side * side }, (_, i) =>
    world.land(x0 + ((i % side) + 0.5) * cell, y0 + (Math.floor(i / side) + 0.5) * cell)
  );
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
export function landUnder(world: World, box: Box, size: number): HTMLCanvasElement {
  const canvas = pictureOf(box, size) ?? painted(world, box, size);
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
