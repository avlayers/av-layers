/** Weather on the map, drawn as things and never as another colour wash, so it stays readable over any layer: cloud puffs, rain, bolts. */
import { valueOf, type Field, type Reading } from '@av/feed';
import type { Stage } from '@av/map';
import { shapes } from '@av/sky';
import { chance, clamp } from '@av/sky/math';
import { light } from '@av/tokens';

const PUFF = 'M-25 0a8 8 0 0 1 3 -14a12 12 0 0 1 21 -7a11 11 0 0 1 20 7a8 8 0 0 1 3 14z';
/** Made on the first use: a page without a canvas has no paths. */
let paths: { readonly puff: Path2D; readonly bolt: Path2D } | null = null;
const signs = () => {
  paths ??= { puff: new Path2D(PUFF), bolt: new Path2D(shapes.BOLT) };
  return paths;
};
/** Pixels between two clouds, two streaks of rain and two storms. */
const CLOUDS = 74;
const STREAKS = 17;
const STORMS = 108;
/** How far a thing may stand from the middle of its cell, as a share of it. */
const LOOSE = 0.8;

/** A place with two numbers of its own between 0 and 1. */
interface Place {
  readonly x: number;
  readonly y: number;
  readonly one: number;
  readonly two: number;
}
/** Places about `gap` pixels apart, tied to the ground, so nothing jumps while the map moves. */
function* scatter(stage: Stage, gap: number): Generator<Place> {
  const step = 2 ** Math.round(Math.log2(gap / stage.view.k));
  const [x0, y0, x1, y1] = stage.bounds(60);
  const off = (i: number, j: number, salt: number) => (chance(i, j, salt) - 0.5) * LOOSE + 0.5;
  for (let j = Math.floor(y0 / step); j <= y1 / step; j++)
    for (let i = Math.floor(x0 / step); i <= x1 / step; i++)
      yield {
        x: (i + off(i, j, 1)) * step,
        y: (j + off(i, j, 2)) * step,
        one: chance(i, j, 3),
        two: chance(i, j, 4)
      };
}
/** Draws around a point of the screen, larger or smaller. */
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
  /* all shadows lie under all clouds */
  for (const { x, y, size } of clouds)
    drawAt(c, x + 7, y + 17, size, size * 0.42, () => {
      c.fillStyle = 'rgba(21,48,79,.16)';
      c.fill(puff);
    });
  for (const { x, y, size } of clouds)
    drawAt(c, x, y, size, size, () => {
      c.fillStyle = 'rgba(255,255,255,.96)';
      c.strokeStyle = '#8fa3b8';
      c.lineWidth = 1.3 / size;
      c.fill(puff);
      c.stroke(puff);
    });
}

/** Streaks of two kinds, so rain has some depth. */
const RAIN = { near: ['#1f62a8', 2], far: ['#4f97d1', 1.7] } as const;
const LIGHT_RAIN = 0.25;
function drawStreaks(stage: Stage, c: CanvasRenderingContext2D, rain: Field): void {
  const streaks = { near: new Path2D(), far: new Path2D() };
  for (const { x, y, one, two } of scatter(stage, STREAKS)) {
    const much = rain.at(x, y) ?? 0;
    if (much < LIGHT_RAIN || one > 0.35 + much * 0.25) continue;
    const [px, py] = stage.at(x, y);
    const long = 5 + Math.min(7, much * 1.4);
    const path = two > 0.5 ? streaks.near : streaks.far;
    path.moveTo(px, py);
    path.lineTo(px - long * 0.34, py + long);
  }
  c.lineCap = 'round';
  for (const kind of ['near', 'far'] as const) {
    const [color, width] = RAIN[kind];
    c.lineWidth = width + 1.8;
    c.strokeStyle = 'rgba(255,255,255,.55)';
    c.stroke(streaks[kind]);
    c.lineWidth = width;
    c.strokeStyle = color;
    c.stroke(streaks[kind]);
  }
}
/** Levels of the storm layer: lightning out of a dry sky, a thunderstorm, and one with lightning of its own. */
const DRY = 1;
const STORM = 2;
const FLASHING = 3;
function drawStorms(stage: Stage, c: CanvasRenderingContext2D, storm: Field): void {
  const { puff, bolt } = signs();
  for (const { x, y, one, two } of scatter(stage, STORMS)) {
    const level = storm.at(x, y) ?? 0;
    if (level < DRY || one > 0.9) continue;
    const size = 0.72 + 0.3 * two;
    drawAt(c, ...stage.at(x, y), size, size, () => {
      if (level >= STORM) {
        c.lineWidth = 1.4;
        c.fillStyle = level >= FLASHING ? '#4a5768' : '#7c8b9c';
        c.strokeStyle = '#26313f';
        c.fill(puff);
        c.stroke(puff);
      }
      c.translate(-1, 6);
      c.scale(1.5, 1.5);
      c.lineWidth = 1.6;
      c.strokeStyle = light.ink;
      c.stroke(bolt);
      c.fillStyle = level >= STORM ? '#ffd54a' : light.paper;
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
