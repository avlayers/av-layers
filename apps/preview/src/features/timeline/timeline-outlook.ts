import { classifyForecastDays, outlookDayFigure, outlookDayName, type PointHourStars } from '@av/client';
import type { DayGroup } from './day-scale';
import type { Chip } from './timeline-frame-window';
import type { TimelineFrame } from './timeline-model';

/**
 * The rail's GFS outlook, loaded once a build has frames past the map (`tail`). Chips follow the Windgram's best-day
 * rule (`classifyForecastDays`): each of `days`, then the outlook days past the map.
 */
export function outlookChips(days: readonly DayGroup[], frames: readonly TimelineFrame[], tail: readonly TimelineFrame[], timeZone: string): Chip[] {
  const classified = new Map(classifyForecastDays([...frames, ...tail], index => index < frames.length, timeZone).map(day => [day.day, day]));
  const chip = (group: DayGroup): Chip => {
    const day = classified.get(group.day);
    return { ...group, outlook: day?.kind === 'outlook', afternoon: !!(group.indices.length && day?.afternoon),
      tail: day?.tail.map(index => ({ id: tail[index - frames.length]!.id, ms: Date.parse(tail[index - frames.length]!.validTime) })) ?? [] };
  };
  return [...days.map(chip), ...[...classified.values()].filter(day => day.kind === 'outlook' && !day.map.length).map(day => chip({ day: day.day, indices: [] }))];
}

/** An outlook chip's accessible name, with the day figure from its map and tail frames' `stars` once they are ready. */
export function outlookChipName(chip: Chip, frames: readonly TimelineFrame[], framesMs: readonly number[], stars: ReadonlyMap<string, PointHourStars> | null, timeZone: string): string {
  return outlookDayName(chip.day, stars ? outlookDayFigure([...chip.indices.map(index => ({ validMs: framesMs[index]!, stars: stars.get(frames[index]!.id) })),
    ...chip.tail.map(frame => ({ validMs: frame.ms, stars: stars.get(frame.id) }))], timeZone) : '');
}
