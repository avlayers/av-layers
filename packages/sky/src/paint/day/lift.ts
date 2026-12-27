/** Lift through a day: its bands, its top as a line with a dot for each hour, and arrows. */
import { dryTopOf, type Mixed } from '../../climb.ts';
import type { Feature } from '../../day/index.ts';
import { f, mix, smoothstep } from '../../math.ts';
import type { Air } from '../../read/index.ts';
import { climbArrows, through, type Pt } from '../../shapes/index.ts';
import { circle, path } from '../../svg.ts';
import { paintLift, type LiftColumn } from '../lift.ts';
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
/** The mixed air from the start of a feature to its end. */
function columnsOf({ start, end, at, detail }: Paper, feature: Feature<'lift'>): readonly LiftColumn[] {
  const { hours, layers } = feature;
  const known = hours.map((hour, i) => ({ x: at(hour), mixed: layers[i].mixed }));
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

/** The top of the lift through the hours. */
const topsOf = ({ y, at }: Paper, feature: Feature): readonly Pt[] =>
  feature.hours.map((hour, i): Pt => [at(hour), y(feature.hi[i])]);
/** An arrow at the edge of the sheet where the top of the lift is above it. */
function beyond({ at, hi, big }: Paper, feature: Feature): string {
  const peak = feature.hi.indexOf(Math.max(...feature.hi));
  return big && feature.hi[peak] > hi ? path('beyond', `M${f(at(feature.hours[peak]) - 7)} 12l7 -7 7 7`) : '';
}
function hill(paper: Paper, feature: Feature<'lift'>, id: string): string {
  const { start, end, y, lo, small } = paper;
  const { lo: foot, hi } = feature;
  const outline = through([[start(feature), y(foot[0])], ...topsOf(paper, feature), [end(feature), y(foot.at(-1)!)]]);
  const rows = ROWS[paper.detail];
  const top = Math.min(paper.hi, Math.max(...hi));
  return (
    paintLift(columnsOf(paper, feature), outline, { id, lo, hi: top + (top - lo) / rows, rows, y }) +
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
const over = (z: number, least: number): number | null => (z > least + APART ? z : null);
/** Where a glider would stop climbing without clouds. */
const dryTop = ({ lift: own }: Air): number | null => own && over(dryTopOf(own.mixed), own.top);
/** The top of the thermals, also in hours in which they are too weak to climb. A cumulus shows it itself. */
function thermalTop({ hour, lift: own, thermalCloud }: Air): number | null {
  if (thermalCloud) return null;
  const z = hour.lift.thermals ?? (own && own.mixed.foot + own.mixed.depth);
  return z === null ? null : over(z, own?.top ?? hour.ground);
}
/** The height at which thermals condense, and the tops above the one of the lift. */
export const guides = (paper: Paper): string =>
  paper.big
    ? guide(paper, 'condensation', ({ hour }) => hour.lift.base) +
      guide(paper, 'dry-top', dryTop) +
      guide(paper, 'mixed-top', thermalTop)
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
