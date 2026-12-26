/** The heights at which a route is flown: climbs in lift, and glides between them. */
import { flyingHeights, type Flight } from '@av/pilot';
import { clamp, f, mix } from '@av/sky/math';

/** Metres along the route, and height above the sea. */
export type Way = readonly (readonly [metres: number, z: number])[];
/** Height above the ground at the start and at the end, m. */
const START = 60;
const END = 20;
const UNKNOWN = flyingHeights(0, null);
/** `ratio` is the glide ratio of the wing. */
export function flownWay({ stretches, metres, ends: [from, to] }: Flight, ratio: number): Way {
  let z = (from ?? 0) + START;
  let isClimbing = true;
  const way: [metres: number, z: number][] = [[0, z]];
  for (const { metres: at, length, heights } of stretches) {
    const { floor, low, high } = heights ?? UNKNOWN;
    if (isClimbing || z < low) {
      z = high;
      way.push([at, z]);
    }
    z -= length / ratio;
    isClimbing = z < low;
    way.push([at + length, Math.max(z, floor)]);
  }
  way[way.length - 1] = [metres, (to ?? 0) + END];
  return way;
}

/** Sums of the same lengths in another order differ by less than this, m. */
const SAME = 1;
/** Height above the sea at a distance along the route; after a climb there. */
export function heightOn(way: Way, metres: number): number {
  const next = way.findIndex(([at]) => at > metres + SAME);
  if (next < 0) return way.at(-1)![1];
  const [[a, low], [b, high]] = [way[Math.max(0, next - 1)]!, way[next]!];
  return mix(low, high, clamp((metres - a) / (b - a)));
}

/** A line is a climb if it moves less than this to the side and more than this up, px. */
const STRAIGHT = 1.5;
const CLIMB = 9;
/** One turn of the spiral: its height, half its width and half its depth, px, and its number of corners. */
const TURN = { high: 8.5, wide: 4.4, deep: 1.8, corners: 8 };
/** The path of a way in a picture, with spirals for the climbs. */
export function flownPath(points: readonly (readonly [x: number, y: number])[]): string {
  return points
    .map(([x, y], i) => {
      const before = points[i - 1];
      if (!before) return `M${f(x)} ${f(y)}`;
      const up = before[1] - y;
      if (Math.abs(x - before[0]) >= STRAIGHT || up <= CLIMB) return `L${f(x)} ${f(y)}`;
      const turns = Math.max(1, Math.round(up / TURN.high));
      const corners = turns * TURN.corners;
      return Array.from({ length: corners }, (_, n) => {
        const share = (n + 1) / corners;
        const angle = share * turns * 2 * Math.PI;
        const px = x + TURN.wide * Math.sin(angle);
        const py = before[1] - up * share + TURN.deep * (Math.cos(angle) - 1);
        return `L${f(px)} ${f(py)}`;
      }).join('');
    })
    .join('');
}
/** The place of the wing: the middle of a long glide in the second half of the route. */
export function wingOn(way: Way): readonly [metres: number, z: number] | null {
  const from = way.findIndex(([metres, z], i) => {
    const next = way[i + 1];
    return i > way.length / 2 && next !== undefined && next[0] - metres > 100 && next[1] < z;
  });
  if (from < 0) return null;
  const [a, b] = [way[from]!, way[from + 1]!];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}
