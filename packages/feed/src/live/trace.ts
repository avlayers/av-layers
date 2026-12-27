/** Lines in a grid of values: contours, and ridges of high values. Positions are in grid steps. */
import { clamp } from '@av/sky/math';

export interface Lattice {
  readonly cols: number;
  readonly rows: number;
  readonly v: ArrayLike<number>;
}
export type Dot = readonly [x: number, y: number];

/** Joins segments with a common end to long lines. */
function join(pieces: readonly (readonly [Dot, Dot])[]): Dot[][] {
  const name = ([x, y]: Dot) => `${x.toFixed(5)},${y.toFixed(5)}`;
  const at = new Map<string, number[]>();
  const used = new Set<number>();
  const out: Dot[][] = [];
  pieces.forEach((piece, i) =>
    piece.forEach(end => {
      const key = name(end);
      at.set(key, [...(at.get(key) ?? []), i]);
    })
  );
  const next = (end: Dot): Dot | null => {
    const i = at.get(name(end))?.find(one => !used.has(one));
    if (i === undefined) return null;
    used.add(i);
    return name(pieces[i]![0]) === name(end) ? pieces[i]![1] : pieces[i]![0];
  };
  pieces.forEach(([a, b], i) => {
    if (used.has(i)) return;
    used.add(i);
    const line = [a, b];
    for (let end = next(b); end; end = next(end)) line.push(end);
    for (let end = next(a); end; end = next(end)) line.unshift(end);
    out.push(line);
  });
  return out;
}

/** Marching squares. Cells with an unknown corner have no segments. */
export function isolines({ cols, rows, v }: Lattice, level: number): Dot[][] {
  const pieces: [Dot, Dot][] = [];
  const above = (n: number) => v[n]! >= level;
  const cross = (a: number, b: number): Dot => {
    const k = Math.min(0.9999, Math.max(0.0001, (level - v[a]!) / (v[b]! - v[a]!)));
    const ax = a % cols;
    const ay = Math.floor(a / cols);
    return [ax + ((b % cols) - ax) * k, ay + (Math.floor(b / cols) - ay) * k];
  };
  for (let j = 0; j < rows - 1; j++)
    for (let i = 0; i < cols - 1; i++) {
      const a = j * cols + i;
      const ring = [a, a + 1, a + cols + 1, a + cols] as const;
      if (ring.some(n => !Number.isFinite(v[n]!))) continue;
      const cuts = ring.flatMap((n, k) => {
        const m = ring[(k + 1) % 4]!;
        return above(n) === above(m) ? [] : [n < m ? cross(n, m) : cross(m, n)];
      });
      if (cuts.length === 2) pieces.push([cuts[0]!, cuts[1]!]);
      /* at a saddle the mean value decides which corners are connected */
      else if (cuts.length === 4) {
        const same = above(a) === ring.reduce((sum, n) => sum + v[n]!, 0) / 4 >= level;
        pieces.push(
          same ? [cuts[0]!, cuts[1]!] : [cuts[3]!, cuts[0]!],
          same ? [cuts[2]!, cuts[3]!] : [cuts[1]!, cuts[2]!]
        );
      }
    }
  return join(pieces);
}

/** A curve from `b` to `c` with the slopes of its neighbours, limited to the range between the two. At the edge of the values it ends level. */
function rounded(before: number, b: number, c: number, after: number, share: number): number {
  if (!share) return b;
  const a = Number.isNaN(before) ? b : before;
  const d = Number.isNaN(after) ? c : after;
  const curve =
    0.5 *
    (2 * b + (c - a) * share + (2 * a - 5 * b + 4 * c - d) * share * share + (3 * b - a - 3 * c + d) * share ** 3);
  return Math.min(Math.max(b, c), Math.max(Math.min(b, c), curve));
}
/** The surface with a resolution `finer` times higher. All original values are kept. */
export function smoothed({ cols, rows, v }: Lattice, finer: number): Lattice {
  const wide = (cols - 1) * finer + 1;
  const high = (rows - 1) * finer + 1;
  const read = (i: number, j: number) => v[clamp(j, 0, rows - 1) * cols + clamp(i, 0, cols - 1)]!;
  const out = new Float64Array(wide * high);
  for (let y = 0; y < high; y++)
    for (let x = 0; x < wide; x++) {
      const i = Math.min(cols - 2, Math.floor(x / finer));
      const j = Math.min(rows - 2, Math.floor(y / finer));
      const across = (row: number) =>
        rounded(read(i - 1, row), read(i, row), read(i + 1, row), read(i + 2, row), x / finer - i);
      out[y * wide + x] = rounded(across(j - 1), across(j), across(j + 1), across(j + 2), y / finer - j);
    }
  return { cols: wide, rows: high, v: out };
}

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
