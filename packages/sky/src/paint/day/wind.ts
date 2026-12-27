/** Wind barbs at chosen hours or places, and heights, in the colours of their verdicts. */
import type { Day } from '../../day/index.ts';
import type { Place } from '../../hour.ts';
import { windAt, type Air } from '../../read/index.ts';
import { barb } from '../../shapes/index.ts';
import { verdictOf } from '../../strain.ts';
import type { Column, Frame } from './paper.ts';

interface Rows {
  readonly heights: readonly number[];
  /** What half a feather of a barb stands for, m/s. */
  readonly half: number;
  /** Whether nothing else is at a place of the picture, px. */
  readonly hasRoom?: (x: number, y: number) => boolean;
}
type Scale = Pick<Frame, 'y' | 'strain'>;
/** The wind over places in a row, on the southern half of the world with the feathers on the other side. */
export function paintWinds(
  columns: readonly Column[],
  { y, strain }: Scale,
  { heights, half, hasRoom = () => true }: Rows,
  south = false
): string {
  const mark = (x: number, air: Air, z: number): string => {
    const wind = windAt(air.hour, z);
    if (!wind || z < air.hour.ground - 50 || !hasRoom(x, y(z))) return '';
    const verdict = verdictOf(strain(wind.speed));
    return barb(x, y(z), wind, { half, halo: true, verdict: verdict !== 'ok' && verdict, south });
  };
  return columns.map(({ x, air }) => (air ? heights.map(z => mark(x, air, z)).join('') : '')).join('');
}

interface WindMarks extends Rows {
  readonly hours: readonly number[];
}
export function paintWind(
  { airs }: Day,
  { lat }: Place,
  { x, ...scale }: Scale & Pick<Frame, 'x'>,
  { hours, ...rows }: WindMarks
): string {
  if (!airs.length) return '';
  const away = (air: Air, t: number) => Math.abs(air.hour.hour - t);
  const columns = hours.map((t): Column => {
    const air = airs.reduce((best, one) => (away(one, t) < away(best, t) ? one : best));
    return { x: x(t), air };
  });
  return paintWinds(columns, scale, rows, lat < 0);
}
