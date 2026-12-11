import { classifyForecastDays, outlookDayFigure, outlookDayName, zoneClock, type OutlookShift, type OutlookShiftKit } from '@av/client';
import type { DayGroup } from './day-scale';
import { nextDay } from './hour-scale';
import type { Chip } from './timeline-frame-window';
import type { TimelineFrame } from './timeline-model';
import type { StarPaint } from './timeline-view';

/** A regional day whose afternoon the map covers holds a frame at or after this local minute (16:00). */
const COVERED_MINUTE = 16 * 60;

/**
 * The regional rail's link day: the day after the last one whose map holds a frame at or after local 16:00. A day the
 * map leaves at 13:00 keeps its own chip, and the link to GFS follows it. Null with no covered afternoon.
 */
export function linkDay(frames: readonly TimelineFrame[], timeZone: string): string | null {
  let last = '';
  for (const frame of frames) {
    const clock = zoneClock(Date.parse(frame.validTime), timeZone);
    if (clock && clock.minute >= COVERED_MINUTE) last = clock.day;
  }
  return last ? nextDay(last) : null;
}

/**
 * The rail's GFS outlook, loaded once a build has frames past the map (`tail`) or a regional rail asks for its `link`.
 * Chips follow the Windgram's best-day rule (`classifyForecastDays`): each of `days`, then the outlook days past the map,
 * then the link chip.
 */
export function outlookChips(days: readonly DayGroup[], frames: readonly TimelineFrame[], tail: readonly TimelineFrame[], timeZone: string, link = false): Chip[] {
  const classified = new Map(classifyForecastDays([...frames, ...tail], index => index < frames.length, timeZone).map(day => [day.day, day]));
  const chip = (group: DayGroup): Chip => {
    const day = classified.get(group.day);
    return { ...group, outlook: day?.kind === 'outlook', afternoon: !!(group.indices.length && day?.afternoon),
      tail: day?.tail.map(index => ({ id: tail[index - frames.length]!.id, ms: Date.parse(tail[index - frames.length]!.validTime) })) ?? [] };
  };
  const more = link ? linkDay(frames, timeZone) : null;
  return [...days.map(chip), ...[...classified.values()].filter(day => day.kind === 'outlook' && !day.map.length).map(day => chip({ day: day.day, indices: [] })),
    ...more ? [{ day: more, indices: [], outlook: true, link: true, afternoon: false, tail: [] }] : []];
}

/** An outlook chip's accessible name, its `title`, and its change mark (`data-shift`) on a day that changed. */
export interface OutlookLabel { readonly name: string; readonly title: string; readonly mark?: string; readonly description?: string }

const TITLE = 'Outlook: less certain';
/** The chip's mark for a changed day: up or down. A dot would be `'•'`. */
const mark = (kit: OutlookShiftKit, shift: OutlookShift): string => kit.shiftUp(shift) ? '↑' : '↓';

/** Each ready paint's changed days, by rail time zone (`outlookShifts`); one paint serves every chip. */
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
  // The link starts with its visible label and says it switches the model: the tap is an action, not a look at this build.
  if (chip.link) { const name = `GFS: more days from ${outlookDayName(chip.day, '').split(',')[0]}, switches the map to GFS`; return { name, title: name }; }
  const stars = paint?.state === 'ready' ? paint.stars : null;
  const name = outlookDayName(chip.day, stars ? outlookDayFigure([...chip.indices.map(index => ({ validMs: framesMs[index]!, stars: stars.get(frames[index]!.id) })),
    ...chip.tail.map(frame => ({ validMs: frame.ms, stars: stars.get(frame.id) }))], timeZone) : '');
  const shift = stars && shiftOf(paint!, chip.day, timeZone);
  if (!shift) return { name, title: TITLE };
  const { kit, build, now } = paint!.previous!, cycle = kit.cycleLabel(build, now);
  return { name: `${name}, ${kit.shiftWas(shift, cycle)}`, title: `${TITLE} · ${kit.shiftTitle(shift, cycle)}`, mark: mark(kit, shift), description: TITLE };
}
