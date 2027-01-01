/** Forecasts of places. An hour is null if no forecast has it, and undefined while it is loading. */
import {
  choiceKey,
  known,
  standIn,
  valueOf,
  type Along,
  type Choice,
  type Feed,
  type Reading,
  type Run,
  type Week
} from '@av/feed';
import { latLon, type LatLon, type Pos, type Spot } from '@av/pilot';
import type { Hour } from '@av/air';
import { Cache } from '@av/air/cache';
import { fullHour, momentText, msOf } from './clock.ts';
import { chosen, dataVersion, feed } from './feed.ts';
import { render } from './frames.ts';
import { hourOnMap } from './launchhours.ts';
import { beforeDraw } from './run.ts';
import { S } from './state.ts';

/** Profile, verdict and time bar share a forecast. A new draw must read it again to keep its pending requests visible. */
const paths = new Cache<readonly Pos[], Reading<Along>>(16);
export function alongPath(points: readonly Pos[], start: number, onlyDay = false): Reading<Along> {
  const first = fullHour(start);
  return paths.of(points, () => feed().along(points, chosen(), first, onlyDay), [
    S.model,
    first,
    onlyDay,
    dataVersion()
  ]);
}

/** The places whose forecast this draw and the one before it read. */
let read = new Set<string>();
let readBefore = read;
/** Resolved point forecasts read in this draw and the one before it, for the connected feed. */
let loaded = new Map<string, Week>();
let loadedBefore = loaded;
let loadedFrom: Feed | null = null;
/** Point hours already observed earlier in this draw (key -> ms -> hour), to detect mid-draw resolution or replacement. */
const served = new Map<string, Map<number, Hour | undefined>>();
let detail = 0;

function syncLoaded(): void {
  const current = feed();
  if (loadedFrom !== current) {
    loaded = new Map();
    loadedBefore = loaded;
    loadedFrom = current;
    served.clear();
  }
}

beforeDraw(() => {
  paths.clear();
  readBefore = read;
  read = new Set();
  syncLoaded();
  loadedBefore = loaded;
  loaded = new Map();
  served.clear();
});
/** Increments when an already-observed point hour resolves, changes, or clears during a draw. */
export const detailVersion = (): number => detail;
const keyOf = ({ lat, lon }: LatLon, choice: Choice): string => [lat, lon, choiceKey(choice)].join();
/** The forecast of a place. The current day loads first. Of a choice for a comparison only the day of `ms` loads. */
export function weekOf(place: LatLon, choice: Choice = chosen(), ms = msOf(S.t)): Reading<Week> {
  syncLoaded();
  const key = keyOf(place, choice);
  read.add(key);
  const reading =
    choiceKey(choice) === choiceKey(chosen()) ? feed().week(place, choice, msOf(S.t)) : feed().day(place, choice, ms);
  const week = valueOf(reading) ?? undefined;
  if (week) loaded.set(key, week);
  else {
    loaded.delete(key);
    loadedBefore.delete(key);
  }
  const seen = served.get(key);
  if (seen) {
    let changed = false;
    for (const [at, prev] of seen) {
      const next = standIn(week?.at(at));
      if (next !== prev) {
        seen.set(at, next);
        changed = true;
      }
    }
    if (changed) {
      detail++;
      render();
    }
  }
  return reading;
}
/** Whether a launch has a forecast of its own: something else on the screen shows it, or the launch was open, or is saved. */
export function hasWeek(launch: Spot): boolean {
  const key = keyOf(launch, chosen());
  const isKnown = [S.visited, S.saved].some(list => list.some(({ id }) => id === launch.id));
  return (isKnown || read.has(key) || readBefore.has(key)) && weekOf(launch).state === 'ready';
}
/** A resolved point hour already in memory for this place and selection. Loads nothing. */
export function loadedHourAt(place: LatLon, ms: number, choice: Choice = chosen()): Hour | undefined {
  syncLoaded();
  const key = keyOf(place, choice);
  const week = loaded.get(key) ?? loadedBefore.get(key);
  const hour = standIn(week?.at(ms));
  let seen = served.get(key);
  if (!seen) {
    seen = new Map();
    served.set(key, seen);
  }
  if (!seen.has(ms)) seen.set(ms, hour);
  return hour;
}
/** The first and the last moment of the forecasts for a place, and the last one with map data, epoch ms; null while the runs are loading. */
export function extentAt(place: LatLon): Readonly<Record<'start' | 'end' | 'mapUntil', number>> | null {
  const runs = valueOf(feed().runs(place));
  return runs?.length
    ? {
        start: Math.min(...runs.map(r => r.start)),
        end: Math.max(...runs.map(r => r.end)),
        mapUntil: Math.max(...runs.map(r => r.mapUntil))
      }
    : null;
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
  points === S.route.points ? (S.route.beforeDrag?.points[0] ?? points[0]) : points[0];
/** The active run at the route start only when a scheduled route is open in the Route pane (frozen during drags). */
export const routeRun = (): Run | null | undefined => {
  const first = stableOrigin(S.route.points);
  if (S.pane !== 'route' || S.route.points.length < 2 || !S.route.scheduledRun || !first) return null;
  const week = known(weekOf(latLon(first)));
  return week && week.run(fullHour(S.t));
};
/** A run in words: `ICON-EU run 08:00`. */
export const runText = ({ name, forced }: Pick<Run, 'name' | 'forced'>): string => `${name} run ${momentText(forced)}`;
