/** Temperature and humidity: lines of equal temperature, and humid air. */
import { area } from '../../contour.ts';
import { mix } from '../../math.ts';
import { airAt } from '../../read/index.ts';
import { dots, path, words } from '../../svg.ts';
import type { Paper } from './paper.ts';

const ROWS = 32;
/** From this relative humidity on air is humid, 0 to 1. */
const HUMID = 0.8;
/** The areas end this far outside of the sheet, so their edges do not show, px. */
const OUT = 6;
type Value = 'temp' | 'rh';
/** The area in which a value of the air reaches a level. */
function reaching({ airs, lo, hi, at, y, left, right, top, floor }: Paper, value: Value, level: number): string {
  const height = (row: number): number => mix(lo, hi, (row - 1) / (ROWS - 3));
  const columns = [
    { x: left - OUT, hour: airs[0].hour },
    ...airs.map(({ hour }) => ({ x: at(hour.hour), hour })),
    { x: right + OUT, hour: airs.at(-1)!.hour }
  ];
  const rowAt = (row: number): number => {
    if (row === 0) return floor + OUT;
    return row === ROWS - 1 ? top - OUT : y(height(row));
  };
  return area(
    (column, row) => airAt(columns[column].hour, Math.min(hi, Math.max(lo, height(row))))?.[value] ?? NaN,
    columns.length,
    ROWS,
    column => columns[column].x,
    rowAt,
    level
  );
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
export function isotherms(paper: Paper): string {
  const { big, isotherms: lines = [], airs, left, right, place, y } = paper;
  if (!big || airs.length < 2) return '';
  const used: number[] = [];
  return lines
    .map(({ level, text }) => {
      const d = reaching(paper, 'temp', level);
      const height = d && right - left >= LABEL.sheet ? heightOf(paper, level) : null;
      if (height === null || height < place.launch) return d && path('isotherm', d);
      const at = y(height) + 4;
      const isFree = used.every(other => Math.abs(other - at) >= LABEL.apart);
      if (isFree) used.push(at);
      const label = isFree ? words('axis-number', left + LABEL.left, at, text, { size: 'xs', anchor: 'middle' }) : '';
      return path('isotherm', d) + label;
    })
    .join('');
}
