/**
 * How far a wing gets from a point: over real ground, with the wind at every height on the way.
 *
 * `reach` floods outwards from the start and keeps, for every cell, the greatest height you can arrive with.
 * Paths may run at any angle and bend round ridges. `fly` then flies one of those paths metre by metre and measures it.
 * No map, no weather model and no screen in here: ground is a grid of heights, wind is a function.
 */

/** A wing in still air, at the speed it is flown: ratio 8.5 to 1, airspeed and extra sink in m/s. */
export interface Wing {
  readonly ratio: number;
  readonly speed: number;
  readonly sink: number;
}
/** A square of ground, `n` cells wide (odd), `cell` metres each, first row in the north. The start is the middle cell. */
export interface Ground {
  readonly n: number;
  readonly cell: number;
  readonly z: Float32Array;
}
/** Wind in m/s towards the east and towards the north, at metres east and north of the start and a height above the sea. */
export type WindAt = (east: number, north: number, height: number) => readonly [number, number];

const CLEAR = 50; /* m to keep over ridges, less while still low */
const NO = Infinity;

/** Metres lost for each metre flown over the ground towards (dx, dy), a unit vector. Infinity when the wind wins. */
export function loss(wing: Wing, u: number, v: number, dx: number, dy: number): number {
  const cross = u * dy - v * dx;
  const left = wing.speed * wing.speed - cross * cross;
  if (left <= 0) return NO;
  const over = Math.sqrt(left) + u * dx + v * dy;
  return over < 1.4 ? NO : (wing.speed / wing.ratio + wing.sink) / over;
}

export interface Reach {
  readonly ground: Ground;
  readonly start: number;
  /** Best arrival height above the sea for each cell, −1 where you do not get. */
  readonly height: Float32Array;
  /** The cell each path comes from. */
  readonly from: Int32Array;
  /** km² */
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

/** `alt` is the start height above the sea, `clear` the height to keep over anything you cross, m. */
export function reach(ground: Ground, alt: number, wing: Wing, wind: WindAt, clear = 0): Reach {
  const { n, cell, z } = ground;
  const mid = n >> 1;
  const start = mid * n + mid;
  const all = n * n;
  const height = new Float32Array(all).fill(-1);
  const from = new Int32Array(all).fill(-1);
  const queue = new Highest();
  const winds: (readonly [number, number])[] = [];
  const east = (k: number) => ((k % n) - mid) * cell;
  const north = (k: number) => (mid - ((k / n) | 0)) * cell;
  const windOf = (k: number) => {
    winds[k] ??= wind(east(k), north(k), Math.max(z[k] + 80, height[k] - 120));
    return winds[k];
  };
  /* leaving a slope you are close to it; later you keep your distance */
  const keep = (k: number, h: number) =>
    Math.hypot((k % n) - mid, ((k / n) | 0) - mid) < 4 ? -45 : Math.min(Math.max(CLEAR, clear), 0.5 * (alt - h));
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
    /* a cell is best reached straight from where its neighbour came from, as long as the wind there still counts and nothing is in the way */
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
  let cells = 0;
  for (let k = 0; k < all; k++) if (height[k] > 0) cells++;
  return { ground, start, height, from, area: (cells * cell * cell) / 1e6 };
}

/** The bends of the best path to a cell, start first, as metres east and north. Null when it is out of reach. */
export function pathTo(r: Reach, k: number): [number, number][] | null {
  const { n, cell } = r.ground;
  const mid = n >> 1;
  if (k < 0 || !(r.height[k] > 0)) return null;
  const out: [number, number][] = [];
  const at = (q: number): [number, number] => [((q % n) - mid) * cell, (mid - ((q / n) | 0)) * cell];
  for (let q = k, i = 0; i < 80; i++) {
    out.push(at(q));
    if (r.from[q] === q) break;
    q = r.from[q];
  }
  return out.reverse();
}

interface Flown {
  /** Metres flown, height of the wing, height of the ground, and where. */
  readonly steps: readonly {
    readonly m: number;
    readonly z: number;
    readonly ground: number;
    readonly east: number;
    readonly north: number;
  }[];
  /** Height above the ground on arrival, m. Negative: this much too low. */
  readonly arrive: number;
  readonly metres: number;
  readonly minutes: number;
  /** Metres forward for each metre down: what the straight line to the goal asks for, and what this wing makes of this air. */
  readonly need: number;
  readonly have: number;
  /** Closest you get to the ground on the way (not at the ends), and where. */
  readonly low: { readonly height: number; readonly m: number; readonly east: number; readonly north: number } | null;
  /** Where you touch the ground too early. */
  readonly hit: { readonly m: number; readonly east: number; readonly north: number } | null;
  /** Average wind along the way, m/s: positive from behind. */
  readonly push: number;
}
/** Fly a path of straight legs and measure it. `spare` is the height you want to have left at the goal. */
export function fly(
  path: readonly (readonly [number, number])[],
  alt: number,
  wing: Wing,
  height: (east: number, north: number) => number,
  wind: WindAt,
  spare = 0
): Flown {
  const steps: Flown['steps'][number][] = [
    { m: 0, z: alt, ground: height(...path[0]), east: path[0][0], north: path[0][1] }
  ];
  const goal = path.at(-1)!;
  let z = alt;
  let m = 0;
  let seconds = 0;
  let pushed = 0;
  let low: Flown['low'] = null;
  let hit: Flown['hit'] = null;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1];
    const [bx, by] = path[i];
    const leg = Math.hypot(bx - ax, by - ay);
    if (leg < 1) continue;
    const n = Math.max(1, Math.ceil(leg / 80));
    const d = leg / n;
    const dx = (bx - ax) / leg;
    const dy = (by - ay) / leg;
    for (let j = 1; j <= n; j++) {
      const east = ax + ((bx - ax) * j) / n;
      const north = ay + ((by - ay) * j) / n;
      const ground = height(east, north);
      const [u, v] = wind(east, north, Math.max(ground + 60, z - 40));
      const cost = Math.min(loss(wing, u, v, dx, dy), 2);
      z -= d * cost;
      m += d;
      seconds += (d * cost) / (wing.speed / wing.ratio + wing.sink || 1);
      pushed += d * (u * dx + v * dy);
      const over = z - ground;
      const togo = Math.hypot(goal[0] - east, goal[1] - north);
      if (m > 350 && togo > 500 && (!low || over < low.height)) low = { height: over, m, east, north };
      if (!hit && over < (m < 420 ? -60 : -8) && togo > 60) hit = { m, east, north };
      steps.push({ m, z, ground, east, north });
    }
  }
  const end = steps.at(-1)!;
  const drop = alt - end.ground - spare;
  return {
    steps,
    arrive: end.z - end.ground,
    metres: m,
    minutes: seconds / 60,
    need: drop > 5 ? m / drop : NO,
    have: m / Math.max(1, alt - end.z),
    low,
    hit,
    push: m ? pushed / m : 0
  };
}
