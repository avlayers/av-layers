/** Flat shapes as triangles: areas, lines and arrows. A vertex is east, up, south, red, green, blue, opacity. */
import { clamp } from '@av/sky/math';
import earcut, { flatten } from 'earcut';
import type { Pose } from './camera.ts';
import type { Vec3 } from './gl.ts';

export type Corners = number[];
export type Color = Vec3;
interface Ink {
  readonly color: Color;
  readonly opacity: number;
}
/** The widths at the start and at the end of a line are shares of the distance between the subject and the camera. */
interface LineInk extends Ink {
  readonly width: number;
  readonly end?: number;
}
interface ArrowInk {
  readonly color: Color;
  readonly halo: Color;
}
type Camera = Pick<Pose, 'axes' | 'zoom' | 'eye'>;

export function quad(
  out: Corners,
  [a, b, c, d]: readonly [Vec3, Vec3, Vec3, Vec3],
  { color: [red, green, blue], opacity }: Ink
): void {
  for (const [x, y, z] of [a, b, c, c, b, d]) out.push(x, y, z, red, green, blue, opacity);
}
/** A horizontal area: its outline, then the holes in it. */
export function area(out: Corners, rings: readonly (readonly Vec3[])[], { color, opacity }: Ink): void {
  const corners = rings.flat();
  const { vertices, holes } = flatten(rings.map(ring => ring.map(([x, , z]) => [x, z])));
  for (const i of earcut(vertices, holes)) out.push(...corners[i]!, ...color, opacity);
}
/** Faces the camera. `back` is the axis from the subject to the camera, `half` the widths at both ends to each side, km. */
function band(out: Corners, a: Vec3, b: Vec3, half: readonly [number, number], ink: Ink, back: Vec3): void {
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const n: Vec3 = [d[1] * back[2] - d[2] * back[1], d[2] * back[0] - d[0] * back[2], d[0] * back[1] - d[1] * back[0]];
  const l = Math.hypot(...n) || 1;
  const off = (p: Vec3, by: number): Vec3 => [p[0] + (n[0] / l) * by, p[1] + (n[1] / l) * by, p[2] + (n[2] / l) * by];
  const [start, end] = half;
  quad(out, [off(a, -start), off(a, start), off(b, -end), off(b, end)], ink);
}
/** A line in front of the subject is as thick on the screen as one at its distance. */
export function line(out: Corners, a: Vec3, b: Vec3, ink: LineInk, { axes, zoom, eye }: Camera): void {
  const { width, end = width } = ink;
  const [x, y, z] = axes.z;
  const far = (p: Vec3): number => clamp((eye[0] - p[0]) * x + (eye[1] - p[1]) * y + (eye[2] - p[2]) * z, 0, zoom);
  band(out, a, b, [far(a) * width, far(b) * end], ink, axes.z);
}
/** Proportions of an arrow in shares of its length: half its shaft, half its head, the start of the head. Its halo is wider by `halo`. */
const ARROW = { shaft: 0.0275, head: 0.1485, neck: 0.72, barb: 0.055, halo: 1.9 };
/** A horizontal arrow with the wind (east, north), `long` km. */
export function arrow(
  out: Corners,
  from: Vec3,
  [east, north]: readonly [number, number],
  long: number,
  { color, halo }: ArrowInk,
  { axes }: Camera
): void {
  const speed = Math.hypot(east, north) || 1;
  const [dx, dz] = [(east / speed) * long, (-north / speed) * long];
  const { shaft, head, neck, barb } = ARROW;
  const ahead = (by: number, aside = 0): Vec3 => [
    from[0] + dx * by - dz * aside,
    from[1],
    from[2] + dz * by + dx * aside
  ];
  for (const [ink, thick] of [
    [halo, ARROW.halo],
    [color, 1]
  ] as const) {
    const half = [long * shaft * thick, long * shaft * thick] as const;
    const look = { color: ink, opacity: 1 };
    band(out, from, ahead(neck), half, look, axes.z);
    for (const side of [-1, 1]) band(out, ahead(neck - barb, side * head), ahead(1), half, look, axes.z);
  }
}
