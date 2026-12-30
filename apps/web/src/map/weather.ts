/** Clouds, rain and storms on the map, as signs over any layer. */
import { valueOf, type Field, type Reading } from '@av/feed';
import { edges, gridStep, strokeOn, type Stage } from '@av/map';
import { isStormy, isWet, RULES } from '@av/air';
import { shapes } from '@av/sky';
import { Cache } from '@av/air/cache';
import { by, cellRandom, clamp } from '@av/air/math';
import { drawn } from '@av/tokens';
import { sampleStep } from './fields.ts';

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
/** Cells of a grid that is fixed to the map. */
function* cells(stage: Stage, step: number): Generator<Cell> {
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
  for (const { i, j, x, y, step } of cells(stage, gridStep(stage.view.k, gap)))
    yield {
      x: x + inside(i, j, 1) * step,
      y: y + inside(i, j, 2) * step,
      one: cellRandom(i, j, 3),
      two: cellRandom(i, j, 4)
    };
}
/** Signs of a field on the screen. They stay while the hour and the view do, for example while time moves. */
function createSigns<T extends object>(find: (stage: Stage, field: Field) => T): (stage: Stage, field: Field) => T {
  const found = new Cache<'last', T>(1);
  return (stage, field) => {
    const { x, y, k } = stage.view;
    return found.of('last', () => find(stage, field), [field, x, y, k, ...edges(stage.size)]);
  };
}
function drawAt(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, draw: () => void): void {
  c.save();
  c.translate(x, y);
  c.scale(w, h);
  draw();
  c.restore();
}

interface CloudSign {
  readonly x: number;
  readonly y: number;
  readonly size: number;
}
const cloudSigns = createSigns((stage, cover): readonly CloudSign[] => {
  const clouds: CloudSign[] = [];
  for (const { x, y, one, two } of scatter(stage, CLOUDS)) {
    const much = clamp(((cover.at(x, y) ?? 0) - one * 0.72) * 4);
    const [px, py] = stage.at(x, y);
    if (much > 0.12) clouds.push({ x: px, y: py, size: (0.42 + 0.42 * two) * (0.45 + 0.55 * much) });
  }
  return clouds;
});
export function drawClouds(stage: Stage, cover: Reading<Field>): void {
  const field = valueOf(cover);
  const clouds = field ? cloudSigns(stage, field) : [];
  if (!clouds.length) return;
  const { puff } = signs();
  const c = stage.sheet('lines');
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

const streaksOf = createSigns((stage, rain) => {
  const [near, far] = [new Path2D(), new Path2D()];
  let isDry = true;
  for (const { x, y, one, two } of scatter(stage, STREAKS)) {
    const much = rain.at(x, y) ?? 0;
    if (!isWet(much) || one > 0.35 + much * 0.25) continue;
    isDry = false;
    const [px, py] = stage.at(x, y);
    const long = 5 + Math.min(7, much * 1.4);
    const path = two > 0.5 ? near : far;
    path.moveTo(px, py);
    path.lineTo(px - long * 0.34, py + long);
  }
  return { near, far, isDry };
});
function drawStreaks(stage: Stage, rain: Field): void {
  const { near, far, isDry } = streaksOf(stage, rain);
  if (isDry) return;
  const c = stage.sheet('lines');
  c.lineCap = 'round';
  strokeOn(c, drawn.rain.near, near);
  strokeOn(c, drawn.rain.far, far);
}
/** Between two signs of storms, px. */
const STORM_GAP = 88;
interface StormSign {
  readonly at: readonly [x: number, y: number];
  readonly level: number;
  readonly order: number;
}
/** Every storm in view has a sign. The strongest place in reach has it. */
const stormSigns = createSigns((stage, storm): readonly StormSign[] => {
  const found: StormSign[] = [];
  for (const { i, j, x, y } of cells(stage, sampleStep(stage))) {
    const level = storm.at(x, y) ?? 0;
    if (level >= RULES.stormDry) found.push({ at: stage.at(x, y), level, order: cellRandom(i, j, 5) });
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
});
function drawStorms(stage: Stage, storm: Field): void {
  const storms = stormSigns(stage, storm);
  if (!storms.length) return;
  const c = stage.sheet('lines');
  const { puff, bolt } = signs();
  const look = drawn.storm;
  for (const { at, level, order } of storms) {
    const size = 0.72 + 0.3 * order;
    drawAt(c, ...at, size, size, () => {
      if (isStormy(level)) {
        c.lineWidth = look.width;
        c.fillStyle = level >= RULES.stormOver ? look.severe : look.cloud;
        c.strokeStyle = look.edge;
        c.fill(puff);
        c.stroke(puff);
      }
      c.translate(-1, 6);
      c.scale(1.5, 1.5);
      c.lineWidth = look.boltWidth;
      c.strokeStyle = look.boltEdge;
      c.stroke(bolt);
      c.fillStyle = isStormy(level) ? look.bolt : look.dryBolt;
      c.fill(bolt);
    });
  }
}
export function drawRain(stage: Stage, rain: Reading<Field>, storm: Reading<Field>): void {
  const wet = valueOf(rain);
  const heavy = valueOf(storm);
  if (wet) drawStreaks(stage, wet);
  if (heavy) drawStorms(stage, heavy);
}
