/** The heights at which a route is flown: climbs in lift, and glides between them. */
import type { Flight } from '@av/pilot';
import { clamp, f, mix } from '@av/sky/math';

type Stretch = Flight['stretches'][number];
/** Metres along the route, and height above the sea. */
export type Way = readonly (readonly [metres: number, z: number])[];
/** Height above the ground at the start and at the end, m. */
const START = 60;
const END = 20;
/** A climb ends this far below the top of the lift, and the next one starts this much lower, m. */
const UNDER_TOP = 120;
const USED = 900;
/** Least heights above the ground, m: at the end of a climb, at the start of one, and on the way. */
const LEAST = { top: 150, glide: 220, line: 120 };
const GLIDE = 9;
/** Between these heights a pilot climbs and glides on a stretch, m above the sea. */
function bandOf({ ground, top }: Stretch): { readonly low: number; readonly high: number } {
  const floor = ground ?? 0;
  const high = Math.max(floor + LEAST.top, (top ?? floor) - UNDER_TOP);
  return { low: Math.max(floor + LEAST.glide, high - USED), high };
}
/** The mean height on a stretch, m above the sea. */
export function meanHeight(stretch: Stretch): number {
  const { low, high } = bandOf(stretch);
  return (low + high) / 2;
}
export function flownWay({ stretches, metres }: Flight): Way {
  const groundAt = (i: number): number => stretches.at(i)!.ground ?? 0;
  const step = metres / stretches.length;
  let z = groundAt(0) + START;
  let isClimbing = true;
  const way: [metres: number, z: number][] = [[0, z]];
  for (const stretch of stretches) {
    const { metres: at } = stretch;
    const { low, high } = bandOf(stretch);
    if (isClimbing || z < low) {
      z = high;
      way.push([at, z]);
    }
    z -= step / GLIDE;
    isClimbing = z < low;
    way.push([at + step, Math.max(z, (stretch.ground ?? 0) + LEAST.line)]);
  }
  way[way.length - 1] = [metres, groundAt(-1) + END];
  return way;
}

/** Height above the sea at a distance along the route; after a climb there. */
export function heightOn(way: Way, metres: number): number {
  const next = way.findIndex(([at]) => at > metres);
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
