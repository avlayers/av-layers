/** What the air is held under, and the haze it holds. */
import type { Thing } from '../../day/index.ts';
import { INK } from '../../ink.ts';
import { clamp, f } from '../../math.ts';
import { smooth, through, type Pt } from '../../shapes/index.ts';
import type { Paper } from './paper.ts';

/** The air you look through, from the ground to where it is held. */
export const haze = ({ all, along, id, floor }: Paper): string =>
  all('haze')
    .map((thing, n) => {
      const line = along(thing, thing.hi);
      const [x0, y0] = line[0];
      const x1 = line.at(-1)![0];
      const thick = Math.max(...thing.k);
      return `<defs><linearGradient id="${id}z${n}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${INK.dust}" stop-opacity="0"/><stop offset=".35" stop-color="${INK.dust}" stop-opacity="${f(0.6 * thick)}"/><stop offset="1" stop-color="${INK.dust}" stop-opacity="${f(0.8 * thick)}"/></linearGradient></defs><path d="M${f(x0)} ${f(floor + 2)}L${f(x0)} ${f(y0)}${smooth(line)}L${f(x1)} ${f(floor + 2)}Z" fill="url(#${id}z${n})"/>`;
    })
    .join('');

const highest = (line: readonly Pt[]): number => Math.min(...line.map(([, y]) => y));
const lowest = (line: readonly Pt[]): number => Math.max(...line.map(([, y]) => y));
/** The strip between two lines. */
function strip(above: readonly Pt[], below: readonly Pt[]): string {
  const back = [...below].reverse();
  return `${through(above)}L${f(back[0][0])} ${f(back[0][1])}${smooth(back)}Z`;
}
interface Fade {
  readonly id: string;
  readonly from: number;
  readonly to: number;
  readonly ink: string;
  readonly opacity: readonly [first: number, last: number];
}
const fade = ({ id, from, to, ink, opacity: [first, last] }: Fade): string =>
  `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${f(from)}" y2="${f(to)}"><stop offset="0" stop-color="${ink}" stop-opacity="${f(first * 100)}%"/><stop offset="1" stop-color="${ink}" stop-opacity="${f(last * 100)}%"/></linearGradient>`;

/** A line that stops the air: warm glow above it, cold and hazy air below it. */
function lid({ id, y, hi, floor, small, along }: Paper, thing: Thing, n: number): string {
  if (thing.lo.every(z => z > hi)) return '';
  const strength = clamp(Number(thing.fact.gain ?? 1) / 4, 0.25, 1);
  const grounded = thing.lo.every(z => y(z) > floor - 6);
  const edge = along(thing, grounded ? thing.hi : thing.lo);
  const above = grounded
    ? edge.map(([x, at]): Pt => [x, at - (small ? 5 : 15)])
    : along(thing, thing.hi).map(([x, at], i): Pt => [x, Math.min(at, edge[i][1] - (small ? 4 : 9))]);
  const below = edge.map(([x, at]): Pt => [x, grounded ? floor + 2 : Math.min(floor, at + (small ? 7 : 24))]);
  const glow = fade({
    id: `${id}u${n}`,
    from: highest(above),
    to: lowest(edge),
    ink: INK.lidFill,
    opacity: [0.05, 0.35 + 0.4 * strength]
  });
  const held = fade({
    id: `${id}h${n}`,
    from: highest(edge),
    to: lowest(below),
    ink: grounded ? INK.coldPool : INK.smoke,
    opacity: grounded ? [0.5, 0.22] : [0.2 + 0.35 * strength, 0]
  });
  return `<defs>${glow}${held}</defs><path d="${strip(edge, below)}" fill="url(#${id}h${n})"/><path d="${strip(above, edge)}" fill="url(#${id}u${n})"/><path d="${through(edge)}" fill="none" stroke="${INK.lid}" stroke-width="${f(small ? 1.3 : 1.7 + 1.9 * strength)}" stroke-linecap="round"/>`;
}
export const lids = (paper: Paper): string =>
  paper
    .all('lid')
    .map((thing, n) => lid(paper, thing, n))
    .join('');
