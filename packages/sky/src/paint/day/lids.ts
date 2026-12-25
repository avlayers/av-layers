/** Inversions, and haze below them. */
import type { Thing } from '../../day/index.ts';
import { f } from '../../math.ts';
import { inversion, smooth, type Pt } from '../../shapes/index.ts';
import { gradient, path } from '../../svg.ts';
import type { Paper } from './paper.ts';

export const haze = ({ all, along, id, floor }: Paper): string =>
  all('haze')
    .map((thing, n) => {
      const line = along(thing, thing.hi);
      const [x0, y0] = line[0];
      const x1 = line.at(-1)![0];
      const name = `${id}z${n}`;
      const thick = Math.max(...thing.k);
      const fade = gradient(name, [
        ['haze clear', 0],
        ['haze', 0.35, { thick }],
        ['haze', 1, { thick }]
      ]);
      const d = `M${f(x0)} ${f(floor + 2)}L${f(x0)} ${f(y0)}${smooth(line)}L${f(x1)} ${f(floor + 2)}Z`;
      return fade + path('', d, { fill: name });
    })
    .join('');

function lid({ id, y, hi, floor, small, along }: Paper, thing: Thing, n: number): string {
  if (thing.lo.every(z => z > hi)) return '';
  const onGround = thing.lo.every(z => y(z) > floor - 6);
  const edge = along(thing, onGround ? thing.hi : thing.lo);
  const above = onGround
    ? edge.map(([x, at]): Pt => [x, at - (small ? 5 : 15)])
    : along(thing, thing.hi).map(([x, at], i): Pt => [x, Math.min(at, edge[i][1] - (small ? 4 : 9))]);
  const below = edge.map(([x, at]): Pt => [x, onGround ? floor + 2 : Math.min(floor, at + (small ? 7 : 24))]);
  return inversion(`${id}i${n}`, { edge, above, below, strength: Number(thing.fact.strength), onGround });
}
export const lids = (paper: Paper): string =>
  paper
    .all('lid')
    .map((thing, n) => lid(paper, thing, n))
    .join('');
