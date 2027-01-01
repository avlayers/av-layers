/** Places along a line and distances on it. Apart from line.ts, so callers of the route shape alone do not carry them. */
import { minBy } from '@av/air/math';
import { between, distance, nearestOn, xNear, type Pos } from './geo.ts';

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
