/** Clouds that stand alone as a tower, and lightning. */
import type { Feature } from '../../day/index.ts';
import { isTower } from '../../read/index.ts';
import { bolt, tower } from '../../shapes/index.ts';
import type { Paper } from './paper.ts';

const rising = (a: number, b: number): number => a - b;
export function towers(paper: Paper): string {
  const { x, y, hi, id, left, right, small, step } = paper;
  return paper
    .all('cumulus')
    .filter(({ layers }) => isTower(layers[0]))
    .map((feature, n) => {
      const x0 = x(feature.hours[0] - step / 2);
      const x1 = x(feature.hours.at(-1)! + step / 2);
      const grow = small ? 0 : Math.max(0, 34 - (x1 - x0)) / 2;
      const lows = feature.lo.filter(z => z > 0).sort(rising);
      const base = Math.max(small ? 14 : 34, y(lows[lows.length >> 1]));
      const top = Math.max(...feature.hi);
      return tower(
        Math.max(left - 4, x0 - grow),
        Math.min(right + 4, x1 + grow),
        base,
        Math.max(3, y(top)),
        feature.layers.some(({ ice }) => ice) || top > hi,
        `${id}t${n}`
      );
    })
    .join('');
}
/** Lightning under the storm cloud of the same hours, or under one of its own if the forecast has none. */
function storm(paper: Paper, feature: Feature, n: number): string {
  const { x, y, id, small, big, step } = paper;
  const x0 = x(feature.hours[0] - step / 2);
  const x1 = x(feature.hours.at(-1)! + step / 2);
  const middle = (x0 + x1) / 2;
  const wide = Math.max(small ? 9 : 34, x1 - x0);
  const strongest = feature.values.indexOf(Math.max(...feature.values));
  const sure = feature.values[strongest] >= 2;
  const lows = paper
    .all('cumulus')
    .flatMap(({ hours, layers }) =>
      layers.filter(({ kind }, i) => kind === 'tower' && feature.hours.includes(hours[i])).map(({ lo }) => lo)
    );
  const trunk = lows.length > 0;
  const low = trunk ? Math.min(...lows) : feature.lo[strongest];
  const base = Math.max(small ? 14 : 34, y(low));
  const own = trunk
    ? ''
    : tower(middle - wide / 2, middle + wide / 2, base, sure ? 3 : Math.max(3, base - 84), sure, `${id}s${n}`);
  const flash = bolt(trunk ? middle : middle - wide * 0.1, base + (small ? 8 : 20), small ? 0.85 : 1.9, !sure);
  const second = big && wide > 60 ? bolt(middle + wide * 0.28, base + 15, 1.3, !sure) : '';
  return own + flash + second;
}
export const storms = (paper: Paper): string =>
  paper
    .all('storm')
    .map((feature, n) => storm(paper, feature, n))
    .join('');
