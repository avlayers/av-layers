/** A cloud over several hours as one body: its base follows the base of each hour, and its puffs reach the tops. */
import { between, f, mix, seededRandom } from '@av/air/math';
import { gradient, path, type Stop } from '../svg.ts';
import type { Pt } from './line.ts';

/** From pale to dark: a few clouds of a layer, a broken one, cumulus, a closed layer, and a storm. */
const LOOKS = ['few', 'broken', 'white', 'grey', 'dark'] as const;
export type CloudLook = (typeof LOOKS)[number];
/** The cloud at one hour, px. */
export interface Slice {
  readonly x: number;
  readonly top: number;
  readonly base: number;
  /** 0 to 1. The gaps between the puffs are deeper with less of it. */
  readonly cover: number;
  readonly look: CloudLook;
}
interface Style {
  readonly id: string;
  /** Usual width of a puff, px. */
  readonly puff: number;
  /** A layer has a smoother top than cumulus, and a wavy base. */
  readonly isLayer: boolean;
  readonly seed: number;
}

/** Points on a line, about `size` px apart, from its first point to its last one. */
function cut(line: readonly Pt[], size: number, seed: number): readonly Pt[] {
  const away = [0];
  line.slice(1).forEach(([x, y], i) => away.push(away[i]! + Math.hypot(x - line[i]![0], y - line[i]![1])));
  const [xs, ys] = [line.map(([x]) => x), line.map(([, y]) => y)];
  const count = Math.max(2, Math.round(away.at(-1)! / size));
  return Array.from({ length: count + 1 }, (_, i): Pt => {
    const shift = i % count ? 0.36 * (seededRandom(seed + i) - 0.5) : 0;
    const at = (away.at(-1)! * (i + shift)) / count;
    return [between(away, xs, at), between(away, ys, at)];
  });
}
/** An arc to the right of its centre, from the end of the one before. */
interface Arc {
  readonly from: Pt;
  readonly to: Pt;
  readonly r: number;
}
/** Arcs from point to point. `out` is how far each one stands out, as a share of its width. */
function arcsOf(points: readonly Pt[], out: number): readonly Arc[] {
  const round = (0.25 + out * out) / (2 * out);
  return points.slice(1).map((to, i) => {
    const from = points[i]!;
    return { from, to, r: round * Math.hypot(to[0] - from[0], to[1] - from[1]) };
  });
}
const pathOf = (arcs: readonly Arc[]): string =>
  arcs.map(({ to: [x, y], r }) => `A${f(r)} ${f(r)} 0 0 1 ${f(x)} ${f(y)}`).join('');
const bumps = (points: readonly Pt[], out: number): string => pathOf(arcsOf(points, out));
function centreOf({ from: [x0, y0], to: [x1, y1], r }: Arc): Pt {
  const [dx, dy] = [x1 - x0, y1 - y0];
  const away = Math.sqrt(Math.max(0, r * r - (dx * dx + dy * dy) / 4)) / (Math.hypot(dx, dy) || 1);
  return [(x0 + x1) / 2 - dy * away, (y0 + y1) / 2 + dx * away];
}
/** Whether a point of its circle is on an arc. */
const isOn = ([x, y]: Pt, { from: [x0, y0], to: [x1, y1] }: Arc): boolean =>
  (x1 - x0) * (y - y0) - (y1 - y0) * (x - x0) < 0;
/** Where two arcs that meet at a point cross a second time: that point, mirrored at the line through their centres. Null if they do not. */
function crossingOf(last: Arc, next: Arc): Pt | null {
  const [[ax, ay], [bx, by], [x, y]] = [centreOf(last), centreOf(next), last.to];
  const [dx, dy] = [bx - ax, by - ay];
  const share = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1);
  const at: Pt = [2 * (ax + share * dx) - x, 2 * (ay + share * dy) - y];
  return isOn(at, last) && isOn(at, next) ? at : null;
}
const straight = (points: readonly Pt[]): string => points.map(([x, y]) => `L${f(x)} ${f(y)}`).join('');

/** Width of the bumps of a puff, as a share of it, and how far they stand out. */
const BUMPS = { heap: { size: 0.46, out: 0.3 }, layer: { size: 0.6, out: 0.19 } };
/** The same at the base of a layer, with the width as a multiple of those above. */
const WAVES = { size: 1.6, out: 0.12 };
/** Depth of the gap between two puffs, as a share of their width: with a closed sky, and what is added without any clouds. */
const GAP = { closed: 0.12, open: 0.7, deepest: 0.82 };
interface Body {
  readonly seed: number;
  /** The base from left to right, and as a path from right to left. */
  readonly base: readonly Pt[];
  readonly foot: string;
  /** Height of the base, and of the line on which the bumps stand. */
  readonly baseAt: (x: number) => number;
  readonly crestAt: (x: number) => number;
  /** Width of a puff and of a bump, px. */
  readonly wide: number;
  readonly bump: number;
  readonly out: number;
  /** The gap before each puff, and the end of the last one. */
  readonly gaps: readonly Pt[];
}
function bodyOf(slices: readonly Slice[], { puff, isLayer, seed }: Style): Body {
  const xs = slices.map(({ x }) => x);
  const along = (key: 'top' | 'base' | 'cover') => {
    const values = slices.map(slice => slice[key]);
    return (x: number): number => between(xs, values, x);
  };
  const [topAt, baseAt, coverAt] = [along('top'), along('base'), along('cover')];
  const { size, out } = BUMPS[isLayer ? 'layer' : 'heap'];
  const deepest = Math.max(...slices.map(({ top, base }) => base - top));
  const bump = Math.min(puff * size, Math.max(5, deepest * 0.5));
  /* the bumps, and not the line they stand on, reach the top */
  const crestAt = (x: number): number => Math.min(topAt(x) + bump * out, baseAt(x) - 1);
  const [x0, x1] = [xs[0]!, xs.at(-1)!];
  const count = Math.max(1, Math.round((x1 - x0) / puff));
  const wide = (x1 - x0) / count;
  const gaps = Array.from({ length: count + 1 }, (_, i): Pt => {
    if (i === 0 || i === count) return [i ? x1 : x0, baseAt(i ? x1 : x0)];
    const x = x0 + wide * (i + 0.3 * (seededRandom(seed + i * 7) - 0.5));
    const deep = wide * (GAP.closed + GAP.open * (1 - coverAt(x)));
    return [x, crestAt(x) + Math.min(deep, (baseAt(x) - crestAt(x)) * GAP.deepest)];
  });
  const base = slices.map(({ x, base: y }): Pt => [x, y]);
  const back = [...base].reverse();
  const foot = isLayer ? bumps(cut(back, bump * WAVES.size, seed), WAVES.out) : straight(back);
  return { seed, base, foot, baseAt, crestAt, wide, bump, out, gaps };
}
/** Number of points along a puff, and how round it is: 1 for an ellipse, less for a box. */
const STEPS = 16;
const ROUND = 0.9;
/** From the gap on the left of a puff over its top to the one on its right. */
function dome(left: Pt, right: Pt, crestAt: Body['crestAt']): readonly Pt[] {
  return Array.from({ length: STEPS + 1 }, (_, i): Pt => {
    const angle = (Math.PI * i) / STEPS;
    const share = (1 - Math.sign(Math.cos(angle)) * Math.abs(Math.cos(angle)) ** ROUND) / 2;
    const x = mix(left[0], right[0], share);
    return [x, mix(mix(left[1], right[1], share), crestAt(x), Math.max(0, Math.sin(angle)) ** ROUND)];
  });
}
function startOf({ base }: Body): string {
  const [x, y] = base[0]!;
  return `M${f(x)} ${f(y)}`;
}
/** The puffs one after the other. Where two of them overlap, the outline goes from one to the other where they cross. */
function outlineOf(body: Body): string {
  const { gaps, crestAt, bump, out, seed, foot } = body;
  const puffs = gaps.slice(1).map((gap, i) => arcsOf(cut(dome(gaps[i]!, gap, crestAt), bump, seed + i * 13), out));
  const edge = puffs.flatMap((arcs, i) => {
    const [last, next] = [arcs.at(-1)!, puffs[i + 1]?.[0]];
    const to = next && crossingOf(last, next);
    return to ? [...arcs.slice(0, -1), { ...last, to }] : arcs;
  });
  return `${startOf(body)}${pathOf(edge)}${foot}Z`;
}

/** Two shades of the underside: their share of the depth, and their greatest height, px. */
const SHADES = [
  { share: 0.58, most: 46 },
  { share: 0.28, most: 20 }
] as const;
const shadesOf = (body: Body): readonly string[] =>
  SHADES.map(({ share, most }, k) => {
    const { base, crestAt, bump, seed, foot } = body;
    const edge = base.map(([x, y], i): Pt => {
      const isEnd = i === 0 || i === base.length - 1;
      return [x, isEnd ? y : y - Math.min(most, (y - crestAt(x)) * share)];
    });
    return `${startOf(body)}${bumps(cut(edge, bump * 1.7, seed + k * 5), 0.16)}${foot}Z`;
  });
/** Folds in the puffs that are at least this many bumps deep. */
const FOLDED = 3;
const foldsOf = ({ gaps, baseAt, crestAt, wide, bump, seed }: Body): string =>
  gaps
    .slice(1)
    .map(([right], i) => {
      const x = (gaps[i]![0] + right) / 2 + wide * 0.3 * (seededRandom(seed + i * 5) - 0.5);
      const depth = baseAt(x) - crestAt(x);
      if (depth < bump * FOLDED) return '';
      const y = crestAt(x) + depth * (0.34 + 0.2 * seededRandom(seed + i * 3));
      const line: readonly Pt[] = [
        [x - wide * 0.24, y],
        [x + wide * 0.12, y - 3],
        [x + wide * 0.34, y + 3]
      ];
      return `M${f(line[0]![0])} ${f(y)}${bumps(line, 0.3)}`;
    })
    .join('');

/** The colours of the hours change half way between two hours, over this share of the distance. */
const CHANGE = 0.3;
function coloursOf(slices: readonly Slice[]): readonly Stop[] {
  const x0 = slices[0]!.x;
  const wide = slices.at(-1)!.x - x0 || 1;
  const stop = (x: number, look: CloudLook): Stop => ['cloud-hour', (x - x0) / wide, { look }];
  const changes = slices.slice(1).flatMap((next, i): Stop[] => {
    const last = slices[i]!;
    if (last.look === next.look) return [];
    const [middle, half] = [(last.x + next.x) / 2, ((next.x - last.x) * CHANGE) / 2];
    return [stop(middle - half, last.look), stop(middle + half, next.look)];
  });
  return [stop(x0, slices[0]!.look), ...changes, stop(x0 + wide, slices.at(-1)!.look)];
}
export function cloudBody(slices: readonly Slice[], style: Style): string {
  const { id } = style;
  const body = bodyOf(slices, style);
  const look = LOOKS[Math.max(...slices.map(slice => LOOKS.indexOf(slice.look)))]!;
  const folds = foldsOf(body);
  return (
    gradient(id, coloursOf(slices), { x1: slices[0]!.x, x2: slices.at(-1)!.x }) +
    path('cloud-body', outlineOf(body), { fill: id, look }) +
    shadesOf(body)
      .map(d => path('cloud-under', d, { look }))
      .join('') +
    (folds && path('cloud-folds', folds))
  );
}
