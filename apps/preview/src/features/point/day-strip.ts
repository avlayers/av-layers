import { HOUR_MS, MINUTE_MS } from '@av/contracts/time';
import { assessHour, expectedDaylight, frameStepMs, siteDay, timeZoneOffsetMinutesAt, zoneDateKey, type CautionId, type PinnedBuild, type PointHourStars, type PointSeries } from '@av/client';
import { localTimeFromMs } from '../timeline/day-scale';
import { hourMarks } from './hazard-items';
import type { PointHour } from './point-session';

/** The strip's local hours: 06 to 21, one cell each. */
const STRIP_FIRST_HOUR = 6;
export const STRIP_HOURS = 16;
const TICK_HOURS = [9, 12, 15, 18] as const;

function inStarWindow(hour: Pick<PointHour, 'stars' | 'unchecked' | 'caution'>): boolean {
  return !hour.unchecked && !hour.caution && typeof hour.stars === 'number' && hour.stars >= 3;
}

interface StripCell { readonly id: string | null; readonly stars: PointHourStars; readonly unchecked?: boolean; readonly caution?: CautionId }
interface StripTick { readonly at: number; readonly label: string }
interface DayStrip {
  readonly cells: readonly StripCell[];
  /** Frame selected when tapping each cell: its own frame, or a scheduled coarse neighbour within half its step. */
  readonly picks: readonly (string | null)[];
  /** Selectable frame ids in strip order. */
  readonly selectable: readonly string[];
  /** The selected hour's cell, or -1 outside the strip. */
  readonly selected: number;
  /** Valid numeric slider index over `selectable` (always in `[0, Math.max(0, selectable.length - 1)]`). */
  readonly sliderValue: number;
  /** Where a key step starts: the selected cell, or just before the first or after the last cell at night. */
  readonly from: number;
  /** Runs of eligible hours, as [first, last] cell indices. */
  readonly windows: readonly (readonly [number, number])[];
  /** Minute-aware local clock ticks along the strip. */
  readonly ticks: readonly StripTick[];
}

function offsetMinutesAtLocalHour(day: string, hour: number, timeZone: string): number {
  const approxMs = Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00Z`);
  if (!Number.isFinite(approxMs)) return 0;
  const guess = timeZoneOffsetMinutesAt(approxMs, timeZone);
  return timeZoneOffsetMinutesAt(approxMs - guess * MINUTE_MS, timeZone);
}

/** The selected hour's local day as strip cells: each local hour's first loaded frame and its stars. */
export function dayStrip(hours: readonly PointHour[], selectedMs: number, timeZone: string): DayStrip {
  const day = zoneDateKey(selectedMs, timeZone), cells: StripCell[] = Array.from({ length: STRIP_HOURS }, () => ({ id: null, stars: null }));
  const steps = new Array<number>(STRIP_HOURS).fill(1);
  const cellMinutes = new Array<number | null>(STRIP_HOURS).fill(null);
  for (const hour of hours) {
    const local = localTimeFromMs(hour.validMs, timeZone), index = local && local.day === day ? local.hour - STRIP_FIRST_HOUR : -1;
    if (index >= 0 && index < STRIP_HOURS && cells[index]!.id === null) {
      cells[index] = { id: hour.id, stars: hour.stars, ...(hour.unchecked && { unchecked: true }), ...(hour.caution && { caution: hour.caution }) };
      cellMinutes[index] = local!.minute;
      steps[index] = Math.max(1, Math.round((hour.stepMs ?? HOUR_MS) / HOUR_MS));
    }
  }
  const local = localTimeFromMs(selectedMs, timeZone), at = local ? local.hour - STRIP_FIRST_HOUR : -1;
  const windows: [number, number][] = [];
  cells.forEach((cell, i) => {
    if (!inStarWindow(cell)) return;
    const last = windows.at(-1);
    if (last && i - last[1] === 1) last[1] = i; else windows.push([i, i]);
  });
  const picks = cells.map((cell, i) => {
    if (cell.id) return cell.id;
    const prev = cells[i - 1]?.id ?? null;
    if (prev && ((steps[i - 1] ?? 1) >= 2 || (!cells[i + 1]?.id && (steps[i + 2] ?? 1) >= 3))) return prev;
    return (steps[i + 1] ?? 1) >= 2 ? (cells[i + 1]?.id ?? null) : null;
  });
  const selected = at >= 0 && at < STRIP_HOURS ? at : -1;
  const from = selected >= 0 ? selected : at >= STRIP_HOURS ? STRIP_HOURS : -1;
  const selectable: string[] = [];
  let sliderValue = 0, bestDist = Infinity;
  cells.forEach((cell, i) => {
    if (cell.id === null) return;
    const idx = selectable.length;
    selectable.push(cell.id);
    const dist = Math.abs(i - from);
    if (dist < bestDist) { bestDist = dist; sliderValue = idx; }
  });
  const ticks: StripTick[] = TICK_HOURS.map(hour => {
    const cellIndex = hour - STRIP_FIRST_HOUR;
    const minute = cellMinutes[cellIndex] ?? (((offsetMinutesAtLocalHour(day, hour, timeZone) % 60) + 60) % 60);
    const label = minute === 0 ? String(hour) : `${hour}:${String(minute).padStart(2, '0')}`;
    return { at: cellIndex + 0.5, label };
  });
  return { cells, picks, selectable, selected, sliderValue, from, windows, ticks };
}

/** Maps a point series's loaded frames into `PointHour` summaries for day strips and day summaries. */
export function pointHoursFor(series: PointSeries, build: PinnedBuild): readonly PointHour[] {
  return series.frames.map((frame): PointHour => {
    const assessed = assessHour(frame, build), { warning, unchecked, caution, storm } = hourMarks(assessed);
    return {
      id: frame.id,
      validMs: Date.parse(frame.validTime),
      stepMs: frameStepMs(build.manifest, frame),
      stars: assessed.status === 'hazard' ? 'hazard' : assessed.stars,
      unchecked,
      ...(warning ? { warning: true } : {}),
      ...(caution ? { caution } : {}),
      ...(storm ? { storm: true } : {})
    };
  });
}

interface DaySummary {
  readonly peak: PointHour['stars'];
  readonly bestId: string | null;
  readonly unchecked: boolean;
  readonly caution: boolean;
  readonly hazard: boolean;
  readonly n: number;
  readonly exp: number;
}

/** Summarises each day's daylight hours: best peak, jump target, caution/unchecked/hazard flags, and frame counts. */
export function daySummaries(
  hours: readonly PointHour[],
  dates: ReadonlyMap<string, ReturnType<typeof siteDay>>,
  timeZone: string,
  build: PinnedBuild | null
): Map<string, DaySummary> {
  type Acc = {
    cPeak: number | null; cId: string | null;
    fPeak: number | null; fId: string | null;
    uPeak: number | null; uId: string | null;
    hazard: boolean; n: number; exp: number;
  };
  const acc = new Map<string, Acc>();
  const map = new Map<string, DaySummary>();
  if (!build) return map;
  for (const [day, date] of dates) {
    acc.set(day, { cPeak: null, cId: null, fPeak: null, fId: null, uPeak: null, uId: null, hazard: false, n: 0, exp: expectedDaylight(date, build) });
  }
  for (const hour of hours) {
    const day = zoneDateKey(hour.validMs, timeZone);
    const cur = acc.get(day);
    if (!cur || !dates.get(day)?.daylight(hour.validMs)) continue;
    cur.n++;
    if (hour.warning || hour.stars === 'hazard') {
      cur.hazard = true;
    } else if (typeof hour.stars === 'number') {
      if (!hour.unchecked && !hour.caution) {
        if (cur.cPeak === null || hour.stars > cur.cPeak) {
          cur.cPeak = hour.stars;
          if (hour.stars >= 0.5) cur.cId = hour.id;
        }
      } else if (!hour.unchecked && hour.caution) {
        if (cur.fPeak === null || hour.stars > cur.fPeak) {
          cur.fPeak = hour.stars;
          if (hour.stars >= 0.5) cur.fId = hour.id;
        }
      } else if (cur.uPeak === null || hour.stars > cur.uPeak) {
        cur.uPeak = hour.stars;
        if (hour.stars >= 0.5) cur.uId = hour.id;
      }
    }
  }
  for (const [day, cur] of acc) {
    const useClean = cur.cId !== null || (cur.cPeak !== null && cur.fId === null && cur.uId === null);
    const useCaution = !useClean && (cur.fId !== null || (cur.fPeak !== null && cur.uId === null));
    const unchecked = !useClean && !useCaution && cur.uPeak !== null;
    const caution = useCaution;
    const peak: PointHour['stars'] = useClean ? cur.cPeak : useCaution ? cur.fPeak : cur.uPeak !== null ? cur.uPeak : cur.hazard ? 'hazard' : null;
    const bestId = useClean ? cur.cId : useCaution ? cur.fId : cur.uId;
    map.set(day, { peak, bestId, unchecked, caution, hazard: cur.hazard, n: cur.n, exp: cur.exp });
  }
  return map;
}
