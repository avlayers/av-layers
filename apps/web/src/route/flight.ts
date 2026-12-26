/** The open route: calculates it with @av/pilot from the state, the forecast, the ground and the airspace, and caches the result. */
import { LOADING, missing, valueOf, type Along, type Reading } from '@av/feed';
import {
  airOver,
  boxOf,
  flyRoute,
  latLon,
  NO_CALL,
  settle,
  takeoff,
  unsure,
  WAITING,
  type Country,
  type Flight,
  type Pos,
  type Relief,
  type Settled
} from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { knownZones } from '../core/airspace.ts';
import { assessAt } from '../core/assessment.ts';
import { fullHour, msOf } from '../core/clock.ts';
import { chosen, dataVersion, feed } from '../core/feed.ts';
import { limitsKey, limitsNow } from '../core/limits.ts';
import { S } from '../core/state.ts';
import { dayOf, weatherTime } from '../core/time.ts';
import { launchOfTurnpoint } from '../places/known.ts';
import { slopeAt } from '../places/slope.ts';

/** Margin around a line that is loaded, world units, and resolution of the ground, m. */
const MARGIN = 60;
const GRID = 90;
export const reliefOf = (points: readonly Pos[]): Reading<Relief> => feed().relief(boxOf(points, MARGIN), GRID);
/** While the line is dragged the forecast stays the one of the line before, so the movement needs no requests. */
export function airOf(points: readonly Pos[]): Reading<Along> {
  const { isDragged, history } = S.route;
  const line = isDragged && points === S.route.points ? history.at(-1)!.points : points;
  if (isDragged && line.length < 2) return LOADING;
  return feed().along(line, chosen(), fullHour(S.t));
}
/** The data of a line that is still missing; null once it is complete. */
export const awaited = (points: readonly Pos[]): Reading<never> | null => missing(reliefOf(points), airOf(points));
export const zonesOf = (points: readonly Pos[]) => knownZones(feed().airspace(boxOf(points, MARGIN)));

/** The verdict of the launch or the slope where a line starts. Undefined while it is loading. */
function startCall(at: Pos, t: number, relief: Relief): Settled | undefined {
  const { isDragged, history } = S.route;
  /* a start that is dragged passes many places, each with its own forecast */
  if (isDragged && at !== history.at(-1)?.points[0]) return unsure('start-unchecked');
  const launch = launchOfTurnpoint(at);
  if (launch.state === 'loading') return undefined;
  const place = valueOf(launch) ?? slopeAt(at, relief);
  if (!place) return NO_CALL;
  const { call } = assessAt(place, msOf(weatherTime(t)));
  if (call.waiting) return undefined;
  /* without the list there can be a launch that is closed */
  return launch.state === 'ready' ? takeoff(call) : settle([takeoff(call), unsure('start-unchecked')]);
}

/** A line as part of a cache key, rounded to 0.1 units (7 m). */
export const lineKey = (points: readonly Pos[]): string => points.map(at => at.map(v => v.toFixed(1)).join()).join(';');
/** What a flight depends on apart from its start. The weather between the profiles is loaded for the open day only. */
export const flightKey = (points: readonly Pos[], speed: number): string => {
  const { overGround, isDragged } = S.route;
  const settings = [speed.toFixed(2), overGround, isDragged, S.model, limitsKey()];
  return [lineKey(points), ...settings, dataVersion(), dayOf(S.t)].join('|');
};
const flights = new Cache<string, Flight>(300);
/** The flight along a line from a start time. Null while the ground or the forecast is loading or missing. */
export function flight(points: readonly Pos[], start: number, speed = S.route.speed): Flight | null {
  if (points.length < 2) return null;
  return flights.of(`${flightKey(points, speed)}|${start.toFixed(2)}`, () => {
    const relief = valueOf(reliefOf(points));
    const air = valueOf(airOf(points));
    const launch = relief && startCall(points[0]!, start, relief);
    if (!relief || !air || !launch) return null;
    let isLoading = false;
    const country: Country = {
      groundAt: at => relief.at(...at),
      airAt(at, t) {
        const hour = air.at(at, msOf(weatherTime(t)));
        isLoading ||= hour === undefined;
        return hour ? airOver(hour, latLon(at), msOf(t)) : null;
      }
    };
    const { overGround } = S.route;
    const options = { speed, overGround, limits: limitsNow(), launch, ...zonesOf(points) };
    const flown = flyRoute(points, start, options, country);
    return isLoading ? null : flown;
  });
}
/** The open route from the current time. */
export const routeNow = (): Flight | null => flight(S.route.points, S.t);
/** The verdict of a line from the current time, also while it is loading and without data. */
export const verdictAlong = (points: readonly Pos[]): Settled =>
  flight(points, S.t) ?? (awaited(points)?.state === 'blank' ? NO_CALL : WAITING);
/** Time of the landing. */
export const landsAt = ({ times }: Flight): number => times.at(-1)!;
