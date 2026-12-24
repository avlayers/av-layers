/** Lines out of a grid of numbers: along equal values, and along the crest of a ridge of high ones. Positions are grid steps. */
export interface Lattice {
  readonly cols: number;
  readonly rows: number;
  readonly v: ArrayLike<number>;
}
type Dot = readonly [x: number, y: number];

/** Joins pieces that share an end into long lines. */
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

/** Where the values cross `level`: marching squares. A cell with an unknown corner stays empty. */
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
      /* a saddle: the middle says which corners belong together */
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

/** Fits a parabola across the steepest fold of the surface; the crest runs where its top lies inside the cell. Lines of fewer than `shortest` cells are specks. */
export function crests({ cols, rows, v }: Lattice, least: number, shortest = 4): Dot[][] {
  const smooth = new Float64Array(cols * rows).fill(NaN);
  for (let j = 1; j < rows - 1; j++)
    for (let i = 1; i < cols - 1; i++) {
      let sum = 0;
      for (let b = -1; b <= 1; b++)
        for (let a = -1; a <= 1; a++) sum += v[(j + b) * cols + i + a]! * (2 - Math.abs(a)) * (2 - Math.abs(b));
      smooth[j * cols + i] = sum / 16;
    }
  interface Crest {
    readonly at: Dot;
    readonly along: Dot;
    readonly v: number;
  }
  const found = new Map<number, Crest>();
  for (let j = 2; j < rows - 2; j++)
    for (let i = 2; i < cols - 2; i++) {
      const n = j * cols + i;
      const z = smooth[n]!;
      const [w, e, s, t] = [smooth[n - 1]!, smooth[n + 1]!, smooth[n + cols]!, smooth[n - cols]!];
      if (!(Math.max(z, v[n]!) >= least)) continue;
      const xx = e + w - 2 * z;
      const yy = s + t - 2 * z;
      const xy = (smooth[n + cols + 1]! + smooth[n - cols - 1]! - smooth[n + cols - 1]! - smooth[n - cols + 1]!) / 4;
      const fold = (xx + yy) / 2 - Math.hypot((xx - yy) / 2, xy);
      if (!(fold < 0)) continue;
      /* the direction across the crest is the one with the strongest downward bend */
      let nx = xy;
      let ny = fold - xx;
      if (Math.hypot(nx, ny) < 1e-12) {
        nx = fold - yy;
        ny = xy;
      }
      if (Math.hypot(nx, ny) < 1e-12) [nx, ny] = xx < yy ? [1, 0] : [0, 1];
      const size = Math.hypot(nx, ny);
      nx /= size;
      ny /= size;
      const off = -((nx * (e - w)) / 2 + (ny * (s - t)) / 2) / fold;
      if (Math.abs(off * nx) <= 0.6 && Math.abs(off * ny) <= 0.6)
        found.set(n, { at: [i + off * nx, j + off * ny], along: [-ny, nx], v: z });
    }
  const out: Dot[][] = [];
  const taken = new Set<number>();
  /** The next cell along the crest, straight on or half to the side. */
  const follow = (from: number, dx: number, dy: number, own: ReadonlySet<number>): number | null => {
    let best: number | null = null;
    let most = 0.55;
    for (let b = -1; b <= 1; b++)
      for (let a = -1; a <= 1; a++) {
        const n = from + b * cols + a;
        const one = found.get(n);
        if (n === from || !one || taken.has(n) || own.has(n)) continue;
        const [x, y] = found.get(from)!.at;
        const ex = one.at[0] - x;
        const ey = one.at[1] - y;
        const far = Math.hypot(ex, ey);
        const turn = Math.abs(one.along[0] * dx + one.along[1] * dy);
        const score = far < 0.05 ? 0 : ((ex * dx + ey * dy) / far) * (0.5 + turn / 2);
        if (score > most) {
          most = score;
          best = n;
        }
      }
    return best;
  };
  for (const [start, { along }] of [...found].sort((a, b) => b[1].v - a[1].v)) {
    if (taken.has(start)) continue;
    const line: Dot[] = [found.get(start)!.at];
    const own = new Set([start]);
    for (const way of [1, -1]) {
      let at = start;
      let dx = along[0] * way;
      let dy = along[1] * way;
      for (let n = follow(at, dx, dy, own); n !== null; n = follow(at, dx, dy, own)) {
        const a = found.get(at)!.at;
        const b = found.get(n)!.at;
        const far = Math.hypot(b[0] - a[0], b[1] - a[1]);
        dx = (b[0] - a[0]) / far;
        dy = (b[1] - a[1]) / far;
        own.add(n);
        if (way > 0) line.push(b);
        else line.unshift(b);
        at = n;
      }
    }
    /* what runs beside a line is the same line */
    for (const n of own) for (let d = -1; d <= 1; d++) for (let c = -1; c <= 1; c++) taken.add(n + d * cols + c);
    const [first, last] = [line[0]!, line.at(-1)!];
    if (line.length >= shortest && Math.hypot(last[0] - first[0], last[1] - first[1]) >= shortest - 1.5) out.push(line);
  }
  return out;
}
