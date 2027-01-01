/** Lines in a grid of values: ridges of high values. Positions are in grid steps. */
export interface Lattice {
  readonly cols: number;
  readonly rows: number;
  readonly v: ArrayLike<number>;
}
export type Dot = readonly [x: number, y: number];

/** A weighted mean of every value and its eight neighbours. NaN at the edge. */
function blurred({ cols, rows, v }: Lattice): Float64Array {
  const out = new Float64Array(cols * rows).fill(NaN);
  const row = (n: number) => v[n - 1]! + 2 * v[n]! + v[n + 1]!;
  for (let j = 1; j < rows - 1; j++)
    for (let i = 1; i < cols - 1; i++) {
      const n = j * cols + i;
      out[n] = (row(n - cols) + 2 * row(n) + row(n + cols)) / 16;
    }
  return out;
}
interface Crest {
  readonly at: Dot;
  /** Direction of the ridge, a unit vector. */
  readonly along: Dot;
  readonly height: number;
}
/** The direction in which the surface curves down the most. */
function acrossFold(xx: number, yy: number, xy: number, fold: number): Dot {
  const ways: readonly Dot[] = [[xy, fold - xx], [fold - yy, xy], xx < yy ? [1, 0] : [0, 1]];
  const [x, y] = ways.find(way => Math.hypot(...way) >= 1e-12)!;
  const size = Math.hypot(x, y);
  return [x / size, y / size];
}
/** Fits a parabola across the strongest fold of the surface. The ridge is where its top lies within the cell. */
function crestAt(z: Float64Array, cols: number, i: number, j: number): Crest | null {
  const n = j * cols + i;
  const height = z[n]!;
  const [west, east, south, north] = [z[n - 1]!, z[n + 1]!, z[n + cols]!, z[n - cols]!];
  const xx = east + west - 2 * height;
  const yy = south + north - 2 * height;
  const xy = (z[n + cols + 1]! + z[n - cols - 1]! - z[n + cols - 1]! - z[n - cols + 1]!) / 4;
  const fold = (xx + yy) / 2 - Math.hypot((xx - yy) / 2, xy);
  if (!(fold < 0)) return null;
  const [nx, ny] = acrossFold(xx, yy, xy, fold);
  const off = -((nx * (east - west)) / 2 + (ny * (south - north)) / 2) / fold;
  if (Math.abs(off * nx) > 0.6 || Math.abs(off * ny) > 0.6) return null;
  return { at: [i + off * nx, j + off * ny], along: [-ny, nx], height };
}
/** The next cell of a ridge, straight ahead or diagonal. `free` marks the cells without a line. */
function onwards(
  found: ReadonlyMap<number, Crest>,
  cols: number,
  from: number,
  [dx, dy]: Dot,
  free: (n: number) => boolean
): number | null {
  const [x, y] = found.get(from)!.at;
  let best: number | null = null;
  let max = 0.55;
  for (const n of cellsAround(from, cols)) {
    const next = found.get(n);
    if (n === from || !next || !free(n)) continue;
    const [ex, ey] = [next.at[0] - x, next.at[1] - y];
    const far = Math.hypot(ex, ey);
    const parallel = Math.abs(next.along[0] * dx + next.along[1] * dy);
    const score = far < 0.05 ? 0 : ((ex * dx + ey * dy) / far) * (0.5 + parallel / 2);
    if (score > max) {
      max = score;
      best = n;
    }
  }
  return best;
}
const cellsAround = (n: number, cols: number): number[] =>
  [-cols, 0, cols].flatMap(row => [n + row - 1, n + row, n + row + 1]);

/** Least number of cells of a line. */
const SHORTEST = 4;
/** Lines along the ridges of high values, highest first. */
export function crests(lattice: Lattice, min: number): Dot[][] {
  const { cols, rows, v } = lattice;
  const surface = blurred(lattice);
  const found = new Map<number, Crest>();
  for (let j = 2; j < rows - 2; j++)
    for (let i = 2; i < cols - 2; i++) {
      const n = j * cols + i;
      const crest = Math.max(surface[n]!, v[n]!) >= min ? crestAt(surface, cols, i, j) : null;
      if (crest) found.set(n, crest);
    }
  const taken = new Set<number>();
  const lineFrom = (start: number, { at: middle, along }: Crest): Dot[] => {
    const own = new Set([start]);
    const free = (n: number) => !taken.has(n) && !own.has(n);
    const walk = (first: Dot): Dot[] => {
      const dots: Dot[] = [];
      let way = first;
      let at = start;
      for (let n = onwards(found, cols, at, way, free); n !== null; n = onwards(found, cols, at, way, free)) {
        const [a, b] = [found.get(at)!.at, found.get(n)!.at];
        const far = Math.hypot(b[0] - a[0], b[1] - a[1]);
        way = [(b[0] - a[0]) / far, (b[1] - a[1]) / far];
        own.add(n);
        dots.push(b);
        at = n;
      }
      return dots;
    };
    const ahead = walk(along);
    const behind = walk([-along[0], -along[1]]);
    /* cells beside a line belong to the same ridge */
    for (const n of own) for (const beside of cellsAround(n, cols)) taken.add(beside);
    return [...behind.reverse(), middle, ...ahead];
  };
  /* by its extent, because the ends of a ring meet */
  const isLine = (line: readonly Dot[]): boolean => {
    if (line.length < SHORTEST) return false;
    const [x, y] = line[0]!;
    return line.some(([i, j]) => Math.hypot(i - x, j - y) >= SHORTEST - 1.5);
  };
  return [...found]
    .sort(([, a], [, b]) => b.height - a.height)
    .map(([start, crest]) => (taken.has(start) ? [] : lineFrom(start, crest)))
    .filter(isLine);
}
