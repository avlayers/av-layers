/** Lines on the map: the limits of a route, and simplification of lines drawn by hand. */
import { lonNear } from '@av/contracts/longitude';
import { minBy } from '@av/sky/math';
import {
  between,
  distance,
  doMeet,
  isInBox,
  lengthOf,
  nearestOn,
  WORLD,
  xNear,
  xy,
  type Box,
  type LatLon,
  type Pos
} from './geo.ts';

/** The greatest number of points and length of a link, the same as in v1. */
export const MAX_POINTS = 30;
export const MAX_LENGTH_M = 500_000;
/** Two points this close together count as one, m. */
const SAME_POINT_M = 1;

const isPos = (point: Pos | LatLon): point is Pos => Array.isArray(point);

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

/** Converts geographic or world turnpoints into one continuous line across ±180°, starting in the canonical world copy. */
export function routeLine(points: readonly (Pos | LatLon)[]): readonly Pos[] {
  if (!points.length) return [];
  let near = WORLD / 2;
  return points.map(point => {
    if (isPos(point)) {
      const x = xNear(point[0], near);
      near = x;
      return x === point[0] ? point : [x, point[1]];
    }
    const lon = lonNear(point.lon, near / 1024 - 180);
    const pos = xy(point.lat, lon);
    near = pos[0];
    return pos;
  });
}

/** Removes points that are at the same place as the one before. */
export function withoutRepeats(points: readonly Pos[]): readonly Pos[] {
  const line: Pos[] = [];
  for (const at of routeLine(points)) {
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
    for (; left < metres; left += every) stops.push(between(a, b, left / metres));
    left -= metres;
  }
  return [...stops, points.at(-1)!];
}

interface From {
  /** Distance from the start, m. */
  readonly metres: number;
  /** Places on the line are equally near if their distances from `at` differ by less, units. */
  readonly within: number;
}
/** The place at a distance from the start of a line, m. */
export function placeOn(points: readonly Pos[], metres: number): Pos {
  if (metres <= 0) return points[0]!;
  let left = metres;
  for (const [i, to] of points.slice(1).entries()) {
    const from = points[i]!;
    const length = distance(from, to);
    if (length === 0) continue;
    if (left <= length) return between(from, to, left / length);
    left -= length;
  }
  return points.at(-1)!;
}
/** Distance from the start to the place on a line nearest to `at`, m. Of equally near ones, as on the way back, the next one to `from`. */
export function metresTo(points: readonly Pos[], at: Pos, from: From): number {
  let start = 0;
  const places = points.slice(1).map((b, i) => {
    const a = points[i]!;
    const near: Pos = [xNear(at[0], (a[0] + b[0]) / 2), at[1]];
    const { share, off } = nearestOn(a, b, near);
    const metres = start + distance(a, b) * share;
    start += distance(a, b);
    return { metres, off };
  });
  const least = Math.min(...places.map(({ off }) => off));
  const near = places.filter(({ off }) => off <= least + from.within);
  return minBy(near, ({ metres }) => Math.abs(metres - from.metres))?.metres ?? 0;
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
