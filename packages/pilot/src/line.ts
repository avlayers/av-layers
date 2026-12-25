/** Lines on the map: what a route can be, and how a hand-drawn one becomes one. */
import { distance, type Pos } from './geo.ts';

/** What a link carries, in the old app too. */
export const MOST_POINTS = 30;
export const LONGEST_M = 500_000;
/** Two points this close together are one, m. */
const TWINS_M = 1;

/** Without points that stand on the one before. */
export function apart(points: readonly Pos[]): readonly Pos[] {
  const line: Pos[] = [];
  for (const at of points) {
    const before = line.at(-1);
    if (!before || distance(before, at) >= TWINS_M) line.push(at);
  }
  return line;
}
/** Whether a line is short enough to be kept and sent. */
export function isSendable(points: readonly Pos[]): boolean {
  const metres = points.slice(1).reduce((sum, at, i) => sum + distance(points[i]!, at), 0);
  return points.length <= MOST_POINTS && metres <= LONGEST_M;
}

/** Keeps the points that stick out by more than `off` units. */
export function simplify(points: readonly Pos[], off: number): readonly Pos[] {
  if (points.length < 3) return points;
  const a = points[0]!;
  const b = points.at(-1)!;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  let most = 0;
  let at = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!;
    const d = Math.abs((b[1] - a[1]) * p[0] - (b[0] - a[0]) * p[1] + b[0] * a[1] - b[1] * a[0]) / length;
    if (d > most) {
      most = d;
      at = i;
    }
  }
  return most > off
    ? [...simplify(points.slice(0, at + 1), off).slice(0, -1), ...simplify(points.slice(at), off)]
    : [a, b];
}
/** A hand-drawn line without bumps of up to `off` units, or larger ones where it would have too many points. */
export function straightened(points: readonly Pos[], off: number): readonly Pos[] {
  const line = simplify(points, off);
  return line.length > MOST_POINTS ? straightened(points, off * 1.5) : line;
}
