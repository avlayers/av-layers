/** Wind: striped where it is over the pilot's limits, high up, in the valley or in between, and as marks on a grid. */
import { area } from '../../contour.ts';
import type { Day } from '../../day/index.ts';
import type { Place } from '../../hour.ts';
import { INK } from '../../ink.ts';
import { clamp, f, mix } from '../../math.ts';
import { windAt, type Air } from '../../read/index.ts';
import { RULES as R } from '../../rules.ts';
import { arrow, barb, through, type Pt } from '../../shapes/index.ts';
import { strain, type Limits } from '../../strain.ts';
import type { Frame, Paper } from './paper.ts';

/** Wind at a height beside its limit: down at the landing field it is another one than on launch. */
function strainAt({ landing, launch }: Place, { wind, land, most }: Limits, z: number, speed: number): number {
  const isLow = landing !== null && z < landing + 300 && z < launch - 80;
  return isLow ? strain(speed, land) : strain(speed, wind, most);
}

const stripes = (id: string, size: number, ink: string, width: number, opacity: number, ground = ''): string =>
  `<defs><pattern id="${id}" width="${size}" height="${size}" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">${ground}<path d="M0 0H9" stroke="${ink}" stroke-width="${width}" stroke-opacity="${opacity}"/></pattern></defs>`;
const OVER = [
  { level: R.over, name: 'c', ink: INK.care, width: 0.9, opacity: 0.42 },
  { level: R.farOver, name: 'n', ink: INK.no, width: 1.2, opacity: 0.55 }
] as const;

/** The areas where wind is over the limit, and far over it. */
export function strong({ airs, place, limits, small, lo, hi, x, y, left, right, top, floor, id }: Paper): string {
  const rows = small ? 14 : 24;
  const columns = airs.length * 2 - 1;
  const height = (row: number) => mix(lo + 20, hi, row / (rows - 1));
  /* wind beside its limit, by hour and height; null where nobody knows */
  const strains = airs.map(({ hour }) =>
    Array.from({ length: rows }, (_, row) => {
      const wind = windAt(hour, Math.max(height(row), hour.ground + 10));
      return wind && strainAt(place, limits, height(row), wind.speed);
    })
  );
  /* one more column between every two hours, with their mean */
  const around = (column: number) => [column >> 1, Math.min(airs.length - 1, (column + 1) >> 1)] as const;
  const value = (column: number, row: number): number => {
    const [a, b] = around(column);
    const [before, after] = [strains[a][row], strains[b][row]];
    return before === null || after === null ? NaN : (before + after) / 2;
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
  return OVER.map(({ level, name, ink, width, opacity }) => {
    const d = area(value, columns, rows, columnAt, rowAt, level);
    if (!d) return '';
    return `${stripes(id + name, small ? 5 : 7, ink, width, opacity)}<path d="${d}" fill="url(#${id}${name})" stroke="${ink}" stroke-width="${small ? 1.1 : 1.7}" stroke-linejoin="round"/>`;
  }).join('');
}

/** One stretch of too much valley wind: a bank on the floor with a landing flag on it. */
function bank({ id, hourWide, step, floor, small }: Paper, tops: readonly Pt[], n: number): string {
  const first = tops[0][0];
  const last = tops.at(-1)![0];
  const half = hourWide * step * 0.5;
  const far = tops.some(([, y]) => floor - y > (small ? 9 : 34));
  const ink = far ? INK.no : INK.care;
  const name = `${id}v${n}`;
  const pale = `<rect width="9" height="9" fill="${INK.carePale}" fill-opacity=".82"/>`;
  const d = through([[first - half, floor], ...tops, [last + half, floor]]);
  const flag = small
    ? ''
    : `<path d="M${f((first + last) / 2 - 5)} ${f(floor - 3)}v-15l11 3.5-11 4.5" fill="${INK.careFill}" stroke="${INK.deep}" stroke-width="1.8" stroke-linejoin="round"/>`;
  return `${stripes(name, small ? 5 : 7, ink, 1.1, 0.5, pale)}<path d="${d}Z" fill="url(#${name})" stroke="${ink}" stroke-width="${small ? 1.1 : 1.7}"/>${flag}`;
}
/** The valley wind sits on the floor, as high as it is too strong. */
export function valleyWind(paper: Paper): string {
  const { valley = [], limits, airs, at, floor, small } = paper;
  const banks: Pt[][] = [[]];
  valley.forEach((speed, i) => {
    const hour = airs[i]?.hour.hour;
    if (speed === null || hour === undefined || speed <= limits.land * R.over) {
      banks.push([]);
      return;
    }
    const over = clamp((speed / limits.land - 1) * 1.6, 0.12, 1);
    banks.at(-1)!.push([at(hour), floor - (small ? 5 + 9 * over : 20 + 34 * over)]);
  });
  return banks
    .filter(tops => tops.length)
    .map((tops, n) => bank(paper, tops, n))
    .join('');
}

interface WindMarks {
  readonly hours: readonly number[];
  readonly heights: readonly number[];
  readonly style: 'barb' | 'arrow';
  /** m/s to the pilot's unit. */
  readonly unit: (ms: number) => number;
  readonly skip?: (hour: number) => boolean;
}
function warning(strained: number): string | null {
  if (strained > R.farOver) return INK.no;
  return strained > R.over ? INK.careDark : null;
}
/** Wind marks on a grid of hours and heights, coloured only where they pass a limit. */
export function paintWind({ airs }: Day, place: Place, { x, y, limits }: Frame, marks: WindMarks): string {
  const { hours, heights, style, unit, skip = () => false } = marks;
  const mark = ({ hour, lift }: Air, t: number, z: number): string => {
    const wind = windAt(hour, z);
    if (!wind || z < hour.ground - 50) return '';
    const over = warning(strainAt(place, limits, z, wind.speed));
    /* on the hill of lift a mark stands out more, and turns white where the hill is dark */
    const climb = lift && z < lift.top - 60 ? lift.climb : 0;
    const quiet = climb > 1.2 ? 0.9 : 0.6;
    const ink = over ?? (climb > 2.6 ? INK.white : INK.ink);
    const halo = over ? INK.white : undefined;
    const art =
      style === 'barb'
        ? barb(x(t), y(z), wind.from, unit(wind.speed), ink, { halo, south: place.lat < 0 })
        : arrow(x(t), y(z), wind, ink, 0.92, halo);
    return `<g opacity="${over ? 1 : quiet}">${art}</g>`;
  };
  if (!airs.length) return '';
  const away = (air: Air, t: number) => Math.abs(air.hour.hour - t);
  return hours
    .filter(t => !skip(t))
    .map(t => {
      const air = airs.reduce((best, one) => (away(one, t) < away(best, t) ? one : best));
      return heights.map(z => mark(air, t, z)).join('');
    })
    .join('');
}
