/** The heights at which a route is flown, as a line in a picture. */
import type { Way } from '@av/pilot';
import { f } from '@av/sky/math';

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
/** Distance of the wing from the start until it is moved, m: the middle of a long glide in the second half of the route. */
export function restOn(way: Way): number | null {
  const from = way.findIndex(([metres, z], i) => {
    const next = way[i + 1];
    return i > way.length / 2 && next !== undefined && next[0] - metres > 100 && next[1] < z;
  });
  return from < 0 ? null : (way[from]![0] + way[from + 1]![0]) / 2;
}
