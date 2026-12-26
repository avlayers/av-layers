/**
 * The glide range of a wing over terrain, with the wind at every height.
 *
 * `reach` searches outwards from the start and stores the greatest possible arrival height for every cell. Paths can have any angle and
 * bend around ridges. `fly` follows one of these paths in short steps and measures it.
 * The ground is a grid of heights and the wind is a function, so this module has no map and no forecast.
 */

import { minBy } from '@av/sky/math';
import { speedOver } from './drift.ts';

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
export interface GlideSetup {
  /** Height of the start, m above the sea. */
  readonly alt: number;
  readonly wing: Wing;
  readonly wind: WindAt;
  /** Least height over the goal, m. */
  readonly goalHeight: number;
  /** Additional height over the ground in the search, m. */
  readonly room?: number;
}

const NO_PROGRESS = Infinity;
/** Least height over ridges, m. While less height is lost, half of the loss is enough. */
export const CLEARANCE = 50;
const clearanceAfter = (lost: number, max = CLEARANCE): number => Math.min(max, 0.5 * lost);
/**
 * A launch can be a few metres beside its position, and the grid can be too high or too low there. This close to the start a path may run
 * below the ground by this much, m, but only over ground that is not higher than the launch.
 */
const LAUNCH_RADIUS = 420;
const LAUNCH_BELOW = 45;
const LAUNCH_ABOVE = 15;

/** Height loss per metre in the direction (dx, dy), a unit vector. Infinity without progress. */
export function loss(wing: Wing, u: number, v: number, dx: number, dy: number): number {
  const over = speedOver(wing.speed, u, v, dx, dy);
  return over ? (wing.speed / wing.ratio + wing.sink) / over : NO_PROGRESS;
}

/** Lower than any ground, also below the sea. */
const OUT_OF_RANGE = -Infinity;
export const isReached = (height: number): boolean => height > OUT_OF_RANGE;
export interface Reach {
  readonly ground: Ground;
  /** Greatest arrival height of every cell, m above the sea; `OUT_OF_RANGE` for the others. */
  readonly height: Float32Array;
  /** The previous cell of the path to every cell. */
  readonly from: Int32Array;
  /** km². */
  readonly area: number;
}

/** A heap of cells, highest first. */
class HighestFirst {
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

/** A lower arrival by less than this is the same, m. */
const SAME_M = 0.02;
const BETTER_M = 0.5;
/** A path continues straight from its last corner up to this many cells away, where the wind is similar. */
const STRAIGHT = 12;
/** Heights at which the wind of a cell is read: above its ground, or below the arrival, m. */
const OVER_GROUND = 80;
const BELOW_WING = 120;

/** Finds the highest arrival at every cell, from the highest cells to the lowest. A path has corners at some cells and is straight between them. */
class Search {
  private readonly ground: Ground;
  private readonly setup: GlideSetup;
  private readonly mid: number;
  private readonly start: number;
  private readonly height: Float32Array;
  private readonly from: Int32Array;
  private readonly winds: (readonly [number, number])[] = [];
  private readonly queue = new HighestFirst();

  constructor(ground: Ground, setup: GlideSetup) {
    const { n } = ground;
    this.ground = ground;
    this.setup = setup;
    this.mid = n >> 1;
    this.start = this.mid * n + this.mid;
    this.height = new Float32Array(n * n).fill(OUT_OF_RANGE);
    this.from = new Int32Array(n * n).fill(-1);
  }
  run(): Reach {
    const { ground, height, from, start, queue } = this;
    const { n, cell } = ground;
    const steps = [-1, 1, -n, n, -n - 1, -n + 1, n - 1, n + 1];
    this.settle(start, this.setup.alt, start);
    while (queue.size) {
      const [h, c] = queue.pop();
      if (h < height[c] - SAME_M || this.isAtEdge(c)) continue;
      const corner = this.distance(c, from[c]) > STRAIGHT ? c : from[c];
      for (const step of steps) this.visit(c + step, c, corner);
    }
    const cells = height.reduce((sum, one) => sum + Number(isReached(one)), 0);
    return { ground, height, from, area: (cells * cell * cell) / 1e6 };
  }
  private settle(k: number, h: number, from: number): void {
    this.height[k] = h;
    this.from[k] = from;
    this.queue.push(h, k);
  }
  /** Reaches `q` from its neighbour `c`: straight from the last corner if nothing is in the way, else with a corner at `c`. */
  private visit(q: number, c: number, corner: number): void {
    const straight = this.arrival(corner, q);
    const isDirect = this.clears(q, straight) && (corner === c || this.isFree(corner, q, straight));
    const h = isDirect ? straight : this.arrival(c, q);
    if (h <= this.height[q] + BETTER_M || (!isDirect && !this.clears(q, h))) return;
    this.settle(q, h, isDirect ? corner : c);
  }
  private column(k: number): number {
    return k % this.ground.n;
  }
  private row(k: number): number {
    return (k / this.ground.n) | 0;
  }
  private isAtEdge(k: number): boolean {
    const last = this.ground.n - 1;
    const [i, j] = [this.column(k), this.row(k)];
    return !i || !j || i === last || j === last;
  }
  /** Cells between two cells. */
  private distance(p: number, q: number): number {
    return Math.hypot(this.column(p) - this.column(q), this.row(p) - this.row(q));
  }
  private windOver(k: number): readonly [number, number] {
    const { cell, z } = this.ground;
    this.winds[k] ??= this.setup.wind(
      (this.column(k) - this.mid) * cell,
      (this.mid - this.row(k)) * cell,
      Math.max(z[k] + OVER_GROUND, this.height[k] - BELOW_WING)
    );
    return this.winds[k];
  }
  private clears(k: number, h: number): boolean {
    const { z, cell } = this.ground;
    const { alt, goalHeight, room = 0 } = this.setup;
    const isLeaving = this.distance(k, this.start) * cell < LAUNCH_RADIUS && z[k] <= z[this.start] + LAUNCH_ABOVE;
    return h >= z[k] + (isLeaving ? -LAUNCH_BELOW : clearanceAfter(alt - h, Math.max(CLEARANCE, goalHeight)) + room);
  }
  /** Height at `q` on the straight line from `p`. */
  private arrival(p: number, q: number): number {
    const dx = this.column(q) - this.column(p);
    const dy = this.row(p) - this.row(q);
    const d = Math.hypot(dx, dy);
    const [u, v] = this.windOver(p);
    return this.height[p] - d * this.ground.cell * loss(this.setup.wing, u, v, dx / d, dy / d);
  }
  /** Nothing is in the way on the straight line from `p` to `q`. */
  private isFree(p: number, q: number, h: number): boolean {
    const { n } = this.ground;
    const [i, j] = [this.column(p), this.row(p)];
    const [dx, dy] = [this.column(q) - i, this.row(q) - j];
    const steps = Math.max(Math.abs(dx), Math.abs(dy));
    for (let s = 1; s < steps; s++) {
      const k = Math.round(j + (dy * s) / steps) * n + Math.round(i + (dx * s) / steps);
      if (!this.clears(k, this.height[p] + ((h - this.height[p]) * s) / steps)) return false;
    }
    return true;
  }
}
export const reach = (ground: Ground, setup: GlideSetup): Reach => new Search(ground, setup).run();

/** The corners of the best path to a cell in metres east and north, start first. Null out of range. */
export function pathTo(r: Reach, k: number): [number, number][] | null {
  const { n, cell } = r.ground;
  const mid = n >> 1;
  if (!isReached(r.height[k] ?? OUT_OF_RANGE)) return null;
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
const MIN = 1;
function stridesOf(path: readonly Corner[]): readonly Stride[] {
  return path.slice(1).flatMap(([toEast, toNorth], i) => {
    const [east, north] = path[i];
    const [e, n] = [toEast - east, toNorth - north];
    const leg = Math.hypot(e, n);
    if (leg < MIN) return [];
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
type Lowest = Pick<Step, 'm' | 'east' | 'north'> & { readonly height: number };
interface Obstacles {
  /** The least height above the ground on the way, without the start and the goal. */
  readonly lowest: Lowest | null;
  /** Passes every ridge at the least height, or at half of it on a path of the search. */
  readonly clears: boolean;
  /** Passes a ridge below the least height. */
  readonly isLow: boolean;
  /** The first contact with the ground before the goal. */
  readonly contact: Pick<Step, 'm' | 'east' | 'north'> | null;
}
/** Precision of the ground, m. A path counts as blocked only below it. */
const GROUND_ERROR = 8;
/** Distance from the goal at which low heights are normal, and at which contact is a landing, m. */
const FINAL_GLIDE = 500;
const LANDING = 60;
/** Share of the least height with which a path of the search is not refused. The search has only the heights of the cells. */
const PATH_SHARE = 0.5;
/** Checks the steps of a path. */
function obstaclesOn(steps: readonly Step[], goal: Corner, isFound: boolean): Obstacles {
  const [start] = steps;
  const isLeaving = ({ m, ground }: Step): boolean => m < LAUNCH_RADIUS && ground <= start.ground + LAUNCH_ABOVE;
  const away = ({ east, north }: Step): number => Math.hypot(goal[0] - east, goal[1] - north);
  const over = ({ z, ground }: Step): number => z - ground;
  const between = steps.filter(step => !isLeaving(step) && away(step) > FINAL_GLIDE);
  const lowest = minBy(between, over);
  const hit = steps.find(
    step => away(step) > LANDING && over(step) < (isLeaving(step) ? -LAUNCH_BELOW : -GROUND_ERROR)
  );
  const keeps = (share: number): boolean =>
    between.every(step => over(step) >= clearanceAfter(start.z - step.z) * share);
  return {
    lowest: lowest && { height: over(lowest), m: lowest.m, east: lowest.east, north: lowest.north },
    clears: keeps(isFound ? PATH_SHARE : 1),
    isLow: !keeps(1),
    contact: hit ?? null
  };
}
interface Flown extends Obstacles {
  readonly steps: readonly Step[];
  /** Height above the ground on arrival, m; negative if the glide is too short. */
  readonly arrivalHeight: number;
  readonly metres: number;
  readonly minutes: number;
  /** The glide ratio that the straight line to the goal needs, and the one of this wing in this air. */
  readonly neededRatio: number;
  readonly wingRatio: number;
  /** Mean wind along the path, m/s, positive from behind. */
  readonly tailwind: number;
}
/** Height loss per metre against a headwind that is stronger than the airspeed. */
const MAX_LOSS = 2;
/** Flies along straight legs over ground with this `height`, and measures the path. `isFound`: the path is a result of the search. */
export function fly(
  path: readonly Corner[],
  { alt, wing, wind, goalHeight }: GlideSetup,
  height: (east: number, north: number) => number,
  isFound = true
): Flown {
  const [first] = path;
  const goal = path.at(-1)!;
  const steps: Step[] = [{ m: 0, z: alt, ground: height(...first), east: first[0], north: first[1] }];
  let z = alt;
  let m = 0;
  let seconds = 0;
  let tailwindSum = 0;
  for (const { east, north, dx, dy, length } of stridesOf(path)) {
    const ground = height(east, north);
    const [u, v] = wind(east, north, Math.max(ground + 60, z - 40));
    const lost = length * Math.min(loss(wing, u, v, dx, dy), MAX_LOSS);
    z -= lost;
    m += length;
    seconds += lost / (wing.speed / wing.ratio + wing.sink || 1);
    tailwindSum += length * (u * dx + v * dy);
    steps.push({ m, z, ground, east, north });
  }
  const end = steps.at(-1)!;
  const drop = alt - end.ground - goalHeight;
  return {
    ...obstaclesOn(steps, goal, isFound),
    steps,
    arrivalHeight: end.z - end.ground,
    metres: m,
    minutes: seconds / 60,
    neededRatio: drop > 5 ? m / drop : NO_PROGRESS,
    wingRatio: m / Math.max(1, alt - end.z),
    tailwind: m ? tailwindSum / m : 0
  };
}
