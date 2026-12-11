import { zoneClock } from './client-time.ts';
import type { PointHourStars } from './client-view.ts';

/**
 * One local day of a build's frames, classified for the GFS 7-day outlook: the rail draws `map` and `outlook` days as
 * chips, and only `map` days rank for the Windgram's best day.
 * - `map`: a map frame at or after local 12:00, or map frames and no outlook afternoon. Its point-only (tail) frames,
 *   such as the 16:00 and 19:00 of a 12Z run whose map ends at 13:00, belong to it.
 * - `outlook`: no map frame at or after 12:00, and at least two tail frames in local 11:00-18:00. A day holding only
 *   night or morning map frames (the 01:00 stub of a 00Z run in Europe) is an outlook day.
 * - `dropped`: tail frames only, too few in 11:00-18:00 (a trailing night stub, one midday frame at +168 h).
 */
interface ForecastDay {
  readonly day: string;
  readonly kind: 'map' | 'outlook' | 'dropped';
  /** Indices into the frames passed in, in order: map frames, then tail frames. */
  readonly map: readonly number[];
  readonly tail: readonly number[];
  /** Tail frames in local 11:00-18:00: on a day holding map frames too, the map ends before its afternoon does. */
  readonly afternoon: number;
}

const NOON = 12 * 60, AFTERNOON_FROM = 11 * 60, AFTERNOON_TO = 18 * 60, DAY_FROM = 6 * 60, DAY_TO = 21 * 60;

/**
 * Groups `frames`, ascending, into local days in date order and classifies each (see `ForecastDay`). `isMap` says
 * whether a frame is a map frame. Inert for a build whose frames are all map frames: every day is then a `map` day.
 */
export function classifyForecastDays(frames: readonly { readonly validTime: string }[], isMap: (index: number) => boolean, timeZone: string): ForecastDay[] {
  const days = new Map<string, { map: number[]; tail: number[]; noon: boolean; afternoon: number }>();
  frames.forEach((frame, index) => {
    const clock = zoneClock(Date.parse(frame.validTime), timeZone);
    if (!clock) return;
    let day = days.get(clock.day);
    if (!day) days.set(clock.day, day = { map: [], tail: [], noon: false, afternoon: 0 });
    if (isMap(index)) { day.map.push(index); day.noon ||= clock.minute >= NOON; }
    else { day.tail.push(index); if (clock.minute >= AFTERNOON_FROM && clock.minute <= AFTERNOON_TO) day.afternoon++; }
  });
  return [...days].map(([day, { map, tail, noon, afternoon }]) => ({
    day, map, tail, afternoon,
    kind: noon ? 'map' : afternoon >= 2 ? 'outlook' : map.length ? 'map' : 'dropped'
  }));
}

/** A day's figure: its best hour's stars in half stars, or `storms` when any hour is a hazard. */
export type DayStars = number | 'storms';

/** Whether `ms` is in local 06:00-21:00, the hours an outlook day's figure is taken over. */
export const daytime = (ms: number, timeZone: string): boolean => {
  const minute = zoneClock(ms, timeZone)?.minute ?? -1;
  return minute >= DAY_FROM && minute <= DAY_TO;
};

/** The best stars of `hours` in local 06:00-21:00 (half stars), `storms` on any hazard, or null with nothing rated. */
export function dayStars(hours: Iterable<{ readonly validMs: number; readonly stars: PointHourStars | undefined }>, timeZone: string): DayStars | null {
  let best: number | null = null;
  for (const { validMs, stars } of hours) {
    if (!daytime(validMs, timeZone)) continue;
    if (stars === 'hazard') return 'storms';
    if (typeof stars === 'number' && (best === null || stars > best)) best = stars;
  }
  return best;
}

/** Stars as a chip shows them: rounded to whole stars. */
export const wholeStars = (stars: number): number => Math.floor(stars + 0.5);

/**
 * An outlook day's figure from its hours' stars (`dayStars`): `storms`, `about N stars` for the best rounded to whole
 * stars, or empty (nothing rated). The rail chip and the Windgram banner name it.
 */
export function outlookDayFigure(hours: Iterable<{ readonly validMs: number; readonly stars: PointHourStars | undefined }>, timeZone: string): string {
  const best = dayStars(hours, timeZone);
  if (best === null || best === 'storms') return best ?? '';
  const whole = wholeStars(best);
  return `about ${whole} star${whole === 1 ? '' : 's'}`;
}

/** `Saturday 12, outlook, about 3 stars`: an outlook day's accessible name on the rail and the Windgram; `figure` may be empty. */
export function outlookDayName(day: string, figure: string): string {
  return `${new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long' })} ${Number(day.slice(8))}, outlook${figure && `, ${figure}`}`;
}
