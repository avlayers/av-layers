// Groups point frames into local forecast days and picks the hours the day controls step through.

import { HOUR_MS, MINUTE_MS } from '@av/contracts/time';
import { timeZoneOffsetMinutesAt } from '@av/client/timezone';
import { localDateKey } from './internal-meteo.ts';
import type { SiteForecast } from './internal-meteo.ts';
import { daylightForDate } from './windgram-time-axis.ts';

type FrameRef = { readonly id: string; readonly validTime: string };
export type DayHour = { readonly id: string; readonly validAt: string };

export interface Calendar {
  frames: readonly FrameRef[];
  frameIdByValidTime: ReadonlyMap<string, string>;
  days: ReadonlyMap<string, readonly DayHour[]>;
  /** Keys of days in forecast order. Every group contains at least one frame. */
  dayKeys: readonly string[];
}

export function groupFrames(frames: readonly FrameRef[], timeZone: string): Calendar {
  const frameIdByValidTime = new Map<string, string>();
  const days = new Map<string, DayHour[]>();
  const references = frames.map(({ id, validTime }) => {
    frameIdByValidTime.set(validTime, id);
    const key = localDateKey(validTime, timeZone);
    const hour = { id, validAt: validTime };
    const hours = days.get(key);
    if (hours) hours.push(hour);
    else days.set(key, [hour]);
    return { id, validTime };
  });
  return { frames: references, frameIdByValidTime, days, dayKeys: [...days.keys()] };
}

function localMinutesOfDay(ms: number, timeZone: string): number {
  const shifted = new Date(ms + timeZoneOffsetMinutesAt(ms, timeZone) * MINUTE_MS);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

export function pickRepresentativeFrameInDay(
  dayHours: readonly DayHour[],
  currentValidTime: string | null,
  timeZone: string,
): string | null {
  if (!dayHours.length) return null;
  const currentMs = currentValidTime ? Date.parse(currentValidTime) : NaN;
  const targetMinutes = Number.isFinite(currentMs) ? localMinutesOfDay(currentMs, timeZone) : 14 * 60;
  let best = dayHours[0]!;
  let bestDist = Infinity;
  for (const candidate of dayHours) {
    const ms = Date.parse(candidate.validAt);
    if (!Number.isFinite(ms)) continue;
    const dist = Math.abs(localMinutesOfDay(ms, timeZone) - targetMinutes);
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best.id;
}

/** Daylight the run's first or last day must span to count as a forecast day, ms: a night or early-morning tail doesn't. */
const MIN_END_DAYLIGHT_SPAN_MS = 3 * HOUR_MS;

/**
 * Forecast days: every day with frames, but the run's first and last only when their frames span `MIN_END_DAYLIGHT_SPAN_MS`
 * of local daylight (always without a sunrise/sunset). Days between run through, so they keep however few frames they have.
 */
export function daylightDayKeys(cal: Calendar, forecast: SiteForecast, timeZone: string): string[] {
  return cal.dayKeys.filter((dayKey, i) => {
    if (i > 0 && i < cal.dayKeys.length - 1) return true;
    const hours = cal.days.get(dayKey)!, daylight = daylightForDate(forecast, dayKey, timeZone);
    return !daylight || Math.min(Date.parse(hours.at(-1)!.validAt), daylight.sunset) - Math.max(Date.parse(hours[0]!.validAt), daylight.sunrise) >= Math.min(MIN_END_DAYLIGHT_SPAN_MS, daylight.sunset - daylight.sunrise);
  });
}

/** Hours that hour stepping visits: daylight hours per day when at least two exist, else every frame. */
function navigableDayHours(cal: Calendar, forecast: SiteForecast, timeZone: string): readonly DayHour[] {
  return cal.dayKeys.flatMap(dayKey => {
    const hours = cal.days.get(dayKey)!;
    if (hours.length === 1) return hours;
    const daylight = daylightForDate(forecast, dayKey, timeZone);
    if (!daylight) return hours;
    const inDaylight = hours.filter(h => {
      const ms = Date.parse(h.validAt);
      return ms >= daylight.sunrise && ms <= daylight.sunset;
    });
    return inDaylight.length >= 2 ? inDaylight : hours;
  });
}

interface LoadedCalendar extends Calendar {
  readonly loaded: ReadonlyMap<string, FrameRef>;
  readonly forecast: SiteForecast;
}

function adjacentHour(hours: readonly DayHour[], validTime: string | undefined, delta: -1 | 1) {
  const ms = Date.parse(validTime ?? '');
  return delta > 0
    ? hours.find(hour => Date.parse(hour.validAt) > ms)
    : hours.findLast(hour => Date.parse(hour.validAt) < ms);
}

/** Keep the pinned run here. The hosts supply their current frames and selection at each interaction. */
export function calendarSelection(manifest: Calendar) {
  const byId = new Map(manifest.frames.map(frame => [frame.id, frame]));
  const frame = (data: LoadedCalendar, id: string | null) => id === null ? undefined : data.loaded.get(id) ?? byId.get(id);
  const incomplete = (data: LoadedCalendar, day: string) => manifest.days.get(day)?.some(hour => !data.loaded.has(hour.id)) ?? false;
  const needsHorizon = (data: LoadedCalendar, id: string | null, day: string | undefined) =>
    (id !== null && !data.loaded.has(id) && byId.has(id)) || (day !== undefined && incomplete(data, day));
  const dayHours = (data: LoadedCalendar, day: string) => {
    const partial = incomplete(data, day);
    const hours = partial ? manifest.days.get(day) : data.days.get(day) ?? manifest.days.get(day);
    return { partial, hours };
  };
  const step = (data: LoadedCalendar, id: string | null, delta: -1 | 1) => {
    const hours = navigableDayHours(data, data.forecast, data.forecast.site.timeZone);
    const index = hours.findIndex(hour => hour.id === id);
    return (index < 0 ? adjacentHour(hours, frame(data, id)?.validTime, delta) : hours[index + delta])?.id;
  };
  const meteogram = (data: LoadedCalendar, id: string | null, hours: readonly DayHour[], key: string) => {
    if (key === 'Home') return hours[0]?.id;
    if (key === 'End') return hours.at(-1)?.id;
    const delta = key === 'ArrowLeft' ? -1 : 1;
    return adjacentHour(hours, frame(data, id)?.validTime, delta)?.id ?? step(data, id, delta);
  };
  return { byId, frame, needsHorizon, dayHours, step, meteogram };
}
