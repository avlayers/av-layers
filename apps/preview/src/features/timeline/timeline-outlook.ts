import { classifyForecastDays, outlookDayFigure, outlookDayName, type OutlookShift, type OutlookShiftKit } from '@av/client';
import { linkDay, type DayGroup } from './day-scale';
import type { Chip } from './timeline-frame-window';
import type { TimelineFrame } from './timeline-model';
import type { StarPaint, TimelineLink } from './timeline-types';

/**
 * The Clock's outlook, loaded once a build has frames past its hourly map (the first `hourly` of `frames`, then any past
 * the map in `tail`) or the Clock asks for its `link`. Chips follow the Windgram's best-day rule (`classifyForecastDays`):
 * each of `days`, outlook ones among them, then the outlook days past the map, then the link chip.
 */
export function outlookChips(days: readonly DayGroup[], frames: readonly TimelineFrame[], tail: readonly TimelineFrame[], timeZone: string, link: TimelineLink | null = null, hourly = frames.length): Chip[] {
  const classified = new Map(classifyForecastDays([...frames, ...tail], index => index < hourly, timeZone).map(day => [day.day, day]));
  const chip = (group: DayGroup): Chip => {
    const day = classified.get(group.day);
    // A chip's own map frames are its `indices`; its `tail` holds only the outlook's frames past the map.
    return { ...group, outlook: day?.kind === 'outlook',
      tail: day?.tail.filter(index => index >= frames.length).map(index => ({ id: tail[index - frames.length]!.id, ms: Date.parse(tail[index - frames.length]!.validTime) })) ?? [] };
  };
  const more = link ? linkDay(frames, timeZone) : null, mapped = new Set(days.map(group => group.day));
  return [...days.map(chip), ...[...classified.values()].filter(day => day.kind === 'outlook' && !mapped.has(day.day)).map(day => chip({ day: day.day, indices: [] })),
    ...more && link ? [{ day: more, indices: [], outlook: true, link, tail: [] }] : []];
}

/** An outlook chip's accessible name, its `title`, and its change mark (`data-marked`) on a day that changed. */
export interface OutlookLabel { readonly name: string; readonly title: string; readonly mark?: string; readonly description?: string }

const TITLE = 'Outlook: less certain';
/** The chip's mark for a changed day: up or down. A dot would be `'•'`. */
const mark = (kit: OutlookShiftKit, shift: OutlookShift): string => kit.shiftUp(shift) ? '↑' : '↓';

/** Each ready paint's changed days, by the Clock's time zone (`outlookShifts`); one paint serves every chip. */
const shifts = new WeakMap<StarPaint, { timeZone: string; days: ReadonlyMap<string, OutlookShift> }>();
function shiftOf(paint: StarPaint, day: string, timeZone: string): OutlookShift | undefined {
  const previous = paint.previous;
  if (!previous) return undefined;
  let memo = shifts.get(paint);
  if (memo?.timeZone !== timeZone) {
    memo = { timeZone, days: previous.kit.outlookShifts({ build: previous.now, stars: paint.stars }, previous, timeZone) };
    shifts.set(paint, memo);
  }
  return memo.days.get(day);
}

/**
 * An outlook chip's label (`OutlookLabel`), with the day figure from its map and tail frames' stars once `paint` is
 * ready, and on a day whose stars changed since the previous run, `was 4 stars at 06Z` and `4★ → 2★ since 06Z`.
 */
export function outlookChipLabel(chip: Chip, frames: readonly TimelineFrame[], framesMs: readonly number[], paint: StarPaint | null, timeZone: string): OutlookLabel {
  const stars = paint?.state === 'ready' ? paint.stars : null;
  const name = outlookDayName(chip.day, stars ? outlookDayFigure([...chip.indices.map(index => ({ validMs: framesMs[index]!, stars: stars.get(frames[index]!.id) })),
    ...chip.tail.map(frame => ({ validMs: frame.ms, stars: stars.get(frame.id) }))], timeZone) : '');
  const shift = stars && shiftOf(paint!, chip.day, timeZone);
  if (!shift) return { name, title: TITLE };
  const { kit, build, now } = paint!.previous!, cycle = kit.cycleLabel(build, now);
  return { name: `${name}, ${kit.shiftWas(shift, cycle)}`, title: `${TITLE} · ${kit.shiftTitle(shift, cycle)}`, mark: mark(kit, shift), description: TITLE };
}
