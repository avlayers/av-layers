/** The coloured layer and weather overlays share the first forecast download. */
import { drawConvergence } from './convergence.ts';
import { drawNoData } from './nodata.ts';
import { drawColours } from './colours.ts';
import { valueOf, type Field, type Reading } from '@av/feed';
import { gridStep, isCovering, placesOver, strokeOn, type Places, type Stage } from '@av/map';
import { isStormy, isWet, RULES } from '@av/air';
import { shapes } from '@av/sky';
import { Cache } from '@av/air/cache';
import { by, cellRandom, clamp } from '@av/air/math';
import { drawn } from '@av/tokens';
import { S } from '@av/state';
import type { MapStyle } from '@av/tokens';
import { fieldAt, SAMPLES, sampleStep } from './fields.ts';
import { drawFlow } from './flow.ts';
import { mapHour } from './tools.ts';

export const WEATHER = { drawWeather, drawColours, drawNoData };
function drawWeather(stage: Stage, style: MapStyle): void {
  drawConvergence(stage);
  const t = mapHour();
  if (S.map.cloud) drawClouds(stage, fieldAt('cover', t));
  if (S.map.rain) drawRain(stage, fieldAt('rain', t), fieldAt('storm', t));
  drawFlow(stage, style);
}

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
/** Margin of signs around the view, and the wider margin cached so drags stay inside it, px. */
const NEEDED = 60;
const MARGIN = 180;

interface Cell {
  /** Its number to the east and south, and its corner. */
  readonly i: number;
  readonly j: number;
  readonly x: number;
  readonly y: number;
  readonly step: number;
}
/** Cells of an aligned grid fixed to the map. */
function* cells({ x0, y0, step, cols, rows }: Places): Generator<Cell> {
  const i0 = Math.round(x0 / step);
  const j0 = Math.round(y0 / step);
  for (let dj = 0; dj < rows; dj++) {
    const j = j0 + dj;
    for (let di = 0; di < cols; di++) {
      const i = i0 + di;
      yield { i, j, x: i * step, y: j * step, step };
    }
  }
}
/** A place with two random numbers between 0 and 1 that never change. */
interface Place {
  readonly x: number;
  readonly y: number;
  readonly one: number;
  readonly two: number;
}
/** Irregular places on an aligned grid. */
function* scatter(places: Places): Generator<Place> {
  const inside = (i: number, j: number, salt: number) => 0.5 + (2 * cellRandom(i, j, salt) - 1) * LOOSE;
  for (const { i, j, x, y, step } of cells(places))
    yield {
      x: x + inside(i, j, 1) * step,
      y: y + inside(i, j, 2) * step,
      one: cellRandom(i, j, 3),
      two: cellRandom(i, j, 4)
    };
}
const inScreen = ({ size: { w, h } }: Stage, px: number, py: number): boolean =>
  px >= -NEEDED && py >= -NEEDED && px <= w + NEEDED && py <= h + NEEDED;

/** Signs of a field in world units on an aligned grid with a margin, cached by field and grid step. */
function createSigns<T extends object>(
  stepOf: (stage: Stage) => number,
  find: (places: Places, field: Field, prev?: T) => T
): (stage: Stage, field: Field) => T {
  let places: Places | null = null;
  let cached = new WeakMap<Field, T>();
  return (stage, field) => {
    const step = stepOf(stage);
    let prev: T | undefined;
    if (places?.step !== step || !isCovering(places, stage.bounds(NEEDED))) {
      if (places?.step === step) prev = cached.get(field);
      places = placesOver(stage.bounds(MARGIN), step);
      cached = new WeakMap();
    }
    let value = cached.get(field);
    if (!value) {
      value = find(places, field, prev);
      cached.set(field, value);
    }
    return value;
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
const cloudSigns = createSigns(
  stage => gridStep(stage.view.k, CLOUDS),
  (places, cover): readonly CloudSign[] => {
    const clouds: CloudSign[] = [];
    for (const { x, y, one, two } of scatter(places)) {
      const much = clamp(((cover.at(x, y) ?? 0) - one * 0.72) * 4);
      if (much > 0.12) clouds.push({ x, y, size: (0.42 + 0.42 * two) * (0.45 + 0.55 * much) });
    }
    return clouds;
  }
);
/** @internal */
export function drawClouds(stage: Stage, cover: Reading<Field>): void {
  const field = valueOf(cover);
  const clouds = field ? cloudSigns(stage, field) : [];
  if (!clouds.length) return;
  const { puff } = signs();
  const c = stage.sheet('lines');
  const { fill, edge, width, shadow } = drawn.cloud;
  /* all shadows below all clouds */
  for (const { x, y, size } of clouds) {
    const [px, py] = stage.at(x, y);
    if (!inScreen(stage, px, py)) continue;
    drawAt(c, px + 7, py + 17, size, size * 0.42, () => {
      c.fillStyle = shadow;
      c.fill(puff);
    });
  }
  for (const { x, y, size } of clouds) {
    const [px, py] = stage.at(x, y);
    if (!inScreen(stage, px, py)) continue;
    drawAt(c, px, py, size, size, () => {
      c.fillStyle = fill;
      c.strokeStyle = edge;
      c.lineWidth = width / size;
      c.fill(puff);
      c.stroke(puff);
    });
  }
}

interface Streak {
  readonly x: number;
  readonly y: number;
  readonly long: number;
  readonly isNear: boolean;
}
interface Streaks {
  readonly x0: number;
  readonly y0: number;
  readonly list: readonly Streak[];
}
const streaksOf = createSigns(
  stage => gridStep(stage.view.k, STREAKS),
  (places, rain): Streaks => {
    const list: Streak[] = [];
    for (const { x, y, one, two } of scatter(places)) {
      const much = rain.at(x, y) ?? 0;
      if (!isWet(much) || one > 0.35 + much * 0.25) continue;
      list.push({ x: x - places.x0, y: y - places.y0, long: 5 + Math.min(7, much * 1.4), isNear: two > 0.5 });
    }
    return { x0: places.x0, y0: places.y0, list };
  }
);
const streakPaths = new Cache<'last', { readonly near: Path2D; readonly far: Path2D }>(1);
function buildStreakPaths(list: readonly Streak[], k: number): { readonly near: Path2D; readonly far: Path2D } {
  const [near, far] = [new Path2D(), new Path2D()];
  for (const { x, y, long, isNear } of list) {
    const [px, py] = [x * k, y * k];
    const path = isNear ? near : far;
    path.moveTo(px, py);
    path.lineTo(px - long * 0.34, py + long);
  }
  return { near, far };
}
function drawStreaks(stage: Stage, rain: Field): void {
  const streaks = streaksOf(stage, rain);
  if (!streaks.list.length) return;
  const { k } = stage.view;
  const { near, far } = streakPaths.of('last', () => buildStreakPaths(streaks.list, k), [streaks, k]);
  const c = stage.sheet('lines');
  const [ox, oy] = stage.at(streaks.x0, streaks.y0);
  c.save();
  c.translate(ox, oy);
  c.lineCap = 'round';
  strokeOn(c, drawn.rain.near, near);
  strokeOn(c, drawn.rain.far, far);
  c.restore();
}
/** Between two signs of storms, px. */
const STORM_GAP = 88;
interface StormSign {
  readonly x: number;
  readonly y: number;
  readonly level: number;
  readonly order: number;
}
/** Every storm in view has a sign. The strongest place in reach has it. */
const stormSigns = createSigns(sampleStep, (places, storm, prev): readonly StormSign[] => {
  const found: StormSign[] = [];
  for (const { i, j, x, y } of cells(places)) {
    const level = storm.at(x, y) ?? 0;
    if (level >= RULES.stormDry) found.push({ x, y, level, order: cellRandom(i, j, 5) });
  }
  const gap = (STORM_GAP / SAMPLES) * places.step;
  const prevKeys = prev?.length ? new Set(prev.map(({ x, y }) => `${x},${y}`)) : null;
  const kept: StormSign[] = [];
  const isFar = (x: number, y: number) => kept.every(one => Math.hypot(one.x - x, one.y - y) > gap);
  for (const one of found.sort(
    by(
      ({ level }) => -level,
      ({ x, y }) => (prevKeys?.has(`${x},${y}`) ? 0 : 1),
      ({ order }) => order
    )
  ))
    if (isFar(one.x, one.y)) kept.push(one);
  return kept;
});
function drawStorms(stage: Stage, storm: Field): void {
  const storms = stormSigns(stage, storm);
  if (!storms.length) return;
  const c = stage.sheet('lines');
  const { puff, bolt } = signs();
  const look = drawn.storm;
  for (const { x, y, level, order } of storms) {
    const [px, py] = stage.at(x, y);
    if (!inScreen(stage, px, py)) continue;
    const size = 0.72 + 0.3 * order;
    drawAt(c, px, py, size, size, () => {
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
/** @internal */
export function drawRain(stage: Stage, rain: Reading<Field>, storm: Reading<Field>): void {
  const wet = valueOf(rain);
  const heavy = valueOf(storm);
  if (wet) drawStreaks(stage, wet);
  if (heavy) drawStorms(stage, heavy);
}
