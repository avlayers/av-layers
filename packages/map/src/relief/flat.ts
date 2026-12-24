/** Triangles of flat colour: bands, arrows, walls. Each corner is east, up, south, red, green, blue, opacity. */
import type { Vec3 } from './gl.ts';

export type Corners = number[];
export type Color = Vec3;
export const WHITE: Color = [1, 1, 1];
export function quad(out: Corners, a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: Color, alpha: number): void {
  for (const [x, y, z] of [a, b, c, c, b, d]) out.push(x, y, z, color[0], color[1], color[2], alpha);
}
/** A band that always shows its face to the camera; `back` is the camera's axis towards the eye. */
export function band(
  out: Corners,
  a: Vec3,
  b: Vec3,
  wide: number,
  color: Color,
  alpha: number,
  back: Vec3,
  end = wide
): void {
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const n: Vec3 = [d[1] * back[2] - d[2] * back[1], d[2] * back[0] - d[0] * back[2], d[0] * back[1] - d[1] * back[0]];
  const l = Math.hypot(...n) || 1;
  const off = (p: Vec3, by: number): Vec3 => [p[0] + (n[0] / l) * by, p[1] + (n[1] / l) * by, p[2] + (n[2] / l) * by];
  quad(out, off(a, -wide), off(a, wide), off(b, -end), off(b, end), color, alpha);
}
/** An arrow lying in the wind (east, north) at one height. */
export function arrow(
  out: Corners,
  from: Vec3,
  [east, north]: readonly [number, number],
  long: number,
  color: Color,
  back: Vec3
): void {
  const n = Math.hypot(east, north) || 1;
  const dx = east / n;
  const dz = -north / n;
  const w = long * 0.055;
  const tip: Vec3 = [from[0] + dx * long, from[1], from[2] + dz * long];
  const neck: Vec3 = [from[0] + dx * long * 0.72, from[1], from[2] + dz * long * 0.72];
  for (const [ink, thick] of [
    [WHITE, 1.9],
    [color, 1]
  ] as const) {
    band(out, from, neck, w * 0.5 * thick, ink, 1, back);
    for (const side of [-1, 1])
      band(
        out,
        [neck[0] - dz * side * w * 2.7 - dx * w, from[1], neck[2] + dx * side * w * 2.7 - dz * w],
        tip,
        w * 0.5 * thick,
        ink,
        1,
        back
      );
  }
}
