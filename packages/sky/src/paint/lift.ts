/** Lift below the line of its tops, over the hours of a day or along a route: the climb rate by height in bands of colour. */
import { liftStep, scales } from '@av/tokens';
import { climbIn, type Mixed } from '../climb.ts';
import { area } from '../contour.ts';
import { f, mix } from '../math.ts';
import { clipShape, group, path } from '../svg.ts';

/** The mixed air at a position in the picture, null where nothing climbs. */
export interface LiftColumn {
  readonly x: number;
  readonly mixed: Mixed | null;
}
interface LiftFrame {
  readonly id: string;
  /** The ground of the picture and the greatest height with lift, m, and the number of rows between them. */
  readonly lo: number;
  readonly hi: number;
  readonly rows: number;
  readonly y: (height: number) => number;
}
/** A climb has the colour of its number, which is rounded to tenths, m/s. */
const ROUNDED = 0.05;
/** The areas with at least the climb rate of each step above the first one. */
function bands(columns: readonly LiftColumn[], { lo, hi, rows, y }: LiftFrame): string {
  const height = (row: number): number => mix(lo, hi, row / (rows - 1));
  const climb = (column: number, row: number): number => {
    const { mixed } = columns[column];
    return mixed ? climbIn(mixed, height(row)) : NaN;
  };
  return scales.climb.steps
    .slice(1)
    .map(from => {
      const d = area(
        climb,
        columns.length,
        rows,
        column => columns[column].x,
        row => y(height(row)),
        from - ROUNDED
      );
      return d && path('climb-band', d, { lift: liftStep(from) });
    })
    .join('');
}
/**
 * `tops` is the path of the top of the lift, from the first column to the last. The climb rate is known down to the foot of the mixed air. Below
 * it, as in a valley that is deeper than the one of the forecast, thermals have the lowest colour.
 */
export function paintLift(columns: readonly LiftColumn[], tops: string, frame: LiftFrame): string {
  const { id, lo, y } = frame;
  const foot = columns.map(({ x, mixed }) => `L${f(x)} ${f(y(Math.max(lo, mixed?.foot ?? lo)))}`).reverse();
  const known = `${tops}${foot.join('')}Z`;
  const all = `${tops}V${f(y(lo))}H${f(columns[0].x)}Z`;
  return (
    clipShape(id, path('', known)) +
    path('climb-band', all, { lift: '1' }) +
    group('', bands(columns, frame), { clip: id })
  );
}
