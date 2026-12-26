/** Wind barbs on a canvas. */
import { shapes } from '@av/sky';
import { RAD } from '@av/sky/math';
import type { Stroke } from '@av/tokens';
import { strokeOn } from './pen.ts';

type Pen = CanvasRenderingContext2D;
interface Blow {
  /** m/s, and degrees it comes from. */
  readonly speed: number;
  readonly from: number;
}
/** Length of the shaft of a barb, px. */
const SHAFT = 21;
/** Barbs by their speed. A calm one is null. */
const barbs = new Map<number, Path2D | null>();
function barbOf(speed: number): Path2D | null {
  const knots = shapes.barbKnots(speed);
  const cached = barbs.get(knots);
  if (cached !== undefined) return cached;
  const path = shapes.barbPath(knots, SHAFT);
  const barb = path && new Path2D(path.line + path.flag);
  barbs.set(knots, barb);
  return barb;
}
/** South of the equator the feathers are on the other side. */
export function drawBarb(c: Pen, x: number, y: number, { speed, from }: Blow, stroke: Stroke, isSouth: boolean): void {
  const barb = barbOf(speed);
  c.save();
  c.translate(x, y);
  c.lineCap = 'round';
  c.lineJoin = 'round';
  if (barb) {
    c.rotate(from * RAD);
    if (isSouth) c.scale(-1, 1);
    strokeOn(c, stroke, barb);
    c.fillStyle = stroke.color;
    c.fill(barb);
  } else {
    c.beginPath();
    c.arc(0, 0, 2.8, 0, 7);
    strokeOn(c, stroke);
  }
  c.restore();
}
