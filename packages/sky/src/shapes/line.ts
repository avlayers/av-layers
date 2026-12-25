/** Curves through points. */
import { clamp, f } from '../math.ts';

/** A point in px. */
export type Pt = readonly [x: number, y: number];

/** A smooth curve through points, to append to a path that ends at the first one. `from` and `to` limit it to a part of the points. */
export function smooth(points: readonly Pt[], from = 0, to = points.length - 1): string {
  let d = '';
  for (let i = from; i < to; i++) {
    const a = points[i - 1] ?? points[i];
    const b = points[i];
    const c = points[i + 1];
    const e = points[i + 2] ?? c;
    d += `C${f(b[0] + (c[0] - a[0]) / 6)} ${f(b[1] + (c[1] - a[1]) / 6)} ${f(c[0] - (e[0] - b[0]) / 6)} ${f(c[1] - (e[1] - b[1]) / 6)} ${f(c[0])} ${f(c[1])}`;
  }
  return d;
}
/** The same curve as a path of its own. */
export const through = (points: readonly Pt[]): string => `M${f(points[0][0])} ${f(points[0][1])}${smooth(points)}`;
/** The area between two curves. */
export function strip(above: readonly Pt[], below: readonly Pt[]): string {
  const back = [...below].reverse();
  return `${through(above)}L${f(back[0][0])} ${f(back[0][1])}${smooth(back)}Z`;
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
  const forward = points.at(-1)![0] > points[0][0];
  const passed = (at: number) => (forward ? at < x : at > x);
  let i = 0;
  while (i < points.length - 2 && passed(points[i + 1][0])) i++;
  const a = points[i];
  const b = points[i + 1] ?? a;
  return a[1] + (b[1] - a[1]) * clamp((x - a[0]) / (b[0] - a[0] || 1));
}
