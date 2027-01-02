/**
 * The range of a wing over terrain, with the wind at every place and height.
 *
 * `reach` searches outwards from the start and stores the greatest possible arrival height for every cell. Paths can have any angle and
 * bend around ridges. The ground is a grid of heights and the wind is a function, so this module has no map and no forecast.
 */
import { GLIDE_CLEARANCE_M, GLIDE_CLEARANCE_RAMP } from '@av/soaring/glide';
import { speedOver } from '../drift.ts';

/** A wing in still air: glide ratio, airspeed, m/s, and additional sink, m/s. */
export interface Wing {
  readonly ratio: number;
  readonly speed: number;
  readonly sink: number;
}
/** Sink of a wing in still air, m/s. */
export const sinkOf = ({ speed, ratio, sink }: Wing): number => speed / ratio + sink;
/** A square grid of heights, `n` cells wide (odd) with `cell` metres each, first row in the north. The start is the middle cell. */
export interface Ground {
  readonly n: number;
  readonly cell: number;
  readonly z: Float32Array;
}
/** Wind to the east and to the north, m/s, at a position east and north of the start, m, and a height above the sea, m. Null if it is not known. */
export type WindAt = (east: number, north: number, height: number) => readonly [number, number] | null;
export const STILL_AIR = [0, 0] as const;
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
/** Least height over ridges, m. Shortly after the start half of the height lost since then is enough. */
export const CLEARANCE = GLIDE_CLEARANCE_M;
export const clearanceAfter = (lost: number, max = CLEARANCE): number => Math.min(max, GLIDE_CLEARANCE_RAMP * lost);
/**
 * V2 launch tolerance (#1542). A launch can be a few metres beside its position, and the grid can be too high or too low there. This close to the start a path may run
 * below the ground by this much, m, but only over ground that is not higher than the launch by more than `LAUNCH_ABOVE`.
 */
const LAUNCH_RADIUS = 420;
const LAUNCH_ABOVE = 15;
export const LAUNCH_BELOW = 45;
/** Whether a place at this distance from the start, over ground of this height, is a part of the launch. */
export const isLeaving = (metres: number, ground: number, start: number): boolean =>
  metres < LAUNCH_RADIUS && ground <= start + LAUNCH_ABOVE;

/** Height loss per metre in the direction (dx, dy), a unit vector. Infinity without progress. */
export function loss(wing: Wing, u: number, v: number, dx: number, dy: number): number {
  const over = speedOver(wing.speed, u, v, dx, dy);
  return over ? sinkOf(wing) / over : NO_PROGRESS;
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
}

/** A heap of cells, highest first. */
class HighestFirst {
  readonly #h: number[] = [];
  readonly #k: number[] = [];
  get size(): number {
    return this.#h.length;
  }
  push(v: number, cell: number): void {
    const h = this.#h;
    const k = this.#k;
    let i = h.length;
    h.push(v);
    k.push(cell);
    while (i) {
      const p = (i - 1) >> 1;
      if (h[p]! >= v) break;
      h[i] = h[p]!;
      k[i] = k[p]!;
      i = p;
    }
    h[i] = v;
    k[i] = cell;
  }
  pop(): [number, number] {
    const h = this.#h;
    const k = this.#k;
    const top: [number, number] = [h[0]!, k[0]!];
    const v = h.pop()!;
    const cell = k.pop()!;
    const n = h.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && h[c + 1]! > h[c]!) c++;
        if (h[c]! <= v) break;
        h[i] = h[c]!;
        k[i] = k[c]!;
        i = c;
      }
      h[i] = v;
      k[i] = cell;
    }
    return top;
  }
}

/** `Math.hypot` takes most of the time of a search. */
const lengthOf = (dx: number, dy: number): number => Math.sqrt(dx * dx + dy * dy);

/** A lower arrival by less than this is the same, m. */
const SAME_M = 0.02;
const BETTER_M = 0.5;
/** A path continues straight from its last corner up to this many cells away, where the wind is similar. */
const STRAIGHT = 12;
/**
 * Where the wind of a cell is read: at least this far above its ground, and this far below the arrival, m. It counts for a leg of up to
 * `STRAIGHT` cells, on which the wing loses about twice as much.
 */
const OVER_GROUND = 80;
const BELOW_WING = 120;

/**
 * Finds the highest arrival at every cell, from the highest cells to the lowest. A path has corners at some cells and is straight between
 * them. Unknown wind counts as still air here; the flight along a path tells that it is not known.
 */
class Search {
  readonly #ground: Ground;
  readonly #setup: GlideSetup;
  readonly #mid: number;
  readonly #start: number;
  /** The least height far from the start, m. */
  readonly #enough: number;
  readonly #height: Float32Array;
  readonly #from: Int32Array;
  readonly #winds: (readonly [number, number])[] = [];
  readonly #queue = new HighestFirst();

  constructor(ground: Ground, setup: GlideSetup) {
    const { n } = ground;
    this.#ground = ground;
    this.#setup = setup;
    this.#mid = n >> 1;
    this.#start = this.#mid * n + this.#mid;
    this.#enough = Math.max(CLEARANCE, setup.goalHeight) + (setup.room ?? 0);
    this.#height = new Float32Array(n * n).fill(OUT_OF_RANGE);
    this.#from = new Int32Array(n * n).fill(-1);
  }
  run(): Reach {
    const ground = this.#ground;
    const height = this.#height;
    const from = this.#from;
    const start = this.#start;
    const queue = this.#queue;
    const { n } = ground;
    const steps = [-1, 1, -n, n, -n - 1, -n + 1, n - 1, n + 1];
    this.#settle(start, this.#setup.alt, start);
    while (queue.size) {
      const [h, c] = queue.pop();
      if (h < height[c]! - SAME_M || this.#isAtEdge(c)) continue;
      const corner = this.#distance(c, from[c]!) > STRAIGHT ? c : from[c]!;
      for (const step of steps) this.#visit(c + step, c, corner);
    }
    return { ground, height, from };
  }
  #settle(k: number, h: number, from: number): void {
    this.#height[k] = h;
    this.#from[k] = from;
    this.#queue.push(h, k);
  }
  /** Reaches `q` from its neighbour `c`: straight from the last corner if nothing is in the way, else with a corner at `c`. */
  #visit(q: number, c: number, corner: number): void {
    const least = this.#height[q]! + BETTER_M;
    const straight = this.#arrival(corner, q);
    if (straight > least && this.#clears(q, straight) && this.#isFree(corner, q, straight)) {
      this.#settle(q, straight, corner);
      return;
    }
    if (corner === c) return;
    const h = this.#arrival(c, q);
    if (h > least && this.#clears(q, h)) this.#settle(q, h, c);
  }
  #column(k: number): number {
    return k % this.#ground.n;
  }
  #row(k: number): number {
    return (k / this.#ground.n) | 0;
  }
  #isAtEdge(k: number): boolean {
    const last = this.#ground.n - 1;
    const [i, j] = [this.#column(k), this.#row(k)];
    return !i || !j || i === last || j === last;
  }
  /** Cells between two cells. */
  #distance(p: number, q: number): number {
    return lengthOf(this.#column(p) - this.#column(q), this.#row(p) - this.#row(q));
  }
  #windOver(k: number): readonly [number, number] {
    const { cell, z } = this.#ground;
    this.#winds[k] ??=
      this.#setup.wind(
        (this.#column(k) - this.#mid) * cell,
        (this.#mid - this.#row(k)) * cell,
        Math.max(z[k]! + OVER_GROUND, this.#height[k]! - BELOW_WING)
      ) ?? STILL_AIR;
    return this.#winds[k];
  }
  #clears(k: number, h: number): boolean {
    const over = h - this.#ground.z[k]!;
    return over >= this.#enough || over >= this.#least(k, h);
  }
  /** The least height over a cell, m. */
  #least(k: number, h: number): number {
    const { z, cell } = this.#ground;
    const { alt, room = 0 } = this.#setup;
    if (isLeaving(this.#distance(k, this.#start) * cell, z[k]!, z[this.#start]!)) return -LAUNCH_BELOW;
    return clearanceAfter(alt - h, this.#enough - room) + room;
  }
  /** Height at `q` on the straight line from `p`. */
  #arrival(p: number, q: number): number {
    const dx = this.#column(q) - this.#column(p);
    const dy = this.#row(p) - this.#row(q);
    const d = lengthOf(dx, dy);
    const [u, v] = this.#windOver(p);
    return this.#height[p]! - d * this.#ground.cell * loss(this.#setup.wing, u, v, dx / d, dy / d);
  }
  /** Nothing is in the way on the straight line from `p` to `q`. */
  #isFree(p: number, q: number, h: number): boolean {
    const { n } = this.#ground;
    const [i, j] = [this.#column(p), this.#row(p)];
    const [dx, dy] = [this.#column(q) - i, this.#row(q) - j];
    const steps = Math.max(Math.abs(dx), Math.abs(dy));
    for (let s = 1; s < steps; s++) {
      const k = Math.round(j + (dy * s) / steps) * n + Math.round(i + (dx * s) / steps);
      if (!this.#clears(k, this.#height[p]! + ((h - this.#height[p]!) * s) / steps)) return false;
    }
    return true;
  }
}
export const reach = (ground: Ground, setup: GlideSetup): Reach => new Search(ground, setup).run();

/** The corners of the best path to a cell in metres east and north, start first. Null out of range. */
export function pathTo(r: Reach, k: number): [number, number][] | null {
  const { n, cell } = r.ground;
  const max = n * n;
  const mid = n >> 1;
  if (!isReached(r.height[k] ?? OUT_OF_RANGE)) return null;
  const out: [number, number][] = [];
  const at = (q: number): [number, number] => [((q % n) - mid) * cell, (mid - ((q / n) | 0)) * cell];
  for (let q = k, i = 0; i < max; i++) {
    if (q < 0 || q >= max) return null;
    out.push(at(q));
    if (r.from[q] === q) return out.reverse();
    q = r.from[q]!;
  }
  return null;
}
