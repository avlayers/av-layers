/** The hours with light at a place. They are the hours of every day on the time bar. */
import { Cache } from '@av/air/cache';
import { isDark, type LatLon } from '@av/pilot';
import type { Clock } from './clock.ts';
import { DAYS } from './feed.ts';

/** Light is calculated for the nearest place on a grid, degrees, so the hours stay the same while the map is moved. */
const GRID = 5;
const onGrid = (degrees: number): number => Math.round(degrees / GRID) * GRID;
/** From the first to the last hour that a day can have. */
const HOURS = Array.from({ length: 19 }, (_, i) => 4 + i);
const POLAR_NIGHT = [9, 15] as const;
/** A moving wing visits many points in the same daylight cell. Clocks change every minute. */
const daylight = new Cache<Clock, readonly [number, number]>(8);

/** From the first hour with light half an hour after it to the last with light half an hour before it, on any day of the time bar. */
export function lightHours(place: LatLon, clock: Clock): readonly [first: number, last: number] {
  const at = { lat: onGrid(place.lat), lon: onGrid(place.lon) };
  return daylight.of(clock, () => hoursAt(at, clock), [at.lat, at.lon]);
}
function hoursAt(at: LatLon, clock: Clock): readonly [number, number] {
  const isLight = (hour: number): boolean => [0, DAYS - 1].some(day => !isDark(at, clock.ms(day * 24 + hour)));
  const first = HOURS.find(hour => isLight(hour + 0.5));
  const last = HOURS.findLast(hour => isLight(hour - 0.5));
  return first === undefined || last === undefined ? POLAR_NIGHT : [first, last];
}
