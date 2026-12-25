/** Clouds, rain and storms on the map, as signs over any layer. */
import { valueOf, type Field, type Reading } from '@av/feed';
import { strokeOn, type Stage } from '@av/map';
import { isWet, shapes } from '@av/sky';
import { by, cellRandom, clamp } from '@av/sky/math';
import { drawn } from '@av/tokens';

const PUFF = 'M-25 0a8 8 0 0 1 3 -14a12 12 0 0 1 21 -7a11 11 0 0 1 20 7a8 8 0 0 1 3 14z';
/** Made on first use, because tests without a canvas have no Path2D. */
let paths: { readonly puff: Path2D; readonly bolt: Path2D } | null = null;
const signs = () => {
  paths ??= { puff: new Path2D(PUFF), bolt: new Path2D(shapes.BOLT) };
  return paths;
};
/** Between two clouds and two streaks of rain, px. */
const CLOUDS = 74;
const STREAKS = 17;
/** Most distance of a sign from the centre of its cell, as a share of the cell. */
const LOOSE = 0.4;

interface Cell {
  /** Its number to the east and south, and its corner. */
  readonly i: number;
  readonly j: number;
  readonly x: number;
  readonly y: number;
  readonly step: number;
}
/** Cells of a grid of about `gap` px that is fixed to the map. */
function* cells(stage: Stage, gap: number): Generator<Cell> {
  const step = 2 ** Math.round(Math.log2(gap / stage.view.k));
  const [x0, y0, x1, y1] = stage.bounds(60);
  for (let j = Math.floor(y0 / step); j <= y1 / step; j++)
    for (let i = Math.floor(x0 / step); i <= x1 / step; i++) yield { i, j, x: i * step, y: j * step, step };
}
/** A place with two random numbers between 0 and 1 that never change. */
interface Place {
  readonly x: number;
  readonly y: number;
  readonly one: number;
  readonly two: number;
}
/** Irregular places about `gap` px apart. */
function* scatter(stage: Stage, gap: number): Generator<Place> {
  const inside = (i: number, j: number, salt: number) => 0.5 + (2 * cellRandom(i, j, salt) - 1) * LOOSE;
  for (const { i, j, x, y, step } of cells(stage, gap))
    yield {
      x: x + inside(i, j, 1) * step,
      y: y + inside(i, j, 2) * step,
      one: cellRandom(i, j, 3),
      two: cellRandom(i, j, 4)
    };
}
function drawAt(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, draw: () => void): void {
  c.save();
  c.translate(x, y);
  c.scale(w, h);
  draw();
  c.restore();
}

export function drawClouds(stage: Stage, c: CanvasRenderingContext2D, cover: Reading<Field>): void {
  const field = valueOf(cover);
  if (!field) return;
  const { puff } = signs();
  const clouds: { readonly x: number; readonly y: number; readonly size: number }[] = [];
  for (const { x, y, one, two } of scatter(stage, CLOUDS)) {
    const much = clamp(((field.at(x, y) ?? 0) - one * 0.72) * 4);
    const [px, py] = stage.at(x, y);
    if (much > 0.12) clouds.push({ x: px, y: py, size: (0.42 + 0.42 * two) * (0.45 + 0.55 * much) });
  }
  const { fill, edge, width, shadow } = drawn.cloud;
  /* all shadows below all clouds */
  for (const { x, y, size } of clouds)
    drawAt(c, x + 7, y + 17, size, size * 0.42, () => {
      c.fillStyle = shadow;
      c.fill(puff);
    });
  for (const { x, y, size } of clouds)
    drawAt(c, x, y, size, size, () => {
      c.fillStyle = fill;
      c.strokeStyle = edge;
      c.lineWidth = width / size;
      c.fill(puff);
      c.stroke(puff);
    });
}

function drawStreaks(stage: Stage, c: CanvasRenderingContext2D, rain: Field): void {
  const streaks = { near: new Path2D(), far: new Path2D() };
  for (const { x, y, one, two } of scatter(stage, STREAKS)) {
    const much = rain.at(x, y) ?? 0;
    if (!isWet(much) || one > 0.35 + much * 0.25) continue;
    const [px, py] = stage.at(x, y);
    const long = 5 + Math.min(7, much * 1.4);
    const path = two > 0.5 ? streaks.near : streaks.far;
    path.moveTo(px, py);
    path.lineTo(px - long * 0.34, py + long);
  }
  c.lineCap = 'round';
  strokeOn(c, drawn.rain.near, streaks.near);
  strokeOn(c, drawn.rain.far, streaks.far);
}
/** Levels of the storm layer. */
const DRY = 1;
const STORM = 2;
const SEVERE = 3;
/** Storms are looked for this close together, and their signs are this far apart, px. */
const SCAN = 11;
const STORM_GAP = 88;
interface StormSign {
  readonly at: readonly [x: number, y: number];
  readonly level: number;
  readonly order: number;
}
/** Every storm in view has a sign. The strongest place in reach has it. */
function stormSigns(stage: Stage, storm: Field): readonly StormSign[] {
  const found: StormSign[] = [];
  for (const { i, j, x, y } of cells(stage, SCAN)) {
    const level = storm.at(x, y) ?? 0;
    if (level >= DRY) found.push({ at: stage.at(x, y), level, order: cellRandom(i, j, 5) });
  }
  const kept: StormSign[] = [];
  const isFar = ([x, y]: StormSign['at']) => kept.every(({ at }) => Math.hypot(at[0] - x, at[1] - y) > STORM_GAP);
  for (const one of found.sort(
    by(
      ({ level }) => -level,
      ({ order }) => order
    )
  ))
    if (isFar(one.at)) kept.push(one);
  return kept;
}
function drawStorms(stage: Stage, c: CanvasRenderingContext2D, storm: Field): void {
  const { puff, bolt } = signs();
  const look = drawn.storm;
  for (const { at, level, order } of stormSigns(stage, storm)) {
    const size = 0.72 + 0.3 * order;
    drawAt(c, ...at, size, size, () => {
      if (level >= STORM) {
        c.lineWidth = look.width;
        c.fillStyle = level >= SEVERE ? look.severe : look.cloud;
        c.strokeStyle = look.edge;
        c.fill(puff);
        c.stroke(puff);
      }
      c.translate(-1, 6);
      c.scale(1.5, 1.5);
      c.lineWidth = look.boltWidth;
      c.strokeStyle = look.boltEdge;
      c.stroke(bolt);
      c.fillStyle = level >= STORM ? look.bolt : look.dryBolt;
      c.fill(bolt);
    });
  }
}
export function drawRain(stage: Stage, c: CanvasRenderingContext2D, rain: Reading<Field>, storm: Reading<Field>): void {
  const wet = valueOf(rain);
  const heavy = valueOf(storm);
  if (wet) drawStreaks(stage, c, wet);
  if (heavy) drawStorms(stage, c, heavy);
}
