/**
 * The drawn signs. Every sky in the app is made of these, so a cloud on the map, in the guide and in the week is the same cloud.
 * Each function returns SVG. Colours are custom properties with a default, so a host can restyle them without touching this file.
 */
import type { Zone } from './hour.ts';
import { INK } from './ink.ts';
import { clamp, f, steady } from './math.ts';

const line = 'fill="none" stroke-linecap="round" stroke-linejoin="round"';

export type Pt = readonly [number, number];
/** A soft curve through points, to be appended after a move or line to the first one. */
export function smooth(p: readonly Pt[]): string {
  let d = '';
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i - 1] ?? p[i];
    const b = p[i];
    const c = p[i + 1];
    const e = p[i + 2] ?? c;
    d += `C${f(b[0] + (c[0] - a[0]) / 6)} ${f(b[1] + (c[1] - a[1]) / 6)} ${f(c[0] - (e[0] - b[0]) / 6)} ${f(c[1] - (e[1] - b[1]) / 6)} ${f(c[0])} ${f(c[1])}`;
  }
  return d;
}

/** Lumps in a unit box: middle x, middle y up from the base, half width, half height. Three storeys: flat, heaped, towering. */
type Lump = readonly [number, number, number, number];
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
const ring = (cx: number, cy: number, rx: number, ry: number): string =>
  `M${f(cx - rx)} ${f(cy)}a${f(rx)} ${f(ry)} 0 1 0 ${f(2 * rx)} 0a${f(rx)} ${f(ry)} 0 1 0 ${f(-2 * rx)} 0z`;
/** Many lumps as one body: the outline first, then the fill on top, so inner edges disappear. */
const body = (d: string, fill: string, edge: string, w = 2.2): string =>
  `<path d="${d}" fill="${edge}" stroke="${edge}" stroke-width="${w}" stroke-linejoin="round"/><path d="${d}" fill="${fill}"/>`;

/** Fair-weather cloud: flat base at y, `w` wide, `h` tall. Deeper clouds grow more storeys. */
export function cloud(x: number, y: number, w: number, h: number, o: { grey?: boolean; seed?: number } = {}): string {
  if (h > w * 1.1) w = h / 1.1;
  const lumps = h > w * 0.95 ? TALL : h > w * 0.58 ? HEAPED : FLAT;
  const s = steady(o.seed ?? Math.round(x));
  const flip = s > 0.5 ? -1 : 1;
  const foot = Math.min(h * 0.34, w * 0.2);
  const lean = (s - 0.5) * 0.1;
  const d =
    lumps.map(([a, b, c, e]) => ring(x + (a * flip + lean * b) * w, y - Math.max(b, e) * h, c * w, e * h)).join('') +
    `M${f(x - w * 0.42)} ${f(y)}h${f(w * 0.84)}a${f(foot / 2)} ${f(foot / 2)} 0 0 0 0 ${f(-foot)}h${f(-w * 0.84)}a${f(foot / 2)} ${f(foot / 2)} 0 0 0 0 ${f(foot)}z`;
  return (
    body(d, o.grey ? INK.greyTop : INK.cloud, o.grey ? INK.greyEdge : INK.cloudEdge) +
    `<path d="M${f(x - w * 0.4)} ${f(y - 0.6)}q${f(w * 0.04)} ${f(-foot * 0.62)} ${f(w * 0.2)} ${f(-foot * 0.5)}q${f(w * 0.2)} ${f(-foot * 0.34)} ${f(w * 0.38)} 0q${f(w * 0.18)} ${f(-foot * 0.12)} ${f(w * 0.22)} ${f(foot * 0.5)}z" fill="${o.grey ? INK.grey : INK.cloudShade}"/>`
  );
}

/** A broken layer: flat banks in rows, more of them the more sky is covered. */
export function flock(
  x0: number,
  x1: number,
  top: (x: number) => number,
  base: (x: number) => number,
  cover: number,
  o: { size?: number; seed?: number } = {}
): string {
  const size = o.size ?? 46;
  const mid = (x0 + x1) / 2;
  const thick = Math.max(4, base(mid) - top(mid));
  const rows = Math.max(1, Math.min(6, Math.round(thick / (size * 0.42))));
  const gap = size * (cover >= 0.5 ? 0.12 + (0.85 - Math.min(cover, 0.85)) * 0.9 : 0.5 + (0.5 - cover) * 2.4);
  const hh = Math.min(size * 0.42, Math.max(size * 0.2, thick / rows + 2));
  let g = '';
  for (let r = 0; r < rows; r++)
    for (
      let x = x0 + size * (r % 2 ? 0.95 : 0.45), i = 0;
      x < x1 - size * 0.12 || (i === 0 && r === 0);
      x += size + gap, i++
    ) {
      const px = Math.min(x, x1 - size * 0.3);
      const t = top(px);
      const b = base(px);
      const y = b - ((b - t) * r) / rows;
      if (rows > 1 && b - t < size * 0.3 && r) continue;
      g += cloud(px, y, size * (0.86 + 0.28 * steady(i * 5 + r + (o.seed ?? 0))), hh, {
        grey: cover > 0.55,
        seed: i + r * 3 + (o.seed ?? 0)
      });
    }
  return g;
}

/** A layer of cloud between two curves. Bumpy on top, softly bumpy below, darker towards its base. */
export function layer(
  top: readonly Pt[],
  base: readonly Pt[],
  o: { id: string; bump?: number; dark?: number; open?: boolean }
): string {
  const bump = o.bump ?? 24;
  const edge = (p: readonly Pt[], up: number, size: number) => {
    const x0 = p[0][0];
    const x1 = p.at(-1)![0];
    const n = Math.max(1, Math.round(Math.abs(x1 - x0) / size));
    const y = (x: number) => {
      let i = 0;
      while (i < p.length - 2 && (x1 > x0 ? p[i + 1][0] < x : p[i + 1][0] > x)) i++;
      const a = p[i];
      const b = p[i + 1] ?? a;
      return a[1] + (b[1] - a[1]) * clamp((x - a[0]) / (b[0] - a[0] || 1));
    };
    let d = '';
    for (let i = 0; i < n; i++) {
      const a = x0 + ((x1 - x0) * i) / n;
      const b = x0 + ((x1 - x0) * (i + 1)) / n;
      const k = 0.75 + 0.5 * steady(i + x0 * 0.13);
      d += `Q${f((a + b) / 2)} ${f((y(a) + y(b)) / 2 - up * size * 0.52 * k)} ${f(b)} ${f(y(b))}`;
    }
    return d;
  };
  const thick = Math.max(...base.map((b, i) => b[1] - (top[i] ?? top.at(-1)!)[1]));
  const b = Math.min(bump, Math.max(7, thick * 1.5));
  const back = [...base].reverse();
  const y0 = Math.min(...top.map(p => p[1]));
  const y1 = Math.max(...base.map(p => p[1]));
  const d = `M${f(top[0][0])} ${f(top[0][1])}${edge(top, 1, b)}Q${f(top.at(-1)![0] + 4)} ${f((top.at(-1)![1] + back[0][1]) / 2)} ${f(back[0][0])} ${f(back[0][1])}${edge(back, -0.55, b)}Q${f(top[0][0] - 4)} ${f((top[0][1] + base[0][1]) / 2)} ${f(top[0][0])} ${f(top[0][1])}Z`;
  const k = o.dark ?? 0.5;
  return `<defs><linearGradient id="${o.id}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${f(y0)}" y2="${f(Math.max(y1, y0 + 8))}"><stop offset="0" stop-color="${INK.greyTop}"/><stop offset="1" stop-color="${k > 0.75 ? INK.greyEdge : INK.grey}"/></linearGradient></defs><path d="${d}" fill="url(#${o.id})" fill-opacity="${f(0.86 + 0.1 * k)}" stroke="${INK.greyEdge}" stroke-width="1"/>`;
}

/** Thin high cloud: combed strokes with a hook. */
export function wisps(x0: number, x1: number, y: number, h: number, k: number): string {
  let d = '';
  const n = Math.max(2, Math.round(((x1 - x0) / 44) * (0.6 + k)));
  for (let i = 0; i < n; i++) {
    const x = x0 + ((i + 0.2 + 0.5 * steady(i + 3)) * (x1 - x0)) / n;
    const yy = y + h * (0.15 + 0.7 * steady(i * 3 + 1));
    const l = 22 + 20 * steady(i + 9);
    d += `M${f(x)} ${f(yy)}q${f(l * 0.5)} ${f(-3 - 3 * k)} ${f(l)} ${f(-1)}q5 0 6 -4M${f(x + 6)} ${f(yy + 4.5)}q${f(l * 0.4)} -2 ${f(l * 0.7)} -.5`;
  }
  return `<path d="${d}" ${line} stroke="${INK.cloud}" stroke-width="${f(2.2 + 2 * k)}" stroke-opacity="${f(0.6 + 0.35 * k)}"/><path d="${d}" ${line} stroke="${INK.cloudEdge}" stroke-width="1" stroke-opacity="${f(0.35 + 0.4 * k)}"/>`;
}

/** Lens cloud on a wave: smooth, stacked, sharp ends. */
export function lens(x: number, y: number, w: number): string {
  const one = (cx: number, cy: number, v: number, o: number) =>
    `<path d="M${f(cx - v / 2)} ${f(cy)}Q${f(cx)} ${f(cy - v * 0.3)} ${f(cx + v / 2)} ${f(cy)}Q${f(cx)} ${f(cy + v * 0.09)} ${f(cx - v / 2)} ${f(cy)}Z" fill="${INK.cloud}" fill-opacity="${o}" stroke="${INK.cloudEdge}" stroke-width="1.1" stroke-linejoin="round"/>`;
  return one(x + w * 0.06, y - w * 0.13, w * 0.62, 0.92) + one(x, y, w, 1);
}

/** Thundercloud: a heaped trunk with a dark flat base. `flat` lets the top flow out into an anvil, where it turns to ice. */
export function tower(x0: number, x1: number, base: number, top: number, flat: boolean, id: string): string {
  const w = x1 - x0;
  const m = (x0 + x1) / 2;
  const h = Math.max(14, base - top);
  const rise = h * (flat ? 0.66 : 0.72);
  const n = Math.max(1, Math.min(4, Math.round(rise / Math.max(17, w * 0.44))));
  const pinch = Math.min(w * 0.055, 5);
  const out = Math.max(w * 0.46, 13);
  const neck = base - rise;
  const xr = x1 - pinch * n;
  const xl = x0 + pinch * n;
  /* billows: big at the bottom, smaller on the way up, not the same on both sides */
  const share = Array.from({ length: n }, (_, i) => 1.35 - (0.7 * i) / Math.max(1, n - 1));
  const sum = share.reduce((a, b) => a + b, 0);
  const step = share.map(v => (v / sum) * rise);
  const other = [...step].reverse().map((v, i) => ((v + step[n - 1 - i]) / 2) * (i % 2 ? 1.12 : 0.9));
  const fix = rise / other.reduce((a, b) => a + b, 0);
  let right = '';
  let left = '';
  for (const s of step) right += `a${f(s * 0.56)} ${f(s * 0.54)} 0 0 0 ${f(-pinch)} ${f(-s)}`;
  for (const v of other) {
    const s = v * fix;
    left += `a${f(s * 0.56)} ${f(s * 0.54)} 0 0 0 ${f(-pinch)} ${f(s)}`;
  }
  const cap = flat
    ? `C${f(xr)} ${f(neck - h * 0.13)} ${f(x1 + out * 0.42)} ${f(top + h * 0.1)} ${f(x1 + out * 1.2)} ${f(top + h * 0.045)}C${f(x1 + out * 0.5)} ${f(top - 1)} ${f(m + w * 0.24)} ${f(top - 1)} ${f(m + w * 0.12)} ${f(top - 2)}C${f(m)} ${f(top - 5)} ${f(m - w * 0.16)} ${f(top - 4)} ${f(m - w * 0.22)} ${f(top)}C${f(x0 - out * 0.3)} ${f(top)} ${f(x0 - out * 0.6)} ${f(top + 1)} ${f(x0 - out)} ${f(top + h * 0.05)}C${f(x0 - out * 0.35)} ${f(top + h * 0.1)} ${f(xl)} ${f(neck - h * 0.13)} ${f(xl)} ${f(neck)}`
    : `a${f(w * 0.24)} ${f(h * 0.17)} 0 0 0 ${f(-(xr - m) * 0.72)} ${f(-h * 0.17)}a${f(w * 0.26)} ${f(h * 0.17)} 0 0 0 ${f(-(xr - m) * 0.62)} ${f(h * 0.01)}L${f(m - (xr - m) * 0.34)} ${f(neck - h * 0.16)}A${f(w * 0.24)} ${f(h * 0.17)} 0 0 0 ${f(xl)} ${f(neck)}`;
  return `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${f(top)}" y2="${f(base)}"><stop offset="0" stop-color="${INK.greyTop}"/><stop offset=".3" stop-color="${INK.darkTop}"/><stop offset="1" stop-color="${INK.dark}"/></linearGradient></defs><path d="M${f(x0)} ${f(base)}Q${f(m)} ${f(base + 5)} ${f(x1)} ${f(base)}${right}${cap}${left}Z" fill="url(#${id})" stroke="${INK.darkEdge}" stroke-width="1.1" stroke-linejoin="round"/>${
    w > 26 && h > 40
      ? `<path d="${[
          [-0.22, 0.16],
          [0.16, 0.24],
          [-0.08, 0.4],
          [0.22, 0.5],
          [-0.2, 0.56]
        ]
          .map(
            ([a, b]) =>
              `M${f(m + a * w - w * 0.1)} ${f(base - b * h)}q${f(w * 0.05)} ${f(-w * 0.11)} ${f(w * 0.13)} ${f(-w * 0.08)}q${f(w * 0.09)} ${f(-w * 0.03)} ${f(w * 0.1)} ${f(w * 0.06)}`
          )
          .join('')}" ${line} stroke="${INK.greyTop}" stroke-width="1.3" stroke-opacity=".34"/>`
      : ''
  }`;
}

export const bolt = (x: number, y: number, k: number, hollow = false): string =>
  `<path transform="translate(${f(x)} ${f(y)}) scale(${f(k)})" d="M2.5 -8l-7.5 9.5h4.5l-2 7.5 8.5-10.5h-4.8l3.3-6.5z" fill="${hollow ? INK.paper : INK.bolt}" stroke="${INK.deep}" stroke-width="${f(1.3 / Math.max(k, 0.6))}" stroke-linejoin="round" paint-order="stroke"/>`;

/** Falling water. Drops above `melt` are flakes. `y1(x)` is the ground. */
export function fall(
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  o: { melt?: number | null; kind: 'rain' | 'snow' | 'sleet' | 'glaze'; rate: number; light?: boolean; gap?: number }
): string {
  const gap = (o.gap ?? 11) * (o.rate >= 2.5 ? 0.72 : o.rate < 0.5 ? 1.35 : 1);
  const slant = Math.min(0.22, 11 / Math.max(1, y1 - y0));
  const turnAt = o.kind === 'snow' ? 1e9 : o.kind === 'glaze' ? -1e9 : (o.melt ?? -1e9);
  let drops = '';
  let flakes = '';
  for (let x = x0 + gap * 0.4, i = 0; x < x1; x += gap, i++)
    for (let y = y0 + ((i * 7) % 5), j = 0; y < y1 - 3; y += 11, j++) {
      const xx = x - (y - y0) * slant;
      const snow = y < turnAt || (o.kind === 'sleet' && (i + j) % 2 === 0);
      if (snow) {
        if ((i + j) % 2 === 0) {
          const r = 2.3;
          const a = xx + ((j * 5) % 3) - 1;
          flakes += `M${f(a - r)} ${f(y)}h${f(2 * r)}M${f(a - r / 2)} ${f(y - r * 0.87)}l${f(r)} ${f(r * 1.74)}M${f(a + r / 2)} ${f(y - r * 0.87)}l${f(-r)} ${f(r * 1.74)}`;
        }
      } else drops += `M${f(xx)} ${f(y)}l-1.3 ${f(Math.min(5.5, y1 - y))}`;
    }
  const col = o.light ? INK.rainNight : INK.rain;
  return (
    (drops
      ? `<path d="${drops}" ${line} stroke="${o.kind === 'glaze' ? INK.no : col}" stroke-width="${o.rate >= 2.5 ? 2 : 1.6}"/>`
      : '') +
    (flakes ? `<path d="${flakes}" ${line} stroke="${o.light ? INK.white : INK.ice}" stroke-width="1.05"/>` : '')
  );
}

export const flake = (x: number, y: number, r: number, col: string = INK.ice, w = 1.6): string => {
  let d = '';
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI) / 3;
    const c = Math.cos(a);
    const s = Math.sin(a);
    d += `M${f(x - c * r)} ${f(y - s * r)}L${f(x + c * r)} ${f(y + s * r)}`;
    for (const q of [1, -1])
      for (const t of [0.5, -0.5]) {
        const b = a + t;
        const px = x + q * c * r * 0.55;
        const py = y + q * s * r * 0.55;
        d += `M${f(px)} ${f(py)}l${f(q * Math.cos(b) * r * 0.38)} ${f(q * Math.sin(b) * r * 0.38)}`;
      }
  }
  return `<path d="${d}" ${line} stroke="${col}" stroke-width="${w}"/>`;
};

/** Fog: white from the ground up, with a soft rolling top. */
export function fog(top: readonly Pt[], ground: number, id: string): string {
  const y0 = Math.min(...top.map(p => p[1]));
  const a = top[0];
  const b = top.at(-1)!;
  const n = Math.max(2, Math.round((b[0] - a[0]) / 34));
  let d = `M${f(a[0])} ${f(ground)}L${f(a[0])} ${f(a[1])}`;
  for (let i = 0; i < n; i++) {
    const x = a[0] + ((b[0] - a[0]) * (i + 1)) / n;
    const q = top[Math.min(top.length - 1, Math.round(((i + 1) / n) * (top.length - 1)))];
    d += `q${f((b[0] - a[0]) / n / 2)} ${f(-7 - 3 * steady(i))} ${f((b[0] - a[0]) / n)} ${f(q[1] - (i ? top[Math.min(top.length - 1, Math.round((i / n) * (top.length - 1)))][1] : a[1]))}`;
    if (i === n - 1) d += `L${f(x)} ${f(ground)}`;
  }
  return `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${f(y0 - 6)}" y2="${f(ground)}"><stop offset="0" stop-color="${INK.white}" stop-opacity=".78"/><stop offset=".5" stop-color="${INK.fogTop}" stop-opacity=".97"/><stop offset="1" stop-color="${INK.fogLow}"/></linearGradient></defs><path d="${d}Z" fill="url(#${id})" stroke="${INK.cloudEdge}" stroke-width="1" stroke-opacity=".8"/>`;
}

/** Chimney smoke in the valley: rises, then goes flat under a lid or blows with the wind. Any pilot can read it. */
export function smoke(x: number, y: number, lid: number | null, blow: number): string {
  const top = lid === null ? y - 34 : Math.max(lid + 3, y - 60);
  const dir = blow >= 0 ? 1 : -1;
  const b = Math.min(1, Math.abs(blow));
  const house = `<path d="M${f(x - 7)} ${f(y)}v-6.5l6-4.5 6 4.5v6.5z" fill="${INK.white}" stroke="${INK.deep}" stroke-width="1.3" stroke-linejoin="round"/><path d="M${f(x + 1.8)} ${f(y - 10)}v-4.5" stroke="${INK.deep}" stroke-width="2.2"/>`;
  const x0 = x + 1.8;
  const y0 = y - 15;
  const d =
    b > 0.35
      ? `M${f(x0)} ${f(y0)}c${f(dir * 6)} -3 ${f(dir * 12)} ${f(-2 - (1 - b) * 10)} ${f(dir * 24)} ${f(-3 - (1 - b) * 12)}s${f(dir * 14)} 1 ${f(dir * 22)} -1`
      : lid === null
        ? `M${f(x0)} ${f(y0)}c-4 -5 5 -8 1 -14s4 -8 2 -13`
        : `M${f(x0)} ${f(y0)}C${f(x0 - 3)} ${f((y0 + top) / 2)} ${f(x0 + 3)} ${f((y0 + top) / 2)} ${f(x0)} ${f(top + 4)}M${f(x0 - 26)} ${f(top + 1)}q13 -3 26 1.5q14 -5 32 -.5`;
  return `<path d="${d}" ${line} stroke="${INK.sink}" stroke-width="4.2" stroke-opacity=".34"/><path d="${d}" ${line} stroke="${INK.sink}" stroke-width="1.7" stroke-opacity=".85"/>${house}`;
}

/** Air that sinks over a wide area: a few calm arrows down, never a pattern. */
export function sinking(x0: number, x1: number, y0: number, y1: number, k: number): string {
  const h = Math.min(26, (y1 - y0) * 0.6);
  const n = Math.max(1, Math.min(4, Math.round((x1 - x0) / 80)));
  if (h < 10) return '';
  let d = '';
  for (let i = 0; i < n; i++) {
    const x = x0 + ((i + 0.5) * (x1 - x0)) / n;
    const y = (y0 + y1) / 2 - h / 2;
    d += `M${f(x)} ${f(y)}v${f(h)}m-5 -5.5l5 5.5 5 -5.5`;
  }
  return `<path d="${d}" ${line} stroke="${INK.sink}" stroke-width="${f(1.8 + k)}" stroke-opacity=".6"/>`;
}
/** Smooth wave lines. */
export function waves(x0: number, x1: number, y0: number, y1: number, k: number): string {
  let d = '';
  const n = Math.max(2, Math.min(4, Math.round((y1 - y0) / 26)));
  for (let i = 0; i < n; i++) {
    const y = y0 + ((i + 0.5) * (y1 - y0)) / n;
    d += `M${f(x0 + 3)} ${f(y)}`;
    let q = 0;
    for (let x = x0 + 3; x + 23 < x1; x += 23, q++) d += `q11.5 ${q % 2 ? 8 : -8} 23 0`;
  }
  return `<path d="${d}" ${line} stroke="${INK.wave}" stroke-width="${f(1.6 + 1.2 * k)}" stroke-opacity="${f(0.5 + 0.35 * k)}"/>`;
}

/** Wind arrow, flying with the wind. Length and weight grow with speed; a ring is calm. */
export function arrow(
  x: number,
  y: number,
  w: { speed: number; from: number },
  col: string,
  z = 1,
  halo?: string
): string {
  const v = w.speed * 3.6;
  if (v < 2)
    return `<circle cx="${f(x)}" cy="${f(y)}" r="${f(2.4 * z)}" fill="none" stroke="${col}" stroke-width="1.7"/>`;
  const L = clamp(10 + v * 0.26, 11, 23) * z;
  const d = `M0 ${f(L / 2)}V${f(-L / 2)}M${f(-L * 0.3)} ${f(-L / 2 + L * 0.33)}L0 ${f(-L / 2)} ${f(L * 0.3)} ${f(-L / 2 + L * 0.33)}`;
  const sw = (1.6 + clamp(v / 45) * 1.6) * z;
  return `<g transform="translate(${f(x)} ${f(y)}) rotate(${Math.round(w.from + 180)})">${halo ? `<path d="${d}" stroke="${halo}" stroke-width="${f(sw + 2.4)}" ${line} stroke-opacity=".8"/>` : ''}<path d="${d}" stroke="${col}" stroke-width="${f(sw)}" ${line}/></g>`;
}
/**
 * Wind barb as pilots know it: the tip is the place, the shaft comes from where the wind comes from.
 * Half a feather is 5, a full one 10, a flag 50, in the unit the pilot reads, rounded to the nearest 5.
 */
export function barbPath(inUnit: number, size: number, south = false): { line: string; flag: string } | null {
  let n = Math.round(inUnit / 5) * 5;
  if (n < 5) return null;
  const L = size;
  const s = south ? 1 : -1;
  const a = L * 0.42;
  const gap = L * 0.17;
  let line = `M0 0V${f(-L)}`;
  let flag = '';
  let q = -L;
  while (n >= 50) {
    flag += `M0 ${f(q)}L${f(s * -a)} ${f(q + gap * 0.4)}L0 ${f(q + gap * 1.5)}Z`;
    q += gap * 1.8;
    n -= 50;
  }
  if (n === 5 && q === -L) q += gap; /* a lone half feather sits in from the end */
  while (n >= 10) {
    line += `M0 ${f(q)}l${f(s * -a)} ${f(-L * 0.17)}`;
    q += gap;
    n -= 10;
  }
  if (n >= 5) line += `M0 ${f(q)}l${f(s * -a * 0.52)} ${f(-L * 0.09)}`;
  return { line, flag };
}
export function barb(
  x: number,
  y: number,
  from: number,
  inUnit: number,
  col: string,
  o: { size?: number; halo?: string; south?: boolean } = {}
): string {
  const L = o.size ?? 19;
  const p = barbPath(inUnit, L, o.south);
  const ring = (c: string, w: number) =>
    `<circle cx="${f(x)}" cy="${f(y)}" r="${f(L * 0.13)}" fill="none" stroke="${c}" stroke-width="${w}"/>`;
  if (!p) return (o.halo ? ring(o.halo, 3.6) : '') + ring(col, 1.5);
  const draw = (c: string, w: number) =>
    `<path d="${p.line}${p.flag}" fill="${p.flag ? c : 'none'}" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  return `<g transform="translate(${f(x)} ${f(y)}) rotate(${Math.round(from)})">${o.halo ? draw(o.halo, 3.8) : ''}${draw(col, 1.5)}<circle r="1.5" fill="${col}"/></g>`;
}
/** Pattern for "no data here": never blank, never a made-up sky. */
export const hatch = (id: string, col = INK.gap, gap = 7): string =>
  `<pattern id="${id}" width="${gap}" height="${gap}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V${gap}" stroke="${col}" stroke-width="1.6" stroke-opacity=".55"/></pattern>`;

/* line, dash and tint of each kind of airspace. A full line needs permission, a broken one a radio or a look at the notices */
export const ZONES: Readonly<
  Record<Zone['kind'], { readonly ink: string; readonly dash: string; readonly tint: number }>
> = {
  ctl: { ink: INK.air, dash: '', tint: 0.08 },
  radio: { ink: INK.air, dash: '8 6', tint: 0.04 },
  nogo: { ink: INK.no, dash: '', tint: 0.12 },
  danger: { ink: INK.no, dash: '8 6', tint: 0.05 },
  notice: { ink: INK.quiet, dash: '3 6', tint: 0.03 }
};
/** Airspace over a place: rooms with their floor, or with their ceiling when they start at the ground. */
export function rooms(
  zones: readonly Zone[] | undefined,
  y: (z: number) => number,
  w: number,
  lo: number,
  hi: number
): string {
  let g = '';
  for (const a of zones ?? []) {
    if (a.from >= hi || a.to <= lo) continue;
    const { ink, dash, tint } = ZONES[a.kind];
    const top = Math.max(-2, y(Math.min(a.to, hi + 200)));
    const foot = y(Math.max(a.from, lo - 400));
    const low = a.from <= lo;
    const edge = low ? top : foot;
    const side = low ? 4 : -4;
    g += `<rect y="${f(top)}" width="${w}" height="${f(Math.max(0, foot - top))}" fill="${ink}" fill-opacity="${tint}"/>`;
    if (!low || a.to < hi)
      g += `<path d="M0 ${f(edge + side)}H${w}" stroke="${ink}" stroke-width="5" stroke-opacity="${tint * 3}"/><path d="M0 ${f(edge)}H${w}" stroke="${ink}" stroke-width="2"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
  }
  return g;
}
