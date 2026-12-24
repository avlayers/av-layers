/** Wind marks on a canvas: barbs and arrows with a pale edge, so they read over any ground. */
import { shapes } from '@av/sky';
import { clamp } from '@av/sky/math';

export interface MarkInk {
  readonly line: string;
  readonly halo: string;
}
const shapesOf = new Map<number, { readonly line: Path2D; readonly flag: Path2D | null } | null>();
function barbOf(units: number) {
  let path = shapesOf.get(units);
  if (path === undefined) {
    const drawn = shapes.barbPath(units, 21);
    shapesOf.set(
      units,
      (path = drawn ? { line: new Path2D(drawn.line), flag: drawn.flag ? new Path2D(drawn.flag) : null } : null)
    );
  }
  return path;
}
const twice = (
  c: CanvasRenderingContext2D,
  thin: number,
  wide: number,
  ink: MarkInk,
  draw: (color: string) => void
): void => {
  for (const [width, color] of [
    [wide, ink.halo],
    [thin, ink.line]
  ] as const) {
    c.lineWidth = width;
    c.strokeStyle = color;
    draw(color);
  }
};

/** `units` in the pilot's own unit: half a feather is 5, a full one 10, a flag 50. Feathers point to the low, so they flip south of the equator. */
export function barb(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  units: number,
  from: number,
  ink: MarkInk,
  south = false
): void {
  const rounded = Math.round(units / 5) * 5;
  const path = rounded < 5 ? null : barbOf(rounded);
  c.save();
  c.translate(x, y);
  c.rotate((from * Math.PI) / 180);
  if (south) c.scale(-1, 1);
  twice(c, 1.6, 4, ink, color => {
    if (!path) {
      c.beginPath();
      c.arc(0, 0, 2.8, 0, 7);
      c.stroke();
      return;
    }
    c.stroke(path.line);
    if (path.flag) {
      c.stroke(path.flag);
      c.fillStyle = color;
      c.fill(path.flag);
    }
  });
  c.restore();
}
/** Points where the wind goes, longer when stronger. A ring where it is calm. */
export function arrow(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  east: number,
  north: number,
  ink: MarkInk,
  size = 1
): void {
  const speed = Math.hypot(east, north);
  const long = clamp(7 + speed * 2.23, 8, 30) * size;
  const head = clamp(long * 0.36, 4.5, 8.5) * Math.max(1, size);
  c.save();
  c.translate(x, y);
  if (speed < 0.55) {
    twice(c, 1.7 * size, 3.4 * size, ink, () => {
      c.beginPath();
      c.arc(0, 0, 3 * size, 0, 7);
      c.stroke();
    });
    c.restore();
    return;
  }
  c.rotate(Math.atan2(-north, east));
  twice(c, 2.1 * size, 4.6 * size, ink, () => {
    c.beginPath();
    c.moveTo(-long / 2, 0);
    c.lineTo(long / 2, 0);
    c.moveTo(long / 2 - head, -head * 0.72);
    c.lineTo(long / 2, 0);
    c.lineTo(long / 2 - head, head * 0.72);
    c.stroke();
  });
  c.restore();
}
