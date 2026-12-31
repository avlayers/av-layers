/** Wind on a plate: an arrow, the speed and the gusts. */
import { isWarning, type Format, type Verdict } from '@av/pilot';
import { NO_GUSTS, type Wind } from '@av/air';
import { shapes } from '@av/sky';

const ARROW = 15;
/** Null is not known, undefined has no text. */
function gustText(format: Format, gust: number | null | undefined): string | undefined {
  if (gust === undefined) return undefined;
  return gust === null ? NO_GUSTS : format.gust(gust);
}
interface Blowing {
  readonly wind: Wind;
  readonly verdict: Verdict;
  /** Null if it is not known. Most heights have none. */
  readonly gust?: number | null | undefined;
}
/** Beside `x`: on the right with side 1, on the left with side -1. */
export function windChip(
  format: Format,
  x: number,
  y: number,
  side: 1 | -1,
  { wind, verdict: judged, gust }: Blowing
): string {
  const verdict = isWarning(judged) ? judged : null;
  const speed = format.wind(wind.speed);
  const look = { verdict, small: gustText(format, gust), lead: ARROW };
  const left = side > 0 ? x + 6 : x - 6 - shapes.plateWidth(speed, look);
  return (
    shapes.plate(left, y + 5, speed, look) +
    shapes.arrow(left + shapes.ROOM + 5, y, wind, 0.72, { verdict, on: verdict && 'plate' })
  );
}
