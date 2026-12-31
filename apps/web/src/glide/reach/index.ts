/** The reach of a glide on the map, and the path to the goal. */
import { strokeOn, textWidth, trace, writeOn, type Room, type Stage } from '@av/map';
import type { Glide, GlideMap } from '@av/pilot';
import { minBy } from '@av/air/math';
import { shownLayer } from '@av/state';
import { drawn, type Stroke } from '@av/tokens';
import { glideNow, lowPlace } from '../model.ts';
import { hasRangeWind, reachNow } from '../search.ts';
import { linesOf, pictureOf } from './picture.ts';
import type { Piece, Place } from './shape.ts';

const { dash, edge: EDGE, short: SHORT, low, way: WAY } = drawn.glide;
const { line: LINE, number: NUMBER } = drawn.reach;
function drawWay({ path, ok }: Glide, stage: Stage, c: CanvasRenderingContext2D): void {
  c.lineJoin = 'round';
  c.lineCap = 'round';
  c.setLineDash(ok ? [] : dash);
  c.beginPath();
  trace(
    c,
    path.map(at => stage.at(...at))
  );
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
/** A canvas with a part of the map: px for each world unit, and where a world position is on it. */
interface Sheet {
  readonly k: number;
  at(x: number, y: number): Place;
}
const sheetOf = (stage: Stage): Sheet => ({ k: stage.view.k, at: (x, y) => stage.at(x, y) });
/** Where the picture is on a canvas, and the middle of a cell in it, px. */
function placeOn({ k, at }: Sheet, map: GlideMap) {
  const half = (map.side + 0.5) * map.cell;
  const [x, y] = at(map.at[0] - half, map.at[1] - half);
  const cell = map.cell * k;
  return {
    x,
    y,
    cell,
    wide: map.reach.ground.n * cell,
    at: ([column, row]: Place): Place => [x + (column + 0.5) * cell, y + (row + 0.5) * cell]
  };
}
type Placed = ReturnType<typeof placeOn>;
/** Runs `draw` in units of cells, from the middle of the first one. */
function inCells(c: CanvasRenderingContext2D, { x, y, cell }: Placed, draw: () => void): void {
  c.save();
  c.translate(x + cell / 2, y + cell / 2);
  c.scale(cell, cell);
  c.lineCap = 'round';
  draw();
  c.restore();
}
/** The look of a line there, whose widths are in px. */
const inUnits = (look: Stroke, { cell }: Placed): Stroke => ({
  ...look,
  width: look.width / cell,
  haloWidth: look.haloWidth / cell
});
function paintReach(c: CanvasRenderingContext2D, sheet: Sheet, map: GlideMap): void {
  const place = placeOn(sheet, map);
  const { x, y, wide } = place;
  c.imageSmoothingQuality = 'high';
  c.drawImage(pictureOf(map, shownLayer() !== null), x, y, wide, wide);
  inCells(c, place, () => strokeOn(c, inUnits(EDGE, place), linesOf(map).edge));
}
function drawHeightLines(c: CanvasRenderingContext2D, sheet: Sheet, map: GlideMap): void {
  const place = placeOn(sheet, map);
  const line = inUnits(LINE, place);
  inCells(c, place, () => {
    for (const { path } of linesOf(map).heights) strokeOn(c, line, path);
  });
}
/** For the ground of the 3D view. `key` changes with the reach. */
export function reachPaint() {
  const map = reachNow();
  return hasRangeWind(map)
    ? { key: map, paint: (c: CanvasRenderingContext2D, sheet: Sheet) => paintReach(c, sheet, map) }
    : null;
}
/** Draws the reach and the glide line on the map. */
export function drawReach(stage: Stage): void {
  const now = glideNow();
  if (!now) return;
  const c = stage.sheet('lines');
  const { map, line } = now;
  if (hasRangeWind(map)) {
    const sheet = sheetOf(stage);
    paintReach(c, sheet, map);
    drawHeightLines(c, sheet, map);
  }
  if (!line?.hasWind) return;
  drawWay(line, stage, c);
  drawLowPlace(line, stage, c);
}

/** The number of a height line: where the line is nearest to a ray from the start to the south, or at the next free place. */
const TRIES = 12;
/** Half the height of a number, px. */
const HALF = 6;
const middleOf = ([from, to]: Piece): Place => [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
export function writeHeights(stage: Stage, c: CanvasRenderingContext2D, room: Room): void {
  const map = reachNow();
  if (!hasRangeWind(map)) return;
  const { at } = placeOn(sheetOf(stage), map);
  const { side } = map;
  c.textAlign = 'center';
  for (const { height, pieces } of linesOf(map).heights) {
    const words = String(height);
    const half = textWidth(c, words, NUMBER.font) / 2 + 2;
    const isFree = ([x, y]: Place): boolean => room.claim([x - half, y - HALF, x + half, y + HALF]);
    let left = pieces.map(middleOf);
    for (let n = 0; n < TRIES && left.length; n++) {
      const next = minBy(left, ([column, row]) => Math.abs(column - side) + (row < side ? map.reach.ground.n : 0))!;
      const place = at(next);
      if (isFree(place)) {
        writeOn(c, NUMBER, words, place[0], place[1] + 4);
        break;
      }
      left = left.filter(
        ([column, row]) => Math.hypot(column - next[0], row - next[1]) * map.cell * stage.view.k > 2 * half
      );
    }
  }
  c.textAlign = 'left';
}
