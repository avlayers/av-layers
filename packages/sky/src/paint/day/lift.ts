/** Lift: the climb rate by height in bands of colour, the top of the lift as a line with a dot for each hour, and arrows. */
import { liftStep, scales } from '@av/tokens';
import { climbIn, dryTopOf, type Mixed } from '../../climb.ts';
import { area } from '../../contour.ts';
import type { Feature } from '../../day/index.ts';
import { f, mix, smoothstep } from '../../math.ts';
import type { Air } from '../../read/index.ts';
import { drawnShare } from '../../rules.ts';
import { climbArrows, through, type Pt } from '../../shapes/index.ts';
import { circle, clipShape, group, path } from '../../svg.ts';
import type { Paper } from './paper.ts';

/** Columns between two hours, and rows, of the grid that finds the bands. */
const COLUMNS = { days: 2, card: 3, full: 4 } as const;
const ROWS = { days: 24, card: 24, full: 40 } as const;

/** Between two hours, without a bend at either. */
function mixedBetween(a: Mixed, b: Mixed, share: number): Mixed {
  const eased = smoothstep(0, 1, share);
  const between = (from: number, to: number): number => mix(from, to, (share + eased) / 2);
  return {
    foot: between(a.foot, b.foot),
    depth: between(a.depth, b.depth),
    velocity: between(a.velocity, b.velocity)
  };
}
/** Air at the start and the end of the lift, in which nothing climbs yet. */
const still = (mixed: Mixed): Mixed => ({ ...mixed, velocity: 0 });
interface Column {
  readonly x: number;
  readonly mixed: Mixed;
}
/** The mixed air from the start of a feature to its end. */
function columnsOf({ start, end, at, detail }: Paper, feature: Feature<'lift'>): readonly Column[] {
  const { hours, layers } = feature;
  const known = hours.map((hour, i): Column => ({ x: at(hour), mixed: layers[i].mixed }));
  const knots = [
    { x: start(feature), mixed: still(known[0].mixed) },
    ...known,
    { x: end(feature), mixed: still(known.at(-1)!.mixed) }
  ];
  const parts = COLUMNS[detail];
  return knots.flatMap((from, i) => {
    const to = knots[i + 1];
    if (!to) return [from];
    return Array.from({ length: parts }, (_, k) => ({
      x: mix(from.x, to.x, k / parts),
      mixed: mixedBetween(from.mixed, to.mixed, k / parts)
    }));
  });
}
/** The areas with at least the climb rate of each step above the first one. */
function bands(paper: Paper, feature: Feature<'lift'>): string {
  const { lo, hi, y, detail } = paper;
  const columns = columnsOf(paper, feature);
  const rows = ROWS[detail];
  const top = Math.min(hi, Math.max(...feature.hi));
  const height = (row: number): number => mix(lo, top + (top - lo) / rows, row / (rows - 1));
  const climb = (column: number, row: number): number => climbIn(columns[column].mixed, height(row));
  return scales.climb.steps
    .slice(1)
    .map(from => {
      const d = area(
        climb,
        columns.length,
        rows,
        column => columns[column].x,
        row => y(height(row)),
        from
      );
      return d && path('climb-band', d, { lift: liftStep(from) });
    })
    .join('');
}

/** The top of the lift through the hours. It is lower where little rises, so the line has no steps. */
const topsOf = ({ y, at }: Paper, feature: Feature): readonly Pt[] =>
  feature.hours.map((hour, i): Pt => [at(hour), y(mix(feature.lo[i], feature.hi[i], drawnShare(feature.values[i])))]);
/** An arrow at the edge of the sheet where the top of the lift is above it. */
function beyond({ at, hi, big }: Paper, feature: Feature): string {
  const peak = feature.hi.indexOf(Math.max(...feature.hi));
  return big && feature.hi[peak] > hi ? path('beyond', `M${f(at(feature.hours[peak]) - 7)} 12l7 -7 7 7`) : '';
}
function hill(paper: Paper, feature: Feature<'lift'>, id: string): string {
  const { start, end, y, small } = paper;
  const { lo } = feature;
  const outline = through([[start(feature), y(lo[0])], ...topsOf(paper, feature), [end(feature), y(lo.at(-1)!)]]);
  return (
    clipShape(id, path('', `${outline}Z`)) +
    path('climb-band', `${outline}Z`, { lift: '1' }) +
    group('', bands(paper, feature), { clip: id }) +
    (small ? '' : path('lift-edge', outline)) +
    beyond(paper, feature)
  );
}
export const lift = (paper: Paper): string =>
  paper
    .all('lift')
    .map((feature, n) => hill(paper, feature, `${paper.id}l${n}`))
    .join('');

/** A dashed line through the hours that have a height, and are neighbours. */
function guide({ airs, at, y }: Paper, name: string, heightOf: (air: Air) => number | null): string {
  let d = '';
  let isOpen = false;
  for (const air of airs) {
    const z = heightOf(air);
    if (z !== null) d += `${isOpen ? 'L' : 'M'}${f(at(air.hour.hour))} ${f(y(z))}`;
    isOpen = z !== null;
  }
  return d && path(name, d);
}
/** Least distance of a line from the top of the lift, m. */
const APART = 60;
/** A height of the mixed air, where it is above the top of the lift. */
const above =
  (heightOf: (mixed: Mixed) => number) =>
  ({ lift: own }: Air): number | null => {
    if (!own) return null;
    const z = heightOf(own.mixed);
    return z > own.top + APART ? z : null;
  };
/** The height at which thermals condense, where a glider would stop climbing without clouds, and the top of the thermals. */
export const guides = (paper: Paper): string =>
  paper.big
    ? guide(paper, 'condensation', ({ hour }) => hour.lift.base) +
      guide(paper, 'dry-top', above(dryTopOf)) +
      guide(
        paper,
        'mixed-top',
        above(({ foot, depth }) => foot + depth)
      )
    : '';

/** A dot on the top of the lift for every hour. */
export const tops = (paper: Paper): string =>
  paper.big
    ? paper
        .all('lift')
        .flatMap(feature => topsOf(paper, feature))
        .map(([x, y]) => circle('lift-top', x, y, 2.6))
        .join('')
    : '';

/** Broken arrows in thermals that the wind tears. */
export function torn({ all, big, x, y, hourWide, left, right, floor }: Paper): string {
  if (!big) return '';
  const every = Math.max(1, Math.round(84 / hourWide));
  return all('lift')
    .flatMap(({ hours, layers }) =>
      layers.map(({ climb, top, torn: isTorn }, i) => {
        const at = x(hours[i]);
        if (!isTorn || i % every !== every >> 1 || at < left + 8 || at > right - 8) return '';
        return climbArrows(at, Math.max(16, y(top) + 19), floor, climb, true);
      })
    )
    .join('');
}
