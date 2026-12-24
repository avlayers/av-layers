/** Lines through points, the base of every drawn sign. */
import { clamp, f } from '../math.ts';

/** A point on the paper. */
export type Pt = readonly [x: number, y: number];
/** A stroke with round ends that fills nothing. */
export const LINE = 'fill="none" stroke-linecap="round" stroke-linejoin="round"';

/** A soft curve through points, to be appended after a move or line to the first one. */
export function smooth(points: readonly Pt[]): string {
  let d = '';
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i - 1] ?? points[i];
    const b = points[i];
    const c = points[i + 1];
    const e = points[i + 2] ?? c;
    d += `C${f(b[0] + (c[0] - a[0]) / 6)} ${f(b[1] + (c[1] - a[1]) / 6)} ${f(c[0] - (e[0] - b[0]) / 6)} ${f(c[1] - (e[1] - b[1]) / 6)} ${f(c[0])} ${f(c[1])}`;
  }
  return d;
}
/** A soft curve that starts at its first point. */
export const through = (points: readonly Pt[]): string => `M${f(points[0][0])} ${f(points[0][1])}${smooth(points)}`;

/** Height of a line of points at `x`. The line runs left or right, never back. */
export function heightOn(points: readonly Pt[], x: number): number {
  const forward = points.at(-1)![0] > points[0][0];
  const passed = (at: number) => (forward ? at < x : at > x);
  let i = 0;
  while (i < points.length - 2 && passed(points[i + 1][0])) i++;
  const a = points[i];
  const b = points[i + 1] ?? a;
  return a[1] + (b[1] - a[1]) * clamp((x - a[0]) / (b[0] - a[0] || 1));
}

/** Chevrons on top of each other, `step` apart: one for every m/s of lift. Torn thermals sway. */
export function ladder(
  x: number,
  y: number,
  rungs: number,
  { half, rise, step }: { readonly half: number; readonly rise: number; readonly step: number },
  torn = false
): string {
  let d = '';
  for (let i = 0; i < rungs; i++) {
    const side = i % 2 ? 3 : -3;
    d += `M${f(x - half + (torn ? side : 0))} ${f(y + i * step)}l${half} ${-rise} ${half} ${rise}`;
  }
  return d;
}
