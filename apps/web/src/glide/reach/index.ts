/** The reach on the map: deeper blue is more height in hand, everything outside goes quiet, and over it the line to the goal. */
import type { Stage } from '@av/map';
import type { Glide } from '@av/pilot';
import { light } from '@av/tokens';
import { S } from '../../core/state.ts';
import { glideNow, reachNow } from '../model.ts';
import { pictureOf, VEIL_STYLE } from './picture.ts';

export { REACH_KEY } from './picture.ts';

/** North-west corner and width of the reach, units. */
function squareOf({ at, side, cell, ground }: NonNullable<ReturnType<typeof reachNow>>) {
  const half = (side + 0.5) * cell;
  return { x: at[0] - half, y: at[1] - half, size: ground.n * cell };
}
/** The reach for the ground in 3D. */
export function reachPicture() {
  const map = reachNow();
  return map && { picture: pictureOf(map).bare, ...squareOf(map) };
}

const LINE = { width: 4, rim: 7 };
const DASH = [7, 7];
function drawWay({ path, ok }: Glide, stage: Stage, c: CanvasRenderingContext2D): void {
  c.lineJoin = 'round';
  c.lineCap = 'round';
  c.setLineDash(ok ? [] : DASH);
  c.beginPath();
  path.forEach((at, i) => {
    const [x, y] = stage.at(...at);
    if (i) c.lineTo(x, y);
    else c.moveTo(x, y);
  });
  c.lineWidth = LINE.rim;
  c.strokeStyle = '#fff';
  c.stroke();
  c.lineWidth = LINE.width;
  c.strokeStyle = ok ? '#0f3e9e' : light.no;
  c.stroke();
  c.setLineDash([]);
}
/** Lower than this over the ground on the way is worth a mark, m. */
const TIGHT = 200;
function drawTight({ low, ok }: Glide, stage: Stage, c: CanvasRenderingContext2D): void {
  if (!ok || !low || low.height >= TIGHT) return;
  c.beginPath();
  c.arc(...stage.at(...low.at), 5, 0, 2 * Math.PI);
  c.fillStyle = low.height < S.glide.spare ? light.care : '#fff';
  c.fill();
  c.lineWidth = 2.4;
  c.strokeStyle = light.ink;
  c.stroke();
}
const EDGE_PX = 2.6;
export function drawReach(stage: Stage, c: CanvasRenderingContext2D): void {
  const now = glideNow();
  if (!now) return;
  const { map, line } = now;
  const { picture, edge } = pictureOf(map);
  const square = squareOf(map);
  const { w, h } = stage.size;
  const { k } = stage.view;
  const [x, y] = stage.at(square.x, square.y);
  const wide = square.size * k;
  c.imageSmoothingQuality = 'high';
  c.drawImage(picture, x, y, wide, wide);
  c.fillStyle = VEIL_STYLE;
  c.fillRect(0, 0, w, Math.max(0, y));
  c.fillRect(0, y + wide, w, Math.max(0, h - y - wide));
  c.fillRect(0, y, Math.max(0, x), wide);
  c.fillRect(x + wide, y, Math.max(0, w - x - wide), wide);
  /* the edge is drawn in cells, from the middle of the first one */
  const cell = map.cell * k;
  c.save();
  c.translate(x + cell / 2, y + cell / 2);
  c.scale(cell, cell);
  c.lineCap = 'round';
  c.lineWidth = EDGE_PX / cell;
  c.strokeStyle = light.plan;
  c.stroke(edge);
  c.restore();
  if (!line) return;
  drawWay(line, stage, c);
  drawTight(line, stage, c);
}
