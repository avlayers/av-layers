import { timeZoneOffsetMinutesAt } from './client-time.ts';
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
}

const NOON = 12 * 60, AFTERNOON_FROM = 11 * 60, AFTERNOON_TO = 18 * 60;

/** Local `YYYY-MM-DD` and minute of day of `ms` in IANA `timeZone`; null for a bad time. */
export function zoneClock(ms: number, timeZone: string): { readonly day: string; readonly minute: number } | null {
  if (!Number.isFinite(ms)) return null;
  const shifted = new Date(ms + timeZoneOffsetMinutesAt(ms, timeZone) * 60_000);
  return { day: shifted.toISOString().slice(0, 10), minute: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() };
}

/**
 * Groups `frames` into local days in date order and classifies each (see `ForecastDay`). `isMap` says whether a frame
 * is a map frame. Inert for a build whose frames are all map frames: every day is then a `map` day.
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
  return [...days].sort(([a], [b]) => a < b ? -1 : 1).map(([day, { map, tail, noon, afternoon }]) => ({
    day, map, tail,
    kind: noon ? 'map' : afternoon >= 2 ? 'outlook' : map.length ? 'map' : 'dropped'
  }));
}

/**
 * An outlook day's figure from its hours' stars in local 06:00-21:00: `storms` if any is a hazard, else `about N
 * stars` for the best rounded to whole stars, else empty (nothing rated). The rail chip and the Windgram banner name it.
 */
export function outlookDayFigure(hours: Iterable<{ readonly validMs: number; readonly stars: PointHourStars | undefined }>, timeZone: string): string {
  let best = -1;
  for (const { validMs, stars } of hours) {
    const minute = zoneClock(validMs, timeZone)?.minute ?? -1;
    if (minute < 6 * 60 || minute > 21 * 60) continue;
    if (stars === 'hazard') return 'storms';
    if (typeof stars === 'number' && stars > best) best = stars;
  }
  if (best < 0) return '';
  const whole = Math.floor(best + 0.5);
  return `about ${whole} star${whole === 1 ? '' : 's'}`;
}
