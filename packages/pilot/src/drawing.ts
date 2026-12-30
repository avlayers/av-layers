/** Drawing and showing a route on the map. Stored routes and links need neither operation. */
import { doMeet, isInBox, xNear, type Box, type Pos } from './geo.ts';
import { MAX_POINTS } from './line.ts';

/** A route in continuous world coordinates meets a view if a point is inside or a leg crosses an edge. */
export function lineInBox(points: readonly Pos[], box: Box): boolean {
  const [left, top, right, bottom] = box;
  const middle = (left + right) / 2;
  if (points.some(([x, y]) => isInBox(box, [xNear(x, middle), y]))) return true;
  const corners: readonly Pos[] = [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom]
  ];
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1]!;
    const [u, v] = points[i]!;
    // Move the whole leg to the visible world, including across the date line.
    const mid = (x + u) / 2;
    const dx = xNear(mid, middle) - mid;
    const a: Pos = [x + dx, y];
    const b: Pos = [u + dx, v];
    if (corners.some((corner, j) => doMeet(a, b, corner, corners[(j + 1) % corners.length]!))) return true;
  }
  return false;
}

/** Keeps the points that are more than `off` units away from the simplified line. */
function simplify(points: readonly Pos[], off: number): readonly Pos[] {
  if (points.length < 3) return points;
  const a = points[0]!;
  const b = points.at(-1)!;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  let max = 0;
  let at = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!;
    const d = Math.abs((b[1] - a[1]) * p[0] - (b[0] - a[0]) * p[1] + b[0] * a[1] - b[1] * a[0]) / length;
    if (d > max) {
      max = d;
      at = i;
    }
  }
  return at > 0 && max > off
    ? [...simplify(points.slice(0, at + 1), off).slice(0, -1), ...simplify(points.slice(at), off)]
    : [a, b];
}
/** Simplifies a line drawn by hand. The tolerance starts at `off` units and grows until the line has few enough points. */
export function simplified(points: readonly Pos[], off: number): readonly Pos[] {
  const line = simplify(points, off);
  return line.length > MAX_POINTS ? simplified(points, off > 0 ? off * 1.5 : 1e-6) : line;
}
