/**
 * The glide range of a wing over terrain, with the wind at every height.
 *
 * `reach` searches outwards from the start and stores the greatest possible arrival height for every cell. Paths can have any angle and
 * bend around ridges. `fly` follows one of these paths in short steps and measures it.
 * The ground is a grid of heights and the wind is a function, so this module has no map and no forecast.
 */

import { leastBy } from '@av/sky/math';

/** A wing in still air: glide ratio, airspeed, m/s, and additional sink, m/s. */
export interface Wing {
  readonly ratio: number;
  readonly speed: number;
  readonly sink: number;
}
/** A square grid of heights, `n` cells wide (odd) with `cell` metres each, first row in the north. The start is the middle cell. */
export interface Ground {
  readonly n: number;
  readonly cell: number;
  readonly z: Float32Array;
}
/** Wind to the east and to the north, m/s, at a position east and north of the start, m, and a height above the sea, m. */
export type WindAt = (east: number, north: number, height: number) => readonly [number, number];

const NO = Infinity;
/** Least height over ridges, m. While less height is lost, half of the loss is enough. */
const CLEAR = 50;
const keepAfter = (lost: number, most = CLEAR): number => Math.min(most, 0.5 * lost);
/**
 * A launch can be a few metres beside its position, and the grid can be too high or too low there. This close to the start a path may run
 * below the ground by this much, m, but only over ground that is not higher than the launch.
 */
const NEAR = 420;
const DIPS = 45;
const HIGHER = 15;

/** Height loss per metre in the direction (dx, dy), a unit vector. Infinity if the wind is stronger than the airspeed. */
export function loss(wing: Wing, u: number, v: number, dx: number, dy: number): number {
  const cross = u * dy - v * dx;
  const left = wing.speed * wing.speed - cross * cross;
  if (left <= 0) return NO;
  const over = Math.sqrt(left) + u * dx + v * dy;
  return over < 1.4 ? NO : (wing.speed / wing.ratio + wing.sink) / over;
}

/** Lower than any ground, also below the sea. */
const NOWHERE = -Infinity;
export const isReached = (height: number): boolean => height > NOWHERE;
export interface Reach {
  readonly ground: Ground;
  readonly start: number;
  /** Greatest arrival height of every cell, m above the sea; `NOWHERE` out of range. */
  readonly height: Float32Array;
  /** The previous cell of the path to every cell. */
  readonly from: Int32Array;
  /** km². */
  readonly area: number;
}

/** A heap of cells, highest first. */
class Highest {
  private readonly h: number[] = [];
  private readonly k: number[] = [];
  get size(): number {
    return this.h.length;
  }
  push(v: number, cell: number): void {
    const { h, k } = this;
    let i = h.length;
    h.push(v);
    k.push(cell);
    while (i) {
      const p = (i - 1) >> 1;
      if (h[p] >= v) break;
      h[i] = h[p];
      k[i] = k[p];
      i = p;
    }
    h[i] = v;
    k[i] = cell;
  }
  pop(): [number, number] {
    const { h, k } = this;
    const top: [number, number] = [h[0], k[0]];
    const v = h.pop()!;
    const cell = k.pop()!;
    const n = h.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && h[c + 1] > h[c]) c++;
        if (h[c] <= v) break;
        h[i] = h[c];
        k[i] = k[c];
        i = c;
      }
      h[i] = v;
      k[i] = cell;
    }
    return top;
  }
}

/** `alt` is the start height above the sea, `clear` the least height over obstacles, m. */
export function reach(ground: Ground, alt: number, wing: Wing, wind: WindAt, clear = 0): Reach {
  const { n, cell, z } = ground;
  const mid = n >> 1;
  const start = mid * n + mid;
  const all = n * n;
  const height = new Float32Array(all).fill(NOWHERE);
  const from = new Int32Array(all).fill(-1);
  const queue = new Highest();
  const winds: (readonly [number, number])[] = [];
  const east = (k: number) => ((k % n) - mid) * cell;
  const north = (k: number) => (mid - ((k / n) | 0)) * cell;
  const windOf = (k: number) => {
    winds[k] ??= wind(east(k), north(k), Math.max(z[k] + 80, height[k] - 120));
    return winds[k];
  };
  const isLeaving = (k: number) =>
    Math.hypot((k % n) - mid, ((k / n) | 0) - mid) * cell < NEAR && z[k] <= z[start] + HIGHER;
  const keep = (k: number, h: number) => (isLeaving(k) ? -DIPS : keepAfter(alt - h, Math.max(CLEAR, clear)));
  const arrive = (p: number, q: number) => {
    const dx = (q % n) - (p % n);
    const dy = ((p / n) | 0) - ((q / n) | 0);
    const d = Math.hypot(dx, dy);
    const [u, v] = windOf(p);
    return height[p] - d * cell * loss(wing, u, v, dx / d, dy / d);
  };
  const free = (p: number, q: number, h: number) => {
    const pi = p % n;
    const pj = (p / n) | 0;
    const dx = (q % n) - pi;
    const dy = ((q / n) | 0) - pj;
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    for (let s = 1; s < m; s++) {
      const k = Math.round(pj + (dy * s) / m) * n + Math.round(pi + (dx * s) / m);
      const at = height[p] + ((h - height[p]) * s) / m;
      if (at < z[k] + keep(k, at)) return false;
    }
    return true;
  };
  height[start] = alt;
  from[start] = start;
  queue.push(alt, start);
  const clears = (k: number, h: number) => h >= z[k] + keep(k, h);
  const next = [-1, 1, -n, n, -n - 1, -n + 1, n - 1, n + 1];
  while (queue.size) {
    const [h, c] = queue.pop();
    if (h < height[c] - 0.02) continue;
    const ci = c % n;
    const cj = (c / n) | 0;
    if (!ci || !cj || ci === n - 1 || cj === n - 1) continue;
    /* the path goes straight from the previous corner if the wind is similar there and nothing is in the way */
    const origin = from[c];
    const far = Math.hypot(ci - (origin % n), cj - ((origin / n) | 0)) > 12;
    const p = far ? c : origin;
    for (const step of next) {
      const q = c + step;
      const straight = arrive(p, q);
      const direct = clears(q, straight) && (p === c || free(p, q, straight));
      const reached = direct ? straight : arrive(c, q);
      if (reached <= height[q] + 0.5 || (!direct && !clears(q, reached))) continue;
      height[q] = reached;
      from[q] = direct ? p : c;
      queue.push(reached, q);
    }
  }
  const cells = height.reduce((sum, one) => sum + Number(isReached(one)), 0);
  return { ground, start, height, from, area: (cells * cell * cell) / 1e6 };
}

/** The corners of the best path to a cell in metres east and north, start first. Null out of range. */
export function pathTo(r: Reach, k: number): [number, number][] | null {
  const { n, cell } = r.ground;
  const mid = n >> 1;
  if (!isReached(r.height[k] ?? NOWHERE)) return null;
  const out: [number, number][] = [];
  const at = (q: number): [number, number] => [((q % n) - mid) * cell, (mid - ((q / n) | 0)) * cell];
  for (let q = k, i = 0; i < 80; i++) {
    out.push(at(q));
    if (r.from[q] === q) break;
    q = r.from[q];
  }
  return out.reverse();
}

type Corner = readonly [east: number, north: number];
/** The end of a short piece of a path, m east and north. */
interface Stride {
  readonly east: number;
  readonly north: number;
  /** Its direction, a unit vector, and its length, m. */
  readonly dx: number;
  readonly dy: number;
  readonly length: number;
}
/** The longest step, and the shortest leg that counts, m. */
const STRIDE = 80;
const LEAST = 1;
function stridesOf(path: readonly Corner[]): readonly Stride[] {
  return path.slice(1).flatMap(([toEast, toNorth], i) => {
    const [east, north] = path[i];
    const [e, n] = [toEast - east, toNorth - north];
    const leg = Math.hypot(e, n);
    if (leg < LEAST) return [];
    const count = Math.ceil(leg / STRIDE);
    const way = { dx: e / leg, dy: n / leg, length: leg / count };
    return Array.from({ length: count }, (_, k): Stride => {
      const share = (k + 1) / count;
      return { ...way, east: east + e * share, north: north + n * share };
    });
  });
}

/** Distance flown, height of the wing, height of the ground, and position. */
interface Step {
  readonly m: number;
  readonly z: number;
  readonly ground: number;
  readonly east: number;
  readonly north: number;
}
type Low = Pick<Step, 'm' | 'east' | 'north'> & { readonly height: number };
interface Passed {
  /** The least height above the ground on the way, without the start and the goal. */
  readonly low: Low | null;
  /** Passes every ridge at the least height or more. */
  readonly clears: boolean;
  /** The first contact with the ground before the goal. */
  readonly hit: Pick<Step, 'm' | 'east' | 'north'> | null;
}
/** Precision of the ground, m. A path counts as blocked only below it. */
const GRAZES = 8;
/** Distance from the goal at which low heights are normal, and at which contact is a landing, m. */
const FINAL = 500;
const LANDS = 60;
/** Share of the least height that is enough on a path of the search, which knows the cells but not the ground between them. */
const SHARE = 0.5;
/** Checks the steps of a path. */
function passedBy(steps: readonly Step[], goal: Corner, isFound: boolean): Passed {
  const [start] = steps;
  const isLeaving = ({ m, ground }: Step): boolean => m < NEAR && ground <= start.ground + HIGHER;
  const away = ({ east, north }: Step): number => Math.hypot(goal[0] - east, goal[1] - north);
  const over = ({ z, ground }: Step): number => z - ground;
  const between = steps.filter(step => !isLeaving(step) && away(step) > FINAL);
  const lowest = leastBy(between, over);
  const hit = steps.find(step => away(step) > LANDS && over(step) < (isLeaving(step) ? -DIPS : -GRAZES));
  return {
    low: lowest && { height: over(lowest), m: lowest.m, east: lowest.east, north: lowest.north },
    clears: between.every(step => over(step) >= keepAfter(start.z - step.z) * (isFound ? SHARE : 1)),
    hit: hit ?? null
  };
}
interface Flown extends Passed {
  readonly steps: readonly Step[];
  /** Height above the ground on arrival, m; negative if the glide is too short. */
  readonly arrive: number;
  readonly metres: number;
  readonly minutes: number;
  /** The glide ratio that the straight line to the goal needs, and the one of this wing in this air. */
  readonly need: number;
  readonly have: number;
  /** Mean wind along the path, m/s, positive from behind. */
  readonly push: number;
}
/** Height loss per metre against a headwind that is stronger than the airspeed. */
const WORST = 2;
/** Flies along straight legs and measures the path. `goalHeight` is the least height at the goal. `isFound`: the path is a result of the search. */
export function fly(
  path: readonly Corner[],
  alt: number,
  wing: Wing,
  height: (east: number, north: number) => number,
  wind: WindAt,
  goalHeight = 0,
  isFound = true
): Flown {
  const [first] = path;
  const goal = path.at(-1)!;
  const steps: Step[] = [{ m: 0, z: alt, ground: height(...first), east: first[0], north: first[1] }];
  let z = alt;
  let m = 0;
  let seconds = 0;
  let pushed = 0;
  for (const { east, north, dx, dy, length } of stridesOf(path)) {
    const ground = height(east, north);
    const [u, v] = wind(east, north, Math.max(ground + 60, z - 40));
    const lost = length * Math.min(loss(wing, u, v, dx, dy), WORST);
    z -= lost;
    m += length;
    seconds += lost / (wing.speed / wing.ratio + wing.sink || 1);
    pushed += length * (u * dx + v * dy);
    steps.push({ m, z, ground, east, north });
  }
  const end = steps.at(-1)!;
  const drop = alt - end.ground - goalHeight;
  return {
    ...passedBy(steps, goal, isFound),
    steps,
    arrive: end.z - end.ground,
    metres: m,
    minutes: seconds / 60,
    need: drop > 5 ? m / drop : NO,
    have: m / Math.max(1, alt - end.z),
    push: m ? pushed / m : 0
  };
}
