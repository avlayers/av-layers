// Daylight, clock labels and hour steps of the charts' time axis.

import { HOUR_MS } from '@av/contracts/time';
import { siteDay } from '@av/client';
import type { SiteForecast } from './internal-meteo.ts';

const DAYLIGHT_CACHE_LIMIT = 16;
const daylightCache = new Map<string, ReturnType<typeof siteDay>['sun']>();

export function daylightForDate(profile: SiteForecast, dateKey: string, timeZone: string) {
  const { latitude, longitude } = profile.site;
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180) return null;
  const key = `${latitude},${longitude},${dateKey},${timeZone}`;
  const cached = daylightCache.get(key);
  if (cached !== undefined) return cached;
  // Resolve both midnights locally: DST days can have 23 or 25 hours.
  const daylight = siteDay(dateKey, timeZone, { lat: latitude, lon: longitude }).sun;
  if (daylightCache.size >= DAYLIGHT_CACHE_LIMIT) daylightCache.delete(daylightCache.keys().next().value!);
  daylightCache.set(key, daylight);
  return daylight;
}

/** An axis hour on the 24-hour clock, as the rest of the app reads time: `9`, `14`, `14:30`. `labelTime` has `hourCycle: 'h23'`. */
export function formatWindgramHourLabel(validAtOrMs: string | number, labelTime: Intl.DateTimeFormat): string {
  return labelTime.format(new Date(validAtOrMs)).replace(/\s/g, '').replace(':00', '').replace(/^0(?=\d)/, '');
}

const clocks = new Map<string, { weekday: Intl.DateTimeFormat; clock: Intl.DateTimeFormat; weekdayTime: (at: string | number) => string }>();

/** One local clock for the chart axes, Sounding and Meteogram, including labels like `Sat 14:00`. */
export function windgramClock(timeZone: string) {
  const cached = clocks.get(timeZone);
  if (cached) return cached;
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' });
  const clock = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hourCycle: 'h23' });
  const weekdayTime = (at: string | number) => {
    const date = new Date(at);
    return `${weekday.format(date)} ${clock.format(date).replace(/\s/g, '').padStart(5, '0')}`;
  };
  if (clocks.size >= 64) clocks.clear();
  const entry = { weekday, clock, weekdayTime };
  clocks.set(timeZone, entry);
  return entry;
}

// Preserve cadence changes. A step over three hours or 1.5× both neighbours breaks the series.
export function hourSteps(axisMs: readonly number[]) {
  const step = (i: number) => i > 0 && i < axisMs.length ? axisMs[i]! - axisMs[i - 1]! : null;
  const gapBefore = axisMs.map((_, i) => {
    const d = step(i);
    if (d === null) return false;
    const around = Math.max(step(i - 1) ?? 0, step(i + 1) ?? 0);
    return d > 3 * HOUR_MS || (around > 0 && d > 1.5 * around);
  });
  return { step, gapBefore };
}
