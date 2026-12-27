/** Lift below the line of its tops, over the hours of a day or along a route: the climb rate by height in bands of colour. */
import { liftStep, scales } from '@av/tokens';
import { climbIn, type Mixed } from '../climb.ts';
import { area } from '../contour.ts';
import { mix } from '../math.ts';
import { clipShape, group, path } from '../svg.ts';

/** The mixed air at a position in the picture, null where nothing climbs. */
export interface LiftColumn {
  readonly x: number;
  readonly mixed: Mixed | null;
}
interface LiftFrame {
  readonly id: string;
  /** Lowest and highest height with lift, m, and the number of rows between them. */
  readonly lo: number;
  readonly hi: number;
  readonly rows: number;
  readonly y: (height: number) => number;
}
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
        from
      );
      return d && path('climb-band', d, { lift: liftStep(from) });
    })
    .join('');
}
/** `tops` is the path of the top of the lift, and `closing` leads from its end back to its start. */
export function paintLift(columns: readonly LiftColumn[], tops: string, closing: string, frame: LiftFrame): string {
  const outline = `${tops}${closing}Z`;
  return (
    clipShape(frame.id, path('', outline)) +
    path('climb-band', outline, { lift: '1' }) +
    group('', bands(columns, frame), { clip: frame.id })
  );
}
