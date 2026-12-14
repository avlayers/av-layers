import { zoneDateKey, type PinnedBuild, type PointHourStars } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import { localTimeFromMs } from '../timeline/day-scale';
import type { PointHour } from './point-session';

/** The strip's local hours: 06 to 21, one cell each. */
export const STRIP_FIRST_HOUR = 6, STRIP_HOURS = 16;
/** Stars from which an hour joins a bracketed window. */
const WINDOW_STARS = 3;

interface StripCell { readonly id: string | null; readonly stars: PointHourStars }
interface DayStrip {
  readonly cells: readonly StripCell[];
  /** Frame selected when tapping each cell: its own frame, or a scheduled coarse neighbour within half its step. */
  readonly picks: readonly (string | null)[];
  /** The selected hour's cell, or -1 outside the strip. */
  readonly selected: number;
  /** Where a key step starts: the selected cell, or just before the first or after the last cell at night. */
  readonly from: number;
  /** Runs of cells at `WINDOW_STARS` or more, as [first, last] cell indices. */
  readonly windows: readonly (readonly [number, number])[];
}

/** The selected hour's local day as strip cells: each local hour's first loaded frame and its stars. */
export function dayStrip(hours: readonly PointHour[], selectedMs: number, timeZone: string): DayStrip {
  const day = zoneDateKey(selectedMs, timeZone), cells: StripCell[] = Array.from({ length: STRIP_HOURS }, () => ({ id: null, stars: null }));
  const steps = new Array<number>(STRIP_HOURS).fill(1);
  for (const hour of hours) {
    const local = localTimeFromMs(hour.validMs, timeZone), index = local && local.day === day ? local.hour - STRIP_FIRST_HOUR : -1;
    if (index >= 0 && index < STRIP_HOURS && cells[index]!.id === null) {
      cells[index] = { id: hour.id, stars: hour.stars };
      steps[index] = Math.max(1, Math.round((hour.stepMs ?? 3_600_000) / 3_600_000));
    }
  }
  const local = localTimeFromMs(selectedMs, timeZone), at = local ? local.hour - STRIP_FIRST_HOUR : -1;
  const windows: [number, number][] = [];
  let gap = false;
  cells.forEach(({ id, stars }, i) => {
    if (typeof stars !== 'number' || stars < WINDOW_STARS) { if (id) gap = true; return; }
    const last = windows.at(-1);
    if (last && !gap && i - last[1] <= steps[i]!) last[1] = i; else windows.push([i, i]);
    gap = false;
  });
  const picks = cells.map((cell, i) => {
    if (cell.id) return cell.id;
    const prev = cells[i - 1]?.id ?? null;
    if (prev && ((steps[i - 1] ?? 1) >= 2 || (!cells[i + 1]?.id && (steps[i + 2] ?? 1) >= 3))) return prev;
    return (steps[i + 1] ?? 1) >= 2 ? (cells[i + 1]?.id ?? null) : null;
  });
  const selected = at >= 0 && at < STRIP_HOURS ? at : -1;
  return { cells, picks, selected, from: selected >= 0 ? selected : at >= STRIP_HOURS ? STRIP_HOURS : -1, windows };
}

/** The hours the map can select: a point's outlook hours past the map's last frame leave the strip. */
export function mapHours(hours: readonly PointHour[], build: PinnedBuild | null): readonly PointHour[] {
  if (!build) return hours;
  const ids = new Set(renderedFrames(build.manifest).map(frame => frame.id));
  return hours.every(hour => ids.has(hour.id)) ? hours : hours.filter(hour => ids.has(hour.id));
}
