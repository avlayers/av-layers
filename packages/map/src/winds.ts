/** Wind barbs on a canvas. */
import type { Pos } from '@av/pilot';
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
/** Barbs by their half feathers. A calm one is null. */
const barbs = new Map<number, Path2D | null>();
function barbOf(halves: number): Path2D | null {
  const cached = barbs.get(halves);
  if (cached !== undefined) return cached;
  const path = shapes.barbPath(halves, SHAFT);
  const barb = path && new Path2D(path.line + path.flag);
  barbs.set(halves, barb);
  return barb;
}
interface BarbStyle {
  readonly stroke: Stroke;
  /** What half a feather stands for, m/s. */
  readonly half: number;
  /** South of the equator the feathers are on the other side. */
  readonly isSouth?: boolean;
}
export function drawBarb(c: Pen, [x, y]: Pos, { speed, from }: Blow, { stroke, half, isSouth }: BarbStyle): void {
  const barb = barbOf(shapes.halfFeathers(speed, half));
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
