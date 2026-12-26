/** Forecasts of places. An hour is null if no forecast has it, and undefined while it is loading. */
import { choiceKey, known, valueOf, type Choice, type Reading, type Run, type Week } from '@av/feed';
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/sky';
import { fullHour, momentText, msOf } from './clock.ts';
import { chosen, feed } from './feed.ts';
import { beforeDraw } from './run.ts';
import { S } from './state.ts';

/** The places whose forecast this draw and the one before it read. */
let read = new Set<string>();
let readBefore = read;
beforeDraw(() => {
  readBefore = read;
  read = new Set();
});
const keyOf = ({ lat, lon }: LatLon, choice: Choice): string => [lat, lon, choiceKey(choice)].join();
/** The forecast of a place. The current time loads first. */
export function weekOf(place: LatLon, choice: Choice = chosen()): Reading<Week> {
  read.add(keyOf(place, choice));
  return feed().week(place, choice, msOf(S.t));
}
/** Whether something else on the screen has the forecast of a place. Loads nothing. */
export function hasWeek(place: LatLon): boolean {
  const key = keyOf(place, chosen());
  return (read.has(key) || readBefore.has(key)) && weekOf(place).state === 'ready';
}
/** The last moment with map data at a place; null while the runs are loading. */
export function mapEnd(place: LatLon): number | null {
  const runs = valueOf(feed().runs(place));
  return runs?.length ? Math.max(...runs.map(({ mapUntil }) => mapUntil)) : null;
}
export function hourAtMs(place: LatLon, ms: number, choice: Choice): Hour | null | undefined {
  const week = known(weekOf(place, choice));
  return week && week.at(ms);
}
export const hourAt = (place: LatLon, t: number, choice: Choice = chosen()): Hour | null | undefined =>
  hourAtMs(place, fullHour(t), choice);
/** The model run of an hour. */
export const runAt = (place: LatLon, t: number, choice: Choice = chosen()): Run | null =>
  valueOf(weekOf(place, choice))?.run(fullHour(t)) ?? null;
/** A run in words: `ICON-EU 08:00`. */
export const runText = ({ name, cycle }: Pick<Run, 'name' | 'cycle'>): string => `${name} ${momentText(cycle)}`;
