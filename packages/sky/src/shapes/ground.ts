/** The ground, fog, smoke, flag, windsock and launch. */
import { clamp, f, KMH, seededRandom } from '@av/air/math';
import type { Side } from '@av/air';
import { circle, gradient, path, placed, type Data } from '../svg.ts';
import type { Pt } from './line.ts';

/** The ground below a line from the left to the right edge of a sheet. */
export function ground(line: readonly Pt[], width: number, height: number): string {
  const [first, last] = [line[0]!, line.at(-1)!];
  const points = line.map(([x, y]) => `L${f(x)} ${f(y)}`).join('');
  return path('ground', `M-3 ${f(height + 3)}V${f(first[1])}${points}L${f(width + 3)} ${f(last[1])}V${f(height + 3)}Z`);
}

/** Fog from the ground up to `top`. */
export function fog(top: readonly Pt[], foot: number, id: string): string {
  const [x0, first] = top[0]!;
  const x1 = top.at(-1)![0];
  const count = Math.max(2, Math.round((x1 - x0) / 34));
  const wide = (x1 - x0) / count;
  const heightAt = (i: number) => top[Math.min(top.length - 1, Math.round((i / count) * (top.length - 1)))]![1];
  let d = `M${f(x0)} ${f(foot)}L${f(x0)} ${f(first)}`;
  for (let i = 0; i < count; i++)
    d += `q${f(wide / 2)} ${f(-7 - 3 * seededRandom(i))} ${f(wide)} ${f(heightAt(i + 1) - (i ? heightAt(i) : first))}`;
  const shading = gradient(id, [
    ['fog-top', 0],
    ['fog', 1]
  ]);
  return shading + path('fog-bank', `${d}L${f(x1)} ${f(foot)}Z`, { fill: id });
}

/** Smoke leaves a chimney with the wind, straight up, or flat below an inversion. */
function plume(x: number, y: number, limit: number | null, blow: number): string {
  const strength = Math.min(1, Math.abs(blow));
  if (strength > 0.35) {
    const way = blow >= 0 ? 1 : -1;
    const lift = 1 - strength;
    return `M${f(x)} ${f(y)}c${f(way * 6)} -3 ${f(way * 12)} ${f(-2 - lift * 10)} ${f(way * 24)} ${f(-3 - lift * 12)}s${f(way * 14)} 1 ${f(way * 22)} -1`;
  }
  if (limit === null) return `M${f(x)} ${f(y)}c-4 -5 5 -8 1 -14s4 -8 2 -13`;
  const top = Math.max(limit + 3, y - 45);
  const middle = (y + top) / 2;
  return `M${f(x)} ${f(y)}C${f(x - 3)} ${f(middle)} ${f(x + 3)} ${f(middle)} ${f(x)} ${f(top + 4)}M${f(x - 26)} ${f(top + 1)}q13 -3 26 1.5q14 -5 32 -.5`;
}
/** A house with smoke. `limit` is the height of an inversion on the paper; `blow` is the wind from -1 to 1, positive to the right. */
export function smoke(x: number, y: number, limit: number | null, blow: number): string {
  const d = plume(x + 1.8, y - 15, limit, blow);
  return (
    path('smoke-haze', d) +
    path('smoke', d) +
    path('house', `M${f(x - 7)} ${f(y)}v-6.5l6-4.5 6 4.5v6.5z`) +
    path('chimney', `M${f(x + 1.8)} ${f(y - 10)}v-4.5`)
  );
}

/** The flag of a goal. */
export const flag = (x: number, y: number): string => path('flag', `M${f(x)} ${f(y)}v-16l10.5 3.3-10.5 4.2`);

interface SockWind {
  /** m/s */
  readonly speed: number;
  /** From the front it blows to the right, from behind to the left. */
  readonly side: Side;
}
interface SockStyle {
  readonly scale?: number;
  /** Height of the pole at scale 1, px. */
  readonly pole?: number;
  readonly data?: Data;
}
/** A windsock that blows towards the viewer: the sign of a wind across the picture. */
export const sockFromEnd = (x: number, y: number): string =>
  circle('sock', x, y, 6.4) + circle('sock-ring', x + 2.4, y + 1.8, 4.9) + circle('sock', x + 4.2, y + 3.2, 3.8);
/** A windsock on its pole. It hangs down in calm air. Without a known wind there is only the pole. */
export function windsock(
  x: number,
  y: number,
  wind: SockWind | null,
  { scale = 1, pole = 34, data = {} }: SockStyle = {}
): string {
  const post = path('pole', `M0 0v${-pole}`, data);
  if (!wind) return placed({ x, y, scale }, post);
  const lift = clamp((wind.speed * KMH - 4) / 22);
  if (wind.side === 'side' && lift > 0) return placed({ x, y, scale }, post + sockFromEnd(0, 2 - pole));
  const droop = 82 - 74 * lift;
  const cloth = path('sock', 'M1.5 -4.5l19 2.3v4.4l-19 2.3z') + path('sock-stripes', 'M8 -3.7v7.4M14 -3v6');
  const flying = placed({ y: 2 - pole, side: wind.side === 'behind' ? -1 : 1, turn: droop }, cloth);
  return placed({ x, y, scale }, post + flying);
}
/** The dot that marks a launch. */
export const launchDot = (x: number, y: number, r = 5): string => circle('launch-dot', x, y, r);
