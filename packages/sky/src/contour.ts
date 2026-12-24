/** The area where a gridded value reaches a level, as one smooth SVG path. Marching squares, joined into loops. */
import { smooth, type Pt } from './shapes.ts';
import { f } from './math.ts';

export function area(
  value: (i: number, j: number) => number,
  nx: number,
  ny: number,
  x: (i: number) => number,
  y: (j: number) => number,
  level: number
): string {
  const w = nx + 2,
    g = new Float64Array(w * (ny + 2)).fill(-1e6);
  let any = false;
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const v = value(i, j);
      g[(j + 1) * w + i + 1] = Number.isFinite(v) ? v : -1e6;
      any ||= v >= level;
    }
  if (!any) return '';
  const X = (i: number) => (i < 1 ? x(0) - 1 : i > nx ? x(nx - 1) + 1 : x(i - 1)),
    Y = (j: number) => (j < 1 ? y(0) + 1 : j > ny ? y(ny - 1) - 1 : y(j - 1)),
    pts = new Map<number, Pt>(),
    next = new Map<number, number>();
  const on = (a: number, b: number): Pt => {
    const [ia, ja, ib, jb] = [a % w, (a / w) | 0, b % w, (b / w) | 0],
      k = Math.min(1, Math.max(0, (level - g[a]) / (g[b] - g[a] || 1)));
    return [X(ia) + (X(ib) - X(ia)) * k, Y(ja) + (Y(jb) - Y(ja)) * k];
  };
  /* an edge is named by its lower cell and direction: 2k right, 2k+1 up */
  const cross = (k: number, up: boolean) => {
    const id = 2 * k + (up ? 1 : 0);
    if (!pts.has(id)) pts.set(id, on(k, up ? k + w : k + 1));
    return id;
  };
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) {
      const k = j * w + i,
        a = g[k] >= level,
        b = g[k + 1] >= level,
        c = g[k + w + 1] >= level,
        d = g[k + w] >= level,
        n = +a | (+b << 1) | (+c << 2) | (+d << 3);
      if (n === 0 || n === 15) continue;
      const S = () => cross(k, false),
        E = () => cross(k + 1, true),
        N = () => cross(k + w, false),
        W = () => cross(k, true),
        go = (p: number, q: number) => next.set(p, q);
      /* keep the filled side on the left */
      switch (n) {
        case 1:
          go(S(), W());
          break;
        case 2:
          go(E(), S());
          break;
        case 3:
          go(E(), W());
          break;
        case 4:
          go(N(), E());
          break;
        case 6:
          go(N(), S());
          break;
        case 7:
          go(N(), W());
          break;
        case 8:
          go(W(), N());
          break;
        case 9:
          go(S(), N());
          break;
        case 11:
          go(E(), N());
          break;
        case 12:
          go(W(), E());
          break;
        case 13:
          go(S(), E());
          break;
        case 14:
          go(W(), S());
          break;
        case 5:
          go(S(), W());
          go(N(), E());
          break;
        case 10:
          go(E(), S());
          go(W(), N());
          break;
      }
    }
  let out = '';
  while (next.size) {
    const start = next.keys().next().value as number,
      loop: Pt[] = [];
    let at = start;
    do {
      loop.push(pts.get(at)!);
      const to = next.get(at);
      next.delete(at);
      if (to === undefined) break;
      at = to;
    } while (at !== start);
    if (loop.length < 3) continue;
    out += `M${f(loop[0][0])} ${f(loop[0][1])}${smooth([...loop, loop[0]])}Z`;
  }
  return out;
}
