/** Wind on a plate: an arrow, the speed and the gusts. */
import { isWarning, windVerdict } from '@av/pilot';
import { shapes, type Wind } from '@av/sky';
import { format } from '../core/format.ts';
import { limitsNow } from '../core/limits.ts';

const ARROW = 15;
/** Beside `x`: on the right with side 1, on the left with side -1. */
export function windChip(x: number, y: number, side: 1 | -1, wind: Wind, gust: number | null = null): string {
  const judged = windVerdict(limitsNow(), wind.speed, gust);
  const verdict = isWarning(judged) ? judged : null;
  const speed = format().wind(wind.speed);
  const look = { verdict, small: gust === null ? undefined : format().wind(gust), lead: ARROW };
  const left = side > 0 ? x + 6 : x - 6 - shapes.plateWidth(speed, look);
  return (
    shapes.plate(left, y + 5, speed, look) +
    shapes.arrow(left + shapes.ROOM + 5, y, wind, 0.72, { verdict, on: verdict && 'plate' })
  );
}
