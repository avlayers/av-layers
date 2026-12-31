/** The land of the 3D view as a picture. */
import { landPicture, sampleGrid } from '@av/map';
import type { World } from '@av/map/relief';
import { metresPerUnit, type Box } from '@av/pilot';
import { land, landUnderLayer, plainLand, type LandTheme } from '@av/tokens';
import { S, shownLayer } from '../core/state.ts';
import { mapStage } from '../map/MapView.tsx';
import { hatchLost, lostParts } from './lost.ts';
import { landNow } from '../paint/look.ts';

/** A picture of the ground from the map, if it offers one; the sample does. */
const pictureOf = (box: Box, size: number): HTMLCanvasElement | null => mapStage()?.land?.picture?.(box, size) ?? null;
export const hasPhoto = (): boolean => !!land[S.theme].photo && mapStage()?.land?.picture !== undefined;
/** The satellite pictures of the real map are not for this view. */
function landHere(): LandTheme {
  const own = landNow();
  return own.photo && !hasPhoto() ? (shownLayer() ? landUnderLayer : land)[plainLand] : own;
}
/** By day. */
export const isLandDark = (): boolean => landHere().isDark;
/** Land coloured by the heights of the 3D view, at half the resolution, and hatched where they are not known. */
function painted(world: World, box: Box, size: number): HTMLCanvasElement {
  const [x0, y0, x1] = box;
  const side = size / 2;
  const cell = (x1 - x0) / side;
  const grid = { cols: side, rows: side };
  const places = { x0: x0 + cell / 2, y0: y0 + cell / 2, step: cell, ...grid };
  const { v: heights } = sampleGrid((x, y) => world.land(x, y), places);
  const drawnLand = landPicture({ ...grid, metres: cell * metresPerUnit(y0), heights }, landHere());
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const pen = canvas.getContext('2d')!;
  pen.drawImage(drawnLand, 0, 0, size, size);
  hatchLost(
    pen,
    box,
    size,
    lostParts(box, (x, y) => world.ground(x, y) === null)
  );
  return canvas;
}
/** Without the colours of a layer. */
export const landUnder = (world: World, box: Box, size: number): HTMLCanvasElement =>
  pictureOf(box, size) ?? painted(world, box, size);
