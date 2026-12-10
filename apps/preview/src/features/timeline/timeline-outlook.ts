import { classifyForecastDays, outlookDayFigure, outlookDayName, zoneClock, type PointHourStars } from '@av/client';
import type { DayGroup } from './day-scale';
import { nextDay } from './hour-scale';
import type { Chip } from './timeline-frame-window';
import type { TimelineFrame } from './timeline-model';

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

/**
 * The link chip's visible label, which says where its days come from (`›` comes from CSS), and its width in px (11.5 px
 * bold plus padding): the long one while each of `count` day chips beside it in a `width` px row keeps 26 px.
 */
export function linkLayout(width: number, count: number): readonly [string, number] {
  return (width - 138) / count >= 26 ? ['More days from GFS', 138] : ['GFS', 48];
}

/** An outlook chip's accessible name, with the day figure from its map and tail frames' `stars` once they are ready. */
export function outlookChipName(chip: Chip, frames: readonly TimelineFrame[], framesMs: readonly number[], stars: ReadonlyMap<string, PointHourStars> | null, timeZone: string): string {
  // The link starts with its visible label and says it switches the model: the tap is an action, not a look at this build.
  if (chip.link) return `More days from GFS: ${outlookDayName(chip.day, '').split(',')[0]} onward, switches the map to GFS`;
  return outlookDayName(chip.day, stars ? outlookDayFigure([...chip.indices.map(index => ({ validMs: framesMs[index]!, stars: stars.get(frames[index]!.id) })),
    ...chip.tail.map(frame => ({ validMs: frame.ms, stars: stars.get(frame.id) }))], timeZone) : '');
}
