/** How a flight goes up and down: circles where there is lift, glides in between. */
import type { Flight } from '@av/pilot';
import { f } from '@av/sky/math';

/** Metres along the line, and height above the sea. */
export type Way = readonly (readonly [metres: number, z: number])[];
/** Over the ground at the start and at the end, m. */
const START = 60;
const END = 20;
/** Climbs end this far under the top of the lift, and the next one begins this much lower. Never closer to the ground than that, m. */
const UNDER_TOP = 120;
const USED = 900;
const LEAST = { top: 150, glide: 220, line: 120 };
const GLIDE = 9;
export function flownWay({ stretches, metres }: Flight): Way {
  const groundAt = (i: number): number => stretches.at(i)!.air?.ground ?? 0;
  const step = metres / stretches.length;
  let z = groundAt(0) + START;
  let isClimbing = true;
  const way: [metres: number, z: number][] = [[0, z]];
  for (const { air, metres: at } of stretches) {
    const ground = air?.ground ?? 0;
    const high = Math.max(ground + LEAST.top, (air?.top ?? ground) - UNDER_TOP);
    const low = Math.max(ground + LEAST.glide, high - USED);
    if (isClimbing || z < low) {
      z = high;
      way.push([at, z]);
    }
    z -= step / GLIDE;
    isClimbing = z < low;
    way.push([at + step, Math.max(z, ground + LEAST.line)]);
  }
  way[way.length - 1] = [metres, groundAt(-1) + END];
  return way;
}

/** A climb goes straight up by at least this much, px. */
const STRAIGHT = 1.5;
const CLIMB = 9;
/** One turn of the spiral: its height, half its width, half its depth, px, and its corners. */
const TURN = { high: 8.5, wide: 4.4, deep: 1.8, corners: 8 };
/** The line on paper, with a spiral wherever it climbs. */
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
/** Middle of a long glide in the second half of the flight, where the wing is drawn. */
export function wingOn(way: Way): readonly [metres: number, z: number] | null {
  const from = way.findIndex(([metres, z], i) => {
    const next = way[i + 1];
    return i > way.length / 2 && next !== undefined && next[0] - metres > 100 && next[1] < z;
  });
  if (from < 0) return null;
  const [a, b] = [way[from]!, way[from + 1]!];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}
