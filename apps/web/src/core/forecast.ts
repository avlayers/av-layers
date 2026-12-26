/** Forecasts of places. An hour is null if no forecast has it, and undefined while it is loading. */
import { known, valueOf, type Choice, type Landing, type Reading, type Run, type Week } from '@av/feed';
import { latLon, windOnLanding, type LatLon, type Spot } from '@av/pilot';
import type { Hour, Wind } from '@av/sky';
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

export const landingAt = (spot: Spot): Reading<Landing | null> => feed().landing(spot);
/** The landing of a launch. Undefined if none is listed or no server has landings, null if it did not load, or not yet. */
export function landingOf(spot: Spot): Landing | null | undefined {
  const answer = landingAt(spot);
  const isNone = answer.state === 'ready' || (answer.state === 'blank' && answer.why === 'unserved');
  return valueOf(answer) ?? (isNone ? undefined : null);
}
/** Wind at the landing of a launch. Undefined without a landing, null if it is not known. */
export function landingWindAtMs(spot: Spot, ms: number, choice: Choice = chosen()): Wind | null | undefined {
  const landing = landingOf(spot);
  if (!landing) return landing;
  const hour = hourAtMs(latLon(landing.at), ms, choice);
  return hour ? windOnLanding(hour, landing.alt) : null;
}
export const landingWind = (spot: Spot, t: number): Wind | null | undefined => landingWindAtMs(spot, fullHour(t));
