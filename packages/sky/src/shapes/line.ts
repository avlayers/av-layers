/** Curves through points. */
import { clamp, f } from '@av/air/math';

/** A point in px. */
export type Pt = readonly [x: number, y: number];

const slopeOf = ([x0, y0]: Pt, [x1, y1]: Pt): number => (y1 - y0) / (x1 - x0 || 1);
/** The slope of the curve at a point: the harmonic mean of the ones beside it, and level at a highest or lowest point (Fritsch and Butland, 1984). */
function slopeAt(points: readonly Pt[], i: number): number {
  const [before, at, after] = [points[i - 1], points[i]!, points[i + 1]];
  if (!before) return after ? slopeOf(at, after) : 0;
  if (!after) return slopeOf(before, at);
  const [a, b] = [slopeOf(before, at), slopeOf(at, after)];
  return a * b > 0 ? (2 * a * b) / (a + b) : 0;
}
/**
 * A smooth curve through points, to append to a path that ends at the first one. Between two points it is never higher or lower than both.
 * `from` and `to` limit it to a part of the points.
 */
export function smooth(points: readonly Pt[], from = 0, to = points.length - 1): string {
  let d = '';
  for (let i = from; i < to; i++) {
    const [x0, y0] = points[i]!;
    const [x1, y1] = points[i + 1]!;
    const third = (x1 - x0) / 3;
    d += `C${f(x0 + third)} ${f(y0 + slopeAt(points, i) * third)} ${f(x1 - third)} ${f(y1 - slopeAt(points, i + 1) * third)} ${f(x1)} ${f(y1)}`;
  }
  return d;
}
/** The same curve as a path of its own. */
export const through = (points: readonly Pt[]): string => `M${f(points[0]![0])} ${f(points[0]![1])}${smooth(points)}`;
/** The area between two curves. */
export function strip(above: readonly Pt[], below: readonly Pt[]): string {
  const back = [...below].reverse();
  return `${through(above)}L${f(back[0]![0])} ${f(back[0]![1])}${smooth(back)}Z`;
}
/** A horizontal line. */
export const flat = (x0: number, x1: number, y: number): readonly Pt[] => [
  [x0, y],
  [(x0 + x1) / 2, y],
  [x1, y]
];
/** Straight lines from point to point. */
export const polyline = (points: readonly Pt[]): string =>
  points.map(([x, y], i) => `${i ? 'L' : 'M'}${f(x)} ${f(y)}`).join('');

/** Height of a curve at `x`. Its points run to the left or to the right. */
export function heightOn(points: readonly Pt[], x: number): number {
  const forward = points.at(-1)![0] > points[0]![0];
  const passed = (at: number) => (forward ? at < x : at > x);
  let i = 0;
  while (i < points.length - 2 && passed(points[i + 1]![0])) i++;
  const a = points[i]!;
  const b = points[i + 1] ?? a;
  return a[1] + (b[1] - a[1]) * clamp((x - a[0]) / (b[0] - a[0] || 1));
}
