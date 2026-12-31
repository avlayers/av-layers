import { HOUR_MS } from '@av/contracts/time';
import { sunriseSunsetInRange } from '@av/solar';
import { localTimeFromMs } from './day-scale';
import { localMs, nextDay } from '@av/client';

/** The hour a site pick moves to: 13:00 local, when thermals usually peak. */
export const ARRIVAL_HOUR = 13;


/** The hour Auto's link chip on `day` opens: 13:00 there, or the hour after the map's last frame (`lastMs`) when later. */
export const linkMs = (day: string, lastMs: number, timeZone: string): number => Math.max(localMs(day, ARRIVAL_HOUR * 60, timeZone), lastMs + HOUR_MS);

/**
 * The hour a first visit opens on at a place (`lat`, `lon`, its `timeZone`): 13:00 today before then, 13:00 tomorrow
 * once under 2.5 h of daylight is left, else null (now). Rounded to the whole UTC hour, so a half-hour zone meets an hourly frame.
 */
export function firstVisitTime(lat: number, lon: number, timeZone: string, nowMs: number): string | null {
  const today = localTimeFromMs(nowMs, timeZone)?.day;
  if (!today) return null;
  const tomorrow = nextDay(today), arrival = (day: string) => localMs(day, ARRIVAL_HOUR * 60, timeZone);
  const sun = sunriseSunsetInRange(lat, lon, localMs(today, 0, timeZone), localMs(tomorrow, 0, timeZone));
  const target = sun && nowMs > sun.sunset - 2.5 * HOUR_MS ? arrival(tomorrow) : nowMs < arrival(today) ? arrival(today) : null;
  return target === null ? null : new Date(Math.round(target / HOUR_MS) * HOUR_MS).toISOString().replace('.000Z', 'Z');
}
