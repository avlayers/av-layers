/** The open route: calculates it with @av/pilot from the state, the forecast, the ground and the airspace, and caches the result. */
import { known, missing, valueOf, type Along, type Reading } from '@av/feed';
import {
  airOver,
  boxOf,
  flyRoute,
  latLon,
  type Flight,
  type Pos,
  type Relief,
  type RouteAir,
  type Settled
} from '@av/pilot';
import { knownZones } from '../core/airspace.ts';
import { assess } from '../core/assessment.ts';
import { fullHour } from '../core/clock.ts';
import { chosen, dataVersion, feed } from '../core/feed.ts';
import { limitsKey, limitsNow } from '../core/limits.ts';
import { S } from '../core/state.ts';
import { launchAt } from '../places/known.ts';

/** Margin around a line that is loaded, world units, and resolution of the ground, m. */
const MARGIN = 60;
const GRID = 90;
export const reliefOf = (points: readonly Pos[]): Reading<Relief> => feed().relief(boxOf(points, MARGIN), GRID);
export const airOf = (points: readonly Pos[]): Reading<Along> => feed().along(points, chosen(), fullHour(S.t));
/** The data of a line that is still missing; null once it is complete. */
export const awaited = (points: readonly Pos[]): Reading<never> | null => missing(reliefOf(points), airOf(points));
export const zonesOf = (points: readonly Pos[]) => knownZones(feed().airspace(boxOf(points, MARGIN)));

/** The verdict of the launch at the start of a line. Null if it starts elsewhere, undefined while loading. */
function launchCall(at: Pos, t: number): Settled | null | undefined {
  const launch = known(launchAt(at));
  const call = launch && assess(launch, t).call;
  return call?.waiting ? undefined : call;
}

/** A line as part of a cache key, rounded to 0.1 units (7 m). */
export const lineKey = (points: readonly Pos[]): string => points.map(at => at.map(v => v.toFixed(1)).join()).join(';');
const MOST_FLIGHTS = 500;
const flights = new Map<string, Flight>();
/** The flight along a line from a start time. Null while the ground or the forecast is loading or missing. */
export function flight(points: readonly Pos[], start: number, speed = S.route.speed): Flight | null {
  if (points.length < 2) return null;
  const { overGround } = S.route;
  const way = [lineKey(points), start.toFixed(2), speed.toFixed(2), overGround];
  const key = [...way, S.model, limitsKey(), dataVersion()].join('|');
  const cached = flights.get(key);
  if (cached) return cached;
  const relief = valueOf(reliefOf(points));
  const air = valueOf(airOf(points));
  const launch = launchCall(points[0]!, start);
  if (!relief || !air || launch === undefined) return null;
  const airAt = (at: Pos, t: number): RouteAir | null => {
    const hour = air.at(at, fullHour(t));
    const ground = relief.at(...at);
    return hour && ground !== null ? { ...airOver(hour, latLon(at)), ground } : null;
  };
  const options = { speed, overGround, limits: limitsNow(), launch, ...zonesOf(points) };
  const made = flyRoute(points, start, options, airAt);
  if (flights.size > MOST_FLIGHTS) flights.clear();
  flights.set(key, made);
  return made;
}
/** The open route from the current time. */
export const routeNow = (): Flight | null => flight(S.route.points, S.t);
/** Time of the landing. */
export const landsAt = ({ times }: Flight): number => times.at(-1)!;
