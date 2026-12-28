/** Forecasts of places. An hour is null if no forecast has it, and undefined while it is loading. */
import { choiceKey, known, valueOf, type Choice, type Reading, type Run, type Week } from '@av/feed';
import { latLon, type LatLon, type Pos, type Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import { fullHour, momentText, msOf } from './clock.ts';
import { chosen, feed } from './feed.ts';
import { hourOnMap } from './launchhours.ts';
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
/** The forecast of a place. The current day loads first. Of a choice for a comparison only the day of `ms` loads. */
export function weekOf(place: LatLon, choice: Choice = chosen(), ms = msOf(S.t)): Reading<Week> {
  read.add(keyOf(place, choice));
  return choiceKey(choice) === choiceKey(chosen())
    ? feed().week(place, choice, msOf(S.t))
    : feed().day(place, choice, ms);
}
/** Whether a launch has a forecast of its own: something else on the screen shows it, or the launch was open, or is saved. */
export function hasWeek(launch: Spot): boolean {
  const key = keyOf(launch, chosen());
  const isKnown = [S.visited, S.saved].some(list => list.some(({ id }) => id === launch.id));
  return (isKnown || read.has(key) || readBefore.has(key)) && weekOf(launch).state === 'ready';
}
/** The first and the last moment of the forecasts for a place, and the last one with map data, epoch ms; null while the runs are loading. */
export function extentAt(place: LatLon): Readonly<Record<'start' | 'end' | 'mapUntil', number>> | null {
  const runs = valueOf(feed().runs(place));
  if (!runs?.length) return null;
  return {
    start: Math.min(...runs.map(({ start }) => start)),
    end: Math.max(...runs.map(({ end }) => end)),
    mapUntil: Math.max(...runs.map(({ mapUntil }) => mapUntil))
  };
}
/** A place, or a launch by its id. */
type Place = LatLon & { readonly id?: string };
/** While its own forecast is loading, a launch has the hour that the map shows. */
export function hourAtMs(place: Place, ms: number, choice: Choice): Hour | null | undefined {
  const week = known(weekOf(place, choice, ms));
  const hour = week && week.at(ms);
  return hour === undefined ? hourOnMap(place.id, ms, choice) : hour;
}
export const hourAt = (place: Place, t: number, choice: Choice = chosen()): Hour | null | undefined =>
  hourAtMs(place, fullHour(t), choice);
/** The model run of an hour. */
export function runAt(place: LatLon, t: number, choice: Choice = chosen()): Run | null {
  const ms = fullHour(t);
  return valueOf(weekOf(place, choice, ms))?.run(ms) ?? null;
}
/** Route origin frozen to the pre-drag position while turnpoint 0 is being dragged. */
export const stableOrigin = (points: readonly Pos[]): Pos | undefined =>
  S.route.isDragged && points === S.route.points ? (S.route.history.at(-1)?.points[0] ?? points[0]) : points[0];
/** The active run at the route start only when a scheduled route is open in the Route pane (frozen during drags). */
export const routeRun = (): Run | null | undefined => {
  if (S.pane !== 'route' || S.route.points.length < 2 || S.route.scheduledRun === null) return null;
  const first = stableOrigin(S.route.points)!;
  const ms = fullHour(S.t);
  const week = known(weekOf(latLon(first)));
  return week && week.run(ms);
};
/** A run in words: `ICON-EU run 08:00`. */
export const runText = ({ name, cycle }: Pick<Run, 'name' | 'cycle'>): string => `${name} run ${momentText(cycle)}`;
