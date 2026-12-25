/** The reach of a glide on the map, and the path to the goal. */
import { strokeOn, type Stage } from '@av/map';
import type { Glide } from '@av/pilot';
import { drawn, fade } from '@av/tokens';
import { glideNow, lowPlace, reachNow } from '../model.ts';
import { pictureOf } from './picture.ts';

export { reachKey } from './picture.ts';

/** North-west corner and width of the picture, world units. */
function squareOf({ at, side, cell, ground }: NonNullable<ReturnType<typeof reachNow>>) {
  const half = (side + 0.5) * cell;
  return { x: at[0] - half, y: at[1] - half, size: ground.n * cell };
}
/** For the ground of the 3D view. */
export function reachPicture() {
  const map = reachNow();
  return map && { picture: pictureOf(map).bare, ...squareOf(map) };
}

const { dash, edge: EDGE, short: SHORT, low, way: WAY } = drawn.glide;
function drawWay({ path, ok }: Glide, stage: Stage, c: CanvasRenderingContext2D): void {
  c.lineJoin = 'round';
  c.lineCap = 'round';
  c.setLineDash(ok ? [] : dash);
  c.beginPath();
  path.forEach((at, i) => {
    const [x, y] = stage.at(...at);
    if (i) c.lineTo(x, y);
    else c.moveTo(x, y);
  });
  strokeOn(c, ok ? WAY : { ...WAY, color: SHORT });
  c.setLineDash([]);
}
function drawLowPlace(line: Glide, stage: Stage, c: CanvasRenderingContext2D): void {
  const place = lowPlace(line);
  if (!place) return;
  c.beginPath();
  c.arc(...stage.at(...place.at), 5, 0, 2 * Math.PI);
  c.fillStyle = low[place.verdict ?? 'plain'];
  c.fill();
  c.lineWidth = low.width;
  c.strokeStyle = low.rim;
  c.stroke();
}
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
  c.fillStyle = fade(drawn.reach.veil.color, drawn.reach.veil.opacity);
  c.fillRect(0, 0, w, Math.max(0, y));
  c.fillRect(0, y + wide, w, Math.max(0, h - y - wide));
  c.fillRect(0, y, Math.max(0, x), wide);
  c.fillRect(x + wide, y, Math.max(0, w - x - wide), wide);
  /* the edge is in units of cells, from the middle of the first one */
  const cell = map.cell * k;
  c.save();
  c.translate(x + cell / 2, y + cell / 2);
  c.scale(cell, cell);
  c.lineCap = 'round';
  c.lineWidth = EDGE.width / cell;
  c.strokeStyle = EDGE.color;
  c.stroke(edge);
  c.restore();
  if (!line) return;
  drawWay(line, stage, c);
  drawLowPlace(line, stage, c);
}
