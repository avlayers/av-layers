/** Clouds, from one puff to a thunderstorm. */
import { INK } from '../ink.ts';
import { f, steady } from '../math.ts';
import { heightOn, LINE, type Pt } from './line.ts';

/** One lump in a unit box: middle x, middle y up from the base, half width, half height. */
type Lump = readonly [x: number, y: number, halfWidth: number, halfHeight: number];
const FLAT: readonly Lump[] = [
  [-0.3, 0.38, 0.19, 0.36],
  [-0.05, 0.56, 0.24, 0.44],
  [0.26, 0.42, 0.22, 0.4]
];
const HEAPED: readonly Lump[] = [
  [-0.31, 0.25, 0.2, 0.25],
  [0.02, 0.3, 0.26, 0.3],
  [0.32, 0.25, 0.19, 0.24],
  [-0.19, 0.56, 0.24, 0.26],
  [0.2, 0.54, 0.23, 0.25],
  [-0.02, 0.76, 0.23, 0.24]
];
const TALL: readonly Lump[] = [
  /* behind the others, where they leave a gap */
  [0, 0.5, 0.16, 0.24],
  [-0.3, 0.17, 0.21, 0.17],
  [0.03, 0.2, 0.26, 0.2],
  [0.31, 0.17, 0.2, 0.17],
  [-0.24, 0.41, 0.24, 0.17],
  [0.23, 0.4, 0.24, 0.17],
  [-0.2, 0.62, 0.24, 0.16],
  [0.19, 0.61, 0.24, 0.17],
  [-0.08, 0.82, 0.24, 0.17],
  [0.14, 0.8, 0.2, 0.15]
];
/** Deeper clouds grow more storeys. */
function lumpsFor(width: number, height: number): readonly Lump[] {
  if (height > width * 0.95) return TALL;
  return height > width * 0.58 ? HEAPED : FLAT;
}
const ring = (cx: number, cy: number, rx: number, ry: number): string =>
  `M${f(cx - rx)} ${f(cy)}a${f(rx)} ${f(ry)} 0 1 0 ${f(2 * rx)} 0a${f(rx)} ${f(ry)} 0 1 0 ${f(-2 * rx)} 0z`;
/** Many lumps as one body: the outline first, then the fill on top, so inner edges disappear. */
const body = (d: string, fill: string, edge: string): string =>
  `<path d="${d}" fill="${edge}" stroke="${edge}" stroke-width="2.2" stroke-linejoin="round"/><path d="${d}" fill="${fill}"/>`;

const FAIR = { fill: INK.cloud, edge: INK.cloudEdge, shade: INK.cloudShade };
const GREY = { fill: INK.greyTop, edge: INK.greyEdge, shade: INK.grey };

/** Fair-weather cloud with its flat base at `y`. The seed decides its shape, so it looks the same on every repaint. */
export function cloud(
  x: number,
  y: number,
  width: number,
  height: number,
  { grey = false, seed = Math.round(x) }: { readonly grey?: boolean; readonly seed?: number } = {}
): string {
  const w = Math.max(width, height / 1.1);
  const h = height;
  const chance = steady(seed);
  const flip = chance > 0.5 ? -1 : 1;
  const lean = (chance - 0.5) * 0.1;
  const foot = Math.min(h * 0.34, w * 0.2);
  const look = grey ? GREY : FAIR;
  const lumps = lumpsFor(w, h)
    .map(([a, b, c, e]) => ring(x + (a * flip + lean * b) * w, y - Math.max(b, e) * h, c * w, e * h))
    .join('');
  const base = `M${f(x - w * 0.42)} ${f(y)}h${f(w * 0.84)}a${f(foot / 2)} ${f(foot / 2)} 0 0 0 0 ${f(-foot)}h${f(-w * 0.84)}a${f(foot / 2)} ${f(foot / 2)} 0 0 0 0 ${f(foot)}z`;
  const shade = `M${f(x - w * 0.4)} ${f(y - 0.6)}q${f(w * 0.04)} ${f(-foot * 0.62)} ${f(w * 0.2)} ${f(-foot * 0.5)}q${f(w * 0.2)} ${f(-foot * 0.34)} ${f(w * 0.38)} 0q${f(w * 0.18)} ${f(-foot * 0.12)} ${f(w * 0.22)} ${f(foot * 0.5)}z`;
  return `${body(lumps + base, look.fill, look.edge)}<path d="${shade}" fill="${look.shade}"/>`;
}

/** A broken layer: flat banks in rows, more of them the more sky is covered. */
export function flock(
  x0: number,
  x1: number,
  top: (x: number) => number,
  base: (x: number) => number,
  cover: number,
  { size = 46, seed = 0 }: { readonly size?: number; readonly seed?: number } = {}
): string {
  const middle = (x0 + x1) / 2;
  const thick = Math.max(4, base(middle) - top(middle));
  const rows = Math.max(1, Math.min(6, Math.round(thick / (size * 0.42))));
  const gap = size * (cover >= 0.5 ? 0.12 + (0.85 - Math.min(cover, 0.85)) * 0.9 : 0.5 + (0.5 - cover) * 2.4);
  const height = Math.min(size * 0.42, Math.max(size * 0.2, thick / rows + 2));
  const bank = (x: number, row: number, i: number): string => {
    const at = Math.min(x, x1 - size * 0.3);
    const depth = base(at) - top(at);
    if (rows > 1 && depth < size * 0.3 && row) return '';
    return cloud(at, base(at) - (depth * row) / rows, size * (0.86 + 0.28 * steady(i * 5 + row + seed)), height, {
      grey: cover > 0.55,
      seed: i + row * 3 + seed
    });
  };
  let out = '';
  for (let row = 0; row < rows; row++) {
    const first = x0 + size * (row % 2 ? 0.95 : 0.45);
    for (let x = first, i = 0; x < x1 - size * 0.12 || (i === 0 && row === 0); x += size + gap, i++)
      out += bank(x, row, i);
  }
  return out;
}

/** An edge of bumps along a line, `up` times as high as usual. */
function bumps(line: readonly Pt[], up: number, size: number): string {
  const x0 = line[0][0];
  const x1 = line.at(-1)![0];
  const count = Math.max(1, Math.round(Math.abs(x1 - x0) / size));
  let d = '';
  for (let i = 0; i < count; i++) {
    const a = x0 + ((x1 - x0) * i) / count;
    const b = x0 + ((x1 - x0) * (i + 1)) / count;
    const height = up * size * 0.52 * (0.75 + 0.5 * steady(i + x0 * 0.13));
    const middle = (heightOn(line, a) + heightOn(line, b)) / 2;
    d += `Q${f((a + b) / 2)} ${f(middle - height)} ${f(b)} ${f(heightOn(line, b))}`;
  }
  return d;
}
/** A layer of cloud between two curves. Bumpy on top, softly bumpy below, darker towards its base. */
export function layer(
  top: readonly Pt[],
  base: readonly Pt[],
  { id, bump, dark }: { readonly id: string; readonly bump: number; readonly dark: number }
): string {
  const thick = Math.max(...base.map((point, i) => point[1] - (top[i] ?? top.at(-1)!)[1]));
  const size = Math.min(bump, Math.max(7, thick * 1.5));
  const back = [...base].reverse();
  const [a, b] = [top[0], top.at(-1)!];
  const [c, e] = [back[0], base[0]];
  const y0 = Math.min(...top.map(([, y]) => y));
  const y1 = Math.max(y0 + 8, ...base.map(([, y]) => y));
  const d =
    `M${f(a[0])} ${f(a[1])}${bumps(top, 1, size)}Q${f(b[0] + 4)} ${f((b[1] + c[1]) / 2)} ${f(c[0])} ${f(c[1])}` +
    `${bumps(back, -0.55, size)}Q${f(a[0] - 4)} ${f((a[1] + e[1]) / 2)} ${f(a[0])} ${f(a[1])}Z`;
  return `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${f(y0)}" y2="${f(y1)}"><stop offset="0" stop-color="${INK.greyTop}"/><stop offset="1" stop-color="${dark > 0.75 ? INK.greyEdge : INK.grey}"/></linearGradient></defs><path d="${d}" fill="url(#${id})" fill-opacity="${f(0.86 + 0.1 * dark)}" stroke="${INK.greyEdge}" stroke-width="1"/>`;
}

/** Thin high cloud: combed strokes with a hook. */
export function wisps(x0: number, x1: number, y: number, height: number, cover: number): string {
  let d = '';
  const count = Math.max(2, Math.round(((x1 - x0) / 44) * (0.6 + cover)));
  for (let i = 0; i < count; i++) {
    const x = x0 + ((i + 0.2 + 0.5 * steady(i + 3)) * (x1 - x0)) / count;
    const at = y + height * (0.15 + 0.7 * steady(i * 3 + 1));
    const long = 22 + 20 * steady(i + 9);
    d += `M${f(x)} ${f(at)}q${f(long * 0.5)} ${f(-3 - 3 * cover)} ${f(long)} ${f(-1)}q5 0 6 -4M${f(x + 6)} ${f(at + 4.5)}q${f(long * 0.4)} -2 ${f(long * 0.7)} -.5`;
  }
  return `<path d="${d}" ${LINE} stroke="${INK.cloud}" stroke-width="${f(2.2 + 2 * cover)}" stroke-opacity="${f(0.6 + 0.35 * cover)}"/><path d="${d}" ${LINE} stroke="${INK.cloudEdge}" stroke-width="1" stroke-opacity="${f(0.35 + 0.4 * cover)}"/>`;
}

/** Lens cloud on a wave: smooth, stacked, sharp ends. */
export function lens(x: number, y: number, width: number): string {
  const one = (cx: number, cy: number, w: number, opacity: number) =>
    `<path d="M${f(cx - w / 2)} ${f(cy)}Q${f(cx)} ${f(cy - w * 0.3)} ${f(cx + w / 2)} ${f(cy)}Q${f(cx)} ${f(cy + w * 0.09)} ${f(cx - w / 2)} ${f(cy)}Z" fill="${INK.cloud}" fill-opacity="${opacity}" stroke="${INK.cloudEdge}" stroke-width="1.1" stroke-linejoin="round"/>`;
  return one(x + width * 0.06, y - width * 0.13, width * 0.62, 0.92) + one(x, y, width, 1);
}
