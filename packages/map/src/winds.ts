/** Wind barbs and arrows on a canvas. */
import { shapes } from '@av/sky';
import { clamp, KNOTS, RAD } from '@av/sky/math';
import type { MapStyle, Stroke } from '@av/tokens';
import { strokeOn } from './pen.ts';

type Pen = CanvasRenderingContext2D;
interface Blow {
  /** m/s, and degrees it comes from. */
  readonly speed: number;
  readonly from: number;
}
/** Length of the shaft of a barb, px. */
const SHAFT = 21;
/** Barbs by their number of half feathers. A calm one is null. */
const barbs = new Map<number, Path2D | null>();
function barbOf(speed: number): Path2D | null {
  const halfFeathers = Math.round((speed * KNOTS) / 5);
  const cached = barbs.get(halfFeathers);
  if (cached !== undefined) return cached;
  const path = shapes.barbPath(speed, SHAFT);
  const barb = path && new Path2D(path.line + path.flag);
  barbs.set(halfFeathers, barb);
  return barb;
}
function drawBarb(c: Pen, { speed, from }: Blow, stroke: Stroke, isSouth: boolean): void {
  const barb = barbOf(speed);
  if (!barb) {
    c.beginPath();
    c.arc(0, 0, 2.8, 0, 7);
    strokeOn(c, stroke);
    return;
  }
  c.rotate(from * RAD);
  if (isSouth) c.scale(-1, 1);
  strokeOn(c, stroke, barb);
  c.fillStyle = stroke.color;
  c.fill(barb);
}
/** Slower air is calm, m/s. */
const CALM = 0.55;
function drawArrow(c: Pen, { speed, from }: Blow, stroke: Stroke): void {
  c.beginPath();
  if (speed < CALM) c.arc(0, 0, 3, 0, 7);
  else {
    const long = clamp(7 + speed * 2.23, 8, 30);
    const head = clamp(long * 0.36, 4.5, 8.5);
    c.rotate(from * RAD);
    c.moveTo(0, -long / 2);
    c.lineTo(0, long / 2);
    c.moveTo(-head * 0.72, long / 2 - head);
    c.lineTo(0, long / 2);
    c.lineTo(head * 0.72, long / 2 - head);
  }
  strokeOn(c, stroke);
}
interface WindMark {
  readonly kind: 'barb' | 'arrow';
  /** South of the equator the feathers are on the other side. */
  readonly isSouth: boolean;
}
export function drawWind(c: Pen, x: number, y: number, blow: Blow, style: MapStyle, { kind, isSouth }: WindMark): void {
  c.save();
  c.translate(x, y);
  c.lineCap = 'round';
  c.lineJoin = 'round';
  if (kind === 'barb') drawBarb(c, blow, style.barb, isSouth);
  else drawArrow(c, blow, style.arrow);
  c.restore();
}
