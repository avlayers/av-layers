/** Inversions, and haze below them. */
import type { Feature } from '../../day/index.ts';
import { f } from '../../math.ts';
import { inversion, smooth, type Pt } from '../../shapes/index.ts';
import { gradient, path } from '../../svg.ts';
import type { Paper } from './paper.ts';

export const haze = ({ all, along, id, floor }: Paper): string =>
  all('haze')
    .map((feature, n) => {
      const line = along(feature, feature.hi);
      const [x0, y0] = line[0];
      const x1 = line.at(-1)![0];
      const name = `${id}z${n}`;
      const thick = Math.max(...feature.values);
      const fade = gradient(name, [
        ['haze clear', 0],
        ['haze', 0.35, { thick }],
        ['haze', 1, { thick }]
      ]);
      const d = `M${f(x0)} ${f(floor + 2)}L${f(x0)} ${f(y0)}${smooth(line)}L${f(x1)} ${f(floor + 2)}Z`;
      return fade + path('', d, { fill: name });
    })
    .join('');

function inversionArt({ id, y, hi, floor, small, along }: Paper, feature: Feature<'inversion'>, n: number): string {
  if (feature.lo.every(z => z > hi)) return '';
  const onGround = feature.lo.every(z => y(z) > floor - 6);
  const edge = along(feature, onGround ? feature.hi : feature.lo);
  const above = onGround
    ? edge.map(([x, at]): Pt => [x, at - (small ? 5 : 15)])
    : along(feature, feature.hi).map(([x, at], i): Pt => [x, Math.min(at, edge[i][1] - (small ? 4 : 9))]);
  const below = edge.map(([x, at]): Pt => [x, onGround ? floor + 2 : Math.min(floor, at + (small ? 7 : 24))]);
  const strength = Math.max(...feature.layers.map(layer => layer.strength));
  return inversion(`${id}i${n}`, { edge, above, below, strength, onGround });
}
export const inversions = (paper: Paper): string =>
  paper
    .all('inversion')
    .map((feature, n) => inversionArt(paper, feature, n))
    .join('');
