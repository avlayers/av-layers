/** Lines on the map: the limits of a route, and simplification of lines drawn by hand. */
import { distance, lengthOf, type Pos } from './geo.ts';

/** The greatest number of points and length of a link, the same as in v1. */
export const MAX_POINTS = 30;
export const MAX_LENGTH_M = 500_000;
/** Two points this close together count as one, m. */
const SAME_POINT_M = 1;

/** Removes points that are at the same place as the one before. */
export function withoutRepeats(points: readonly Pos[]): readonly Pos[] {
  const line: Pos[] = [];
  for (const at of points) {
    const before = line.at(-1);
    if (!before || distance(before, at) >= SAME_POINT_M) line.push(at);
  }
  return line;
}
/** Whether a line is short enough to be saved and shared. */
export const isSendable = (points: readonly Pos[]): boolean =>
  points.length <= MAX_POINTS && lengthOf(points) <= MAX_LENGTH_M;

/** Points on a line, `every` metres apart, including both ends. */
export function stopsOn(points: readonly Pos[], every: number): readonly Pos[] {
  const stops = [points[0]!];
  let left = every;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1]!, points[i]!];
    const metres = distance(a, b);
    for (; left < metres; left += every)
      stops.push([a[0] + ((b[0] - a[0]) * left) / metres, a[1] + ((b[1] - a[1]) * left) / metres]);
    left -= metres;
  }
  return [...stops, points.at(-1)!];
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
  return max > off
    ? [...simplify(points.slice(0, at + 1), off).slice(0, -1), ...simplify(points.slice(at), off)]
    : [a, b];
}
/** Simplifies a line drawn by hand. The tolerance starts at `off` units and grows until the line has few enough points. */
export function simplified(points: readonly Pos[], off: number): readonly Pos[] {
  const line = simplify(points, off);
  return line.length > MAX_POINTS ? simplified(points, off * 1.5) : line;
}
