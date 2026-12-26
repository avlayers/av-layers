/** Forecasts of places. An hour is null if no forecast has it, and undefined while it is loading. */
import { known, valueOf, type Choice, type Reading, type Run, type Week } from '@av/feed';
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/sky';
import { fullHour, msOf } from './clock.ts';
import { chosen, feed } from './feed.ts';
import { S } from './state.ts';

/** The forecast of a place. The current time loads first. */
export const weekOf = (place: LatLon, choice: Choice = chosen()): Reading<Week> =>
  feed().week(place, choice, msOf(S.t));
export function hourAtMs(place: LatLon, ms: number, choice: Choice): Hour | null | undefined {
  const week = known(weekOf(place, choice));
  return week && week.at(ms);
}
export const hourAt = (place: LatLon, t: number, choice: Choice = chosen()): Hour | null | undefined =>
  hourAtMs(place, fullHour(t), choice);
/** The model run of an hour. */
export const runAt = (place: LatLon, t: number, choice: Choice = chosen()): Run | null =>
  valueOf(weekOf(place, choice))?.run(fullHour(t)) ?? null;
