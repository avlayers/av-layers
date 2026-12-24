/** Weather on the map, drawn as things and never as another colour wash, so it stays readable over any layer: cloud puffs, rain, bolts. */
import type { Field, Reading } from '@av/feed';
import { valueOf } from '@av/feed';
import type { Stage } from '@av/map';
import { clamp } from '@av/sky/math';
import { light } from '@av/tokens';

let puff: Path2D | null = null;
let bolt: Path2D | null = null;
const shapes = () => ({
  puff: (puff ??= new Path2D('M-25 0a8 8 0 0 1 3 -14a12 12 0 0 1 21 -7a11 11 0 0 1 20 7a8 8 0 0 1 3 14z')),
  bolt: (bolt ??= new Path2D('M2.5 -8l-7.5 9.5h4.5l-2 7.5 8.5-10.500h-4.800l3.300-6.500z'))
});
/** The same random numbers for the same place, so nothing jumps while the map moves. */
function chance(i: number, j: number, salt: number): number {
  let n = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(salt, 1274126177);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
/** Places about `gap` pixels apart, tied to the ground. */
function scatter(stage: Stage, gap: number, each: (x: number, y: number, one: number, two: number) => void): void {
  const step = 2 ** Math.round(Math.log2(gap / stage.view.k));
  const [x0, y0, x1, y1] = stage.bounds(60);
  for (let j = Math.floor(y0 / step); j <= y1 / step; j++)
    for (let i = Math.floor(x0 / step); i <= x1 / step; i++)
      each(
        (i + 0.5 + (chance(i, j, 1) - 0.5) * 0.8) * step,
        (j + 0.5 + (chance(i, j, 2) - 0.5) * 0.8) * step,
        chance(i, j, 3),
        chance(i, j, 4)
      );
}

export function drawClouds(stage: Stage, c: CanvasRenderingContext2D, cover: Reading<Field>): void {
  const field = valueOf(cover);
  const list: [number, number, number][] = [];
  if (!field) return;
  scatter(stage, 74, (x, y, one, two) => {
    const much = clamp(((field.at(x, y) ?? 0) - one * 0.72) * 4);
    if (much > 0.12) list.push([...stage.at(x, y), (0.42 + 0.42 * two) * (0.45 + 0.55 * much)]);
  });
  for (const [x, y, z] of list) {
    c.save();
    c.translate(x + 7, y + 17);
    c.scale(z, z * 0.42);
    c.fillStyle = 'rgba(21,48,79,.16)';
    c.fill(shapes().puff);
    c.restore();
  }
  for (const [x, y, z] of list) {
    c.save();
    c.translate(x, y);
    c.scale(z, z);
    c.fillStyle = 'rgba(255,255,255,.96)';
    c.strokeStyle = '#8fa3b8';
    c.lineWidth = 1.3 / z;
    c.fill(shapes().puff);
    c.stroke(shapes().puff);
    c.restore();
  }
}

export function drawRain(stage: Stage, c: CanvasRenderingContext2D, rain: Reading<Field>, storm: Reading<Field>): void {
  const wet = valueOf(rain);
  const heavy = valueOf(storm);
  const near = new Path2D();
  const far = new Path2D();
  c.lineCap = 'round';
  if (wet) {
    scatter(stage, 17, (x, y, one, two) => {
      const much = wet.at(x, y) ?? 0;
      if (much < 0.25 || one > 0.35 + much * 0.25) return;
      const [px, py] = stage.at(x, y);
      const long = 5 + Math.min(7, much * 1.4);
      const path = two > 0.5 ? near : far;
      path.moveTo(px, py);
      path.lineTo(px - long * 0.34, py + long);
    });
    for (const [path, color, width] of [
      [near, '#1f62a8', 2],
      [far, '#4f97d1', 1.7]
    ] as const) {
      c.lineWidth = width + 1.8;
      c.strokeStyle = 'rgba(255,255,255,.55)';
      c.stroke(path);
      c.lineWidth = width;
      c.strokeStyle = color;
      c.stroke(path);
    }
  }
  if (!heavy) return;
  scatter(stage, 108, (x, y, one, two) => {
    const much = heavy.at(x, y) ?? 0;
    if (much < 2 || one > 0.9) return;
    const [px, py] = stage.at(x, y);
    const z = 0.72 + 0.3 * two;
    c.save();
    c.translate(px, py);
    c.scale(z, z);
    c.lineWidth = 1.4;
    c.fillStyle = much >= 3 ? '#4a5768' : '#7c8b9c';
    c.strokeStyle = '#26313f';
    c.fill(shapes().puff);
    c.stroke(shapes().puff);
    if (much >= 3) {
      c.translate(-1, 6);
      c.scale(1.5, 1.5);
      c.lineWidth = 1.6;
      c.strokeStyle = light.ink;
      c.stroke(shapes().bolt);
      c.fillStyle = '#ffd54a';
      c.fill(shapes().bolt);
    }
    c.restore();
  });
}
