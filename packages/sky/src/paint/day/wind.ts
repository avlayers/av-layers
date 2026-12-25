/** Wind over the pilot's limits as hatched areas, aloft and in the valley, and wind marks at chosen hours and heights. */
import { area } from '../../contour.ts';
import type { Day } from '../../day/index.ts';
import type { Place } from '../../hour.ts';
import { clamp, mix } from '../../math.ts';
import { windAt, type Air } from '../../read/index.ts';
import { flag, through, windMark, type Pt } from '../../shapes/index.ts';
import { verdictOf } from '../../strain.ts';
import { hatching, path } from '../../svg.ts';
import type { Frame, Paper } from './paper.ts';

const TILT = 125;
/** Strain from which an area is hatched. */
const LEVELS = [
  { level: 1, verdict: 'care' },
  { level: 2, verdict: 'no' }
] as const;
/** An area hatched in the colour of a verdict. */
const over = (id: string, d: string, gap: number, verdict: 'care' | 'no'): string =>
  hatching(id, gap, TILT, { verdict }) + path('over-limit', d, { fill: id, verdict });

export function strong({ airs, strain, small, lo, hi, x, y, left, right, top, floor, id }: Paper): string {
  const rows = small ? 14 : 24;
  const columns = airs.length * 2 - 1;
  const height = (row: number) => mix(lo + 20, hi, row / (rows - 1));
  const strains = airs.map(({ hour }) =>
    Array.from({ length: rows }, (_, row) => {
      const wind = windAt(hour, Math.max(height(row), hour.ground + 10));
      return wind ? strain(height(row), wind.speed) : NaN;
    })
  );
  /* one more column between every two hours, with their mean */
  const around = (column: number) => [column >> 1, Math.min(airs.length - 1, (column + 1) >> 1)] as const;
  const value = (column: number, row: number): number => {
    const [a, b] = around(column);
    return (strains[a][row] + strains[b][row]) / 2;
  };
  const columnAt = (column: number): number => {
    if (column === 0) return left - 9;
    if (column === columns - 1) return right + 9;
    const [a, b] = around(column);
    return clamp(x(mix(airs[a].hour.hour, airs[b].hour.hour, 0.5)), left, right);
  };
  const rowAt = (row: number): number => {
    if (row === rows - 1) return top - 2;
    return row === 0 ? floor + 2 : y(height(row));
  };
  return LEVELS.map(({ level, verdict }) => {
    const d = area(value, columns, rows, columnAt, rowAt, level);
    return d && over(`${id}${verdict}`, d, small ? 5 : 7, verdict);
  }).join('');
}

interface Hump {
  readonly tops: readonly Pt[];
  readonly worst: number;
}
/** Hours with too much wind on the landing field, neighbours joined. */
function humpsOf({ valley = [], airs, place, strain, at, floor, small }: Paper): readonly Hump[] {
  const landing = place.landing ?? place.launch;
  const humps: { tops: Pt[]; worst: number }[] = [];
  let isOpen = false;
  valley.forEach((speed, i) => {
    const hour = airs[i]?.hour.hour;
    const strained = speed === null || hour === undefined ? 0 : strain(landing, speed);
    const isOver = verdictOf(strained) !== 'ok';
    if (isOver) {
      if (!isOpen) humps.push({ tops: [], worst: 0 });
      const hump = humps.at(-1)!;
      const share = clamp((strained - 1) / 2, 0.12, 1);
      hump.tops.push([at(hour!), floor - (small ? 5 + 9 * share : 20 + 34 * share)]);
      hump.worst = Math.max(hump.worst, strained);
    }
    isOpen = isOver;
  });
  return humps;
}
/** Too much wind on the landing field, as a hump on the floor with a flag. */
export function valleyWind(paper: Paper): string {
  const { id, hourWide, step, floor, small } = paper;
  const half = (hourWide * step) / 2;
  return humpsOf(paper)
    .map(({ tops, worst }, n) => {
      const [first, last] = [tops[0][0], tops.at(-1)![0]];
      const d = `${through([[first - half, floor], ...tops, [last + half, floor]])}Z`;
      const verdict = verdictOf(worst);
      if (verdict === 'ok') return '';
      const hump = path('valley-wind', d, { verdict }) + over(`${id}v${n}`, d, small ? 5 : 7, verdict);
      return small ? hump : hump + flag((first + last) / 2 - 5, floor - 2, { verdict: 'care' });
    })
    .join('');
}

interface WindMarks {
  readonly hours: readonly number[];
  readonly heights: readonly number[];
  readonly style: 'barb' | 'arrow';
}
/** Climbs from which the hill of lift is dark, m/s. */
const DARK_HILL = 2.6;
export function paintWind({ airs }: Day, place: Place, { x, y, strain }: Frame, marks: WindMarks): string {
  const { hours, heights, style } = marks;
  const mark = ({ hour, lift }: Air, t: number, z: number): string => {
    const wind = windAt(hour, z);
    if (!wind || z < hour.ground - 50) return '';
    const verdict = verdictOf(strain(z, wind.speed));
    const isOver = verdict !== 'ok';
    const climb = lift && z < lift.top - 60 ? lift.climb : 0;
    const look = { halo: isOver, verdict: isOver && verdict, on: climb > DARK_HILL && 'hill' };
    return windMark(style, x(t), y(z), wind, { ...look, south: place.lat < 0 });
  };
  if (!airs.length) return '';
  const away = (air: Air, t: number) => Math.abs(air.hour.hour - t);
  return hours
    .map(t => {
      const air = airs.reduce((best, one) => (away(one, t) < away(best, t) ? one : best));
      return heights.map(z => mark(air, t, z)).join('');
    })
    .join('');
}
