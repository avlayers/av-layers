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

/** An inversion at one time, px: its line, the upper edge of the tint above it, and the lower edge of the air that it holds. */
interface Cut {
  readonly x: number;
  readonly edge: number;
  readonly above: number;
  readonly below: number;
}
/** Height of the tint above the line, on the ground and at least, and of the held air below a line that is not on the ground, px. */
const TINT = { ground: 15, least: 9 };
const HELD = 24;
type Lid = Feature<'inversion'>;
const isOnGround = ({ layers }: Lid): boolean => layers[0]!.onGround;
/** Cold air on the ground has its line at the top, every other inversion at its base. */
const cutsOf = ({ at, y, floor }: Paper, lid: Lid): readonly Cut[] =>
  lid.hours.map((hour, i) => {
    const [base, top] = [y(lid.lo[i]), y(lid.hi[i])];
    if (isOnGround(lid)) return { x: at(hour), edge: top, above: top - TINT.ground, below: floor + 2 };
    return { x: at(hour), edge: base, above: Math.min(top, base - TINT.least), below: Math.min(floor, base + HELD) };
  });
/** Whether one inversion turns into another in the next hour: cold air on the ground lifts off, or an inversion comes down. */
const turnsInto = (lid: Lid, next: Lid, step: number): boolean => {
  const later = next.hours[0] - lid.hours.at(-1)!;
  return later > 0 && later <= step && Math.min(lid.hi.at(-1)!, next.hi[0]) > Math.max(lid.lo.at(-1)!, next.lo[0]);
};
/** An inversion ends at the one that it turns into, or in a point. */
function endOf({ edge, above, below }: Cut, x: number, other: Cut | undefined): Cut {
  if (!other) return { x, edge, above: edge, below: edge };
  const middle = (edge + other.edge) / 2;
  return { x, edge: middle, above: middle + (above - edge), below: Math.min(below, middle + HELD) };
}
function inversionArt(paper: Paper, lids: readonly Lid[], lid: Lid, n: number): string {
  const { id, hi, floor, airs, step, start, end } = paper;
  if (lid.lo.every(z => z > hi)) return '';
  const cuts = cutsOf(paper, lid);
  const [first, last] = [cuts[0]!, cuts.at(-1)!];
  const before = lids.find(other => turnsInto(other, lid, step));
  const after = lids.find(other => turnsInto(lid, other, step));
  const isFirst = lid.hours[0] === airs[0]!.hour.hour;
  const isLast = lid.hours.at(-1) === airs.at(-1)!.hour.hour;
  /* cold air collects from the ground upwards */
  const foot = isOnGround(lid) ? { ...first, edge: floor } : first;
  const line: readonly Cut[] = [
    isFirst
      ? { ...first, x: start(lid) }
      : endOf(before ? first : foot, start(lid), before && cutsOf(paper, before).at(-1)),
    ...cuts,
    isLast ? { ...last, x: end(lid) } : endOf(last, end(lid), after && cutsOf(paper, after)[0])
  ];
  const curve = (key: 'edge' | 'above' | 'below') => line.map((cut): Pt => [cut.x, cut[key]]);
  return inversion(`${id}i${n}`, {
    edge: curve('edge'),
    above: curve('above'),
    below: curve('below'),
    strength: Math.max(...lid.layers.map(({ strength }) => strength)),
    onGround: isOnGround(lid)
  });
}
export function inversions(paper: Paper): string {
  const lids = paper.all('inversion');
  return lids.map((lid, n) => inversionArt(paper, lids, lid, n)).join('');
}
