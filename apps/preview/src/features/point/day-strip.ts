import { zoneDateKey, type PointHourStars } from '@av/client';
import { localTimeFromMs } from '../timeline/day-scale';
import type { PointHour } from './point-session';

/** The strip's local hours: 06 to 21, one cell each. */
export const STRIP_FIRST_HOUR = 6, STRIP_HOURS = 16;
/** Stars from which an hour joins a bracketed window. */
const WINDOW_STARS = 3;

interface StripCell { readonly id: string | null; readonly stars: PointHourStars }
interface DayStrip {
  readonly cells: readonly StripCell[];
  /** The selected hour's cell, or -1 outside the strip. */
  readonly selected: number;
  /** Runs of cells at `WINDOW_STARS` or more, as [first, last] cell indices. */
  readonly windows: readonly (readonly [number, number])[];
}

/** The selected hour's local day as strip cells: each local hour's first loaded frame and its stars. */
export function dayStrip(hours: readonly PointHour[], selectedMs: number, timeZone: string): DayStrip {
  const day = zoneDateKey(selectedMs, timeZone), cells: StripCell[] = Array.from({ length: STRIP_HOURS }, () => ({ id: null, stars: null }));
  for (const hour of hours) {
    const local = localTimeFromMs(hour.validMs, timeZone), index = local && local.day === day ? local.hour - STRIP_FIRST_HOUR : -1;
    if (index >= 0 && index < STRIP_HOURS && cells[index]!.id === null) cells[index] = { id: hour.id, stars: hour.stars };
  }
  const local = localTimeFromMs(selectedMs, timeZone), at = local ? local.hour - STRIP_FIRST_HOUR : -1;
  const windows: [number, number][] = [];
  cells.forEach(({ stars }, i) => {
    if (typeof stars !== 'number' || stars < WINDOW_STARS) return;
    const last = windows.at(-1);
    if (last && last[1] === i - 1) last[1] = i; else windows.push([i, i]);
  });
  return { cells, selected: at >= 0 && at < STRIP_HOURS ? at : -1, windows };
}
