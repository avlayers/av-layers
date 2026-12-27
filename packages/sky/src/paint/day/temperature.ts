/** Temperature and humidity: lines of equal temperature, and humid air. */
import { perObject } from '../../cache.ts';
import { area } from '../../contour.ts';
import { clamp, mix } from '../../math.ts';
import { airAt } from '../../read/index.ts';
import { dots, path, words } from '../../svg.ts';
import type { Paper } from './paper.ts';

const ROWS = 32;
/** From this relative humidity on air is humid, 0 to 1. */
const HUMID = 0.8;
/** The areas end this far outside of the sheet, so their edges do not show, px. */
const OUT = 6;
type Value = 'temp' | 'rh';
const heightIn = ({ lo, hi }: Paper, row: number): number => mix(lo, hi, (row - 1) / (ROWS - 3));
/** The air on a grid over the sheet, from the first hour to the last one and from the ground up. */
const gridOf = perObject((paper: Paper) =>
  paper.airs.map(({ hour }) =>
    Array.from({ length: ROWS }, (_, row) => airAt(hour, Math.min(paper.hi, Math.max(paper.lo, heightIn(paper, row)))))
  )
);
/** The area in which a value of the air reaches a level. */
function reaching(paper: Paper, value: Value, level: number): string {
  const { airs, at, y, left, right, top, floor } = paper;
  const grid = gridOf(paper);
  /* the first and the last hour continue to the edges */
  const last = airs.length + 1;
  const hourAt = (column: number): number => clamp(column - 1, 0, airs.length - 1);
  const columnAt = (column: number): number => {
    if (column === 0) return left - OUT;
    return column === last ? right + OUT : at(airs[hourAt(column)].hour.hour);
  };
  const rowAt = (row: number): number => {
    if (row === 0) return floor + OUT;
    return row === ROWS - 1 ? top - OUT : y(heightIn(paper, row));
  };
  const valueAt = (column: number, row: number): number => grid[hourAt(column)][row]?.[value] ?? NaN;
  return area(valueAt, last + 1, ROWS, columnAt, rowAt, level);
}
export function humid(paper: Paper): string {
  if (!paper.big) return '';
  const name = `${paper.id}u`;
  const d = reaching(paper, 'rh', HUMID);
  return d && dots(name, 5) + path('', d, { fill: name });
}

/** Place of the labels: beside the scale of heights, each this far from the next one, on a sheet of at least this width, px. */
const LABEL = { left: 13, apart: 15, sheet: 160 };
/** The greatest height with a temperature, m. Null if the air does not have it. */
function heightOf({ airs, lo, hi }: Paper, level: number): number | null {
  const [{ hour }] = airs;
  const height = (row: number): number => mix(hi, lo, row / ROWS);
  for (let row = 1; row <= ROWS; row++) {
    const [above, below] = [airAt(hour, height(row - 1))?.temp, airAt(hour, height(row))?.temp];
    if (above == null || below == null || above > level || below < level) continue;
    return mix(height(row - 1), height(row), (level - above) / (below - above || 1));
  }
  return null;
}
const hasLines = ({ big, airs }: Paper): boolean => big && airs.length > 1;
export const isotherms = (paper: Paper): string =>
  hasLines(paper)
    ? (paper.isotherms ?? [])
        .map(({ level }) => reaching(paper, 'temp', level))
        .map(d => d && path('isotherm', d))
        .join('')
    : '';
/** The temperatures of the lines. No cloud covers them. */
export function degrees(paper: Paper): string {
  const { isotherms: lines = [], left, right, place, y } = paper;
  if (!hasLines(paper) || right - left < LABEL.sheet) return '';
  const used: number[] = [];
  return lines
    .map(({ level, text }) => {
      const height = heightOf(paper, level);
      if (height === null || height < place.launch) return '';
      const at = y(height) + 4;
      if (used.some(other => Math.abs(other - at) < LABEL.apart)) return '';
      used.push(at);
      return words('axis-number', left + LABEL.left, at, text, { size: 'xs', anchor: 'middle' });
    })
    .join('');
}
