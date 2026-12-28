/** The open route: calculates it with @av/pilot from the state, the forecast, the ground and the airspace, and caches the result. */
import { LOADING, missing, valueOf, type Along, type Reading } from '@av/feed';
import {
  boxOf,
  flyRoute,
  GROUND_CELL,
  latLon,
  lengthOf,
  NO_CALL,
  passingAt,
  settle,
  openCall,
  WAITING,
  isWarning,
  wayReason,
  type Flight,
  type RoutePart,
  type Pos,
  type Relief,
  type Settled
} from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { minBy } from '@av/sky/math';
import { knownZones } from '../core/airspace.ts';
import { assessAt } from '../core/assessment.ts';
import { fullHour, msOf } from '../core/clock.ts';
import { countryOf } from '../core/country.ts';
import { chosen, dataVersion, feed } from '../core/feed.ts';
import { runAt } from '../core/forecast.ts';
import { callWithout, isOffline } from '../core/lack.ts';
import { limitsKey, limitsNow } from '../core/limits.ts';
import { effectiveRouteSpeed, lineKey } from '../core/routes.ts';
import { timeOf } from '../core/navigation.ts';
import { S } from '../core/state.ts';
import { dayOf, weatherTime } from '../core/time.ts';
import { launchOfTurnpoint } from '../core/placeat.ts';
import { slopeAt } from '../places/slope.ts';

/** The start of the open route. */
export const startNow = (): number => timeOf('route');
/** Route origin frozen to the pre-drag position while turnpoint 0 is being dragged. */
export const stableOrigin = (points: readonly Pos[]): Pos | undefined =>
  S.route.isDragged && points === S.route.points ? (S.route.history.at(-1)?.points[0] ?? points[0]) : points[0];
/** Effective route speed and wind mode at `start` (reverts to pilot's own speed when an XC schedule is viewed at another time/run). */
export const routeSpeedNow = (points = S.route.points, start = startNow()) => {
  const first = S.route.scheduledRun !== null ? stableOrigin(points) : undefined;
  return effectiveRouteSpeed(S.route, msOf(start), first ? runAt(latLon(first), start) : null, S.model);
};
export const overGroundNow = (points = S.route.points, start = startNow()): boolean =>
  routeSpeedNow(points, start).overGround;
export const speedNow = (points = S.route.points, start = startNow()): number => routeSpeedNow(points, start).speed;
/** Margin around a line that is loaded, world units. */
const MARGIN = 60;
export const reliefOf = (points: readonly Pos[], grid = GROUND_CELL): Reading<Relief> =>
  feed().relief(boxOf(points, MARGIN), grid);
/** While the line is dragged the forecast stays the one of the line before, so the movement needs no requests. */
function airOf(points: readonly Pos[]): Reading<Along> {
  const { isDragged, history } = S.route;
  const line = isDragged && points === S.route.points ? history.at(-1)!.points : points;
  if (isDragged && line.length < 2) return LOADING;
  return feed().along(line, chosen(), fullHour(startNow()));
}
/** The data of a line that is still missing; null once it is complete. */
export const awaited = (points: readonly Pos[]): Reading<never> | null => missing(reliefOf(points), airOf(points));
export const zonesOf = (points: readonly Pos[]) => knownZones(feed().airspace(boxOf(points, MARGIN)));

/** The verdict of the launch or the slope where a line starts. Undefined while it is loading. */
function startCall(at: Pos, t: number, relief: Relief): Settled | undefined {
  const { isDragged, history } = S.route;
  /* a start that is dragged passes many places, each with its own forecast */
  if (isDragged && at !== history.at(-1)?.points[0]) return openCall('start-unchecked');
  const launch = launchOfTurnpoint(at);
  if (launch.state === 'loading') return undefined;
  const place = valueOf(launch) ?? slopeAt(at, relief);
  if (!place) return NO_CALL;
  const { call } = assessAt(place, msOf(weatherTime(t)));
  if (call.waiting) return undefined;
  /* without the list there can be a launch that is closed */
  return launch.state === 'ready' ? call : settle([call, openCall('start-unchecked')]);
}

/** What a flight depends on apart from its start and the data. The weather between the profiles is loaded for the open day only. */
export const flightKey = (points: readonly Pos[]): string => {
  const {
    speed,
    overGround,
    own: routeOwn,
    isDragged,
    legSpeeds,
    launchDwellS,
    scheduledStartMs,
    scheduledRun,
    scheduledPolar
  } = S.route;
  const { ratio, speed: own, sink } = S.wing;
  const sched = [
    routeOwn ? `${routeOwn.speed.toFixed(2)}:${routeOwn.overGround}` : '',
    legSpeeds?.map(v => v.toFixed(2)).join(',') ?? '',
    launchDwellS,
    scheduledStartMs ?? '',
    scheduledRun ? `${scheduledRun.model}:${scheduledRun.cycle}:${scheduledRun.buildId}` : '',
    scheduledPolar ?? ''
  ];
  const settings = [
    speed.toFixed(2),
    overGround,
    isDragged,
    ...sched,
    ratio,
    own.toFixed(2),
    sink,
    S.model,
    limitsKey()
  ];
  return [lineKey(points), ...settings, dayOf(startNow())].join('|');
};
const flights = new Cache<string, Flight>(300);
/** The flight along a line from a start time. Null while the ground or the forecast is loading or missing. */
export function flight(points: readonly Pos[], start: number): Flight | null {
  if (points.length < 2) return null;
  return flights.of([flightKey(points), dataVersion(), start.toFixed(2)].join('|'), () => {
    const relief = valueOf(reliefOf(points));
    const air = valueOf(airOf(points));
    const launch = relief && startCall(points[0]!, start, relief);
    if (!relief || !air || !launch) return null;
    const country = countryOf(relief, air);
    const { speed, overGround, schedule } = routeSpeedNow(points, start);
    const options = {
      speed,
      overGround,
      ...(schedule
        ? {
            legSpeeds: schedule.legSpeeds,
            launchDwellS: schedule.launchDwellS,
            polarWing: schedule.polarWing
          }
        : {}),
      wing: S.wing,
      limits: limitsNow(),
      launch,
      ...zonesOf(points)
    };
    const flown = flyRoute(points, start, options, country);
    return country.isLoading() ? null : flown;
  });
}
/** The climb rate on a part of a flight, m/s; null if it is not known. */
export const climbOn = ({ air }: Flight['stretches'][number]): number | null => air?.hour.lift.climb ?? null;
/** The open route from its start. */
export const routeNow = (): Flight | null => flight(S.route.points, startNow());
/** The verdict of a line from that time, also while it is loading and without data. */
export function verdictAlong(points: readonly Pos[]): Settled {
  const lack = awaited(points);
  return flight(points, startNow()) ?? (lack?.state === 'blank' ? callWithout(!isOffline(lack)) : WAITING);
}
/** Distance of the selected place from the start, m: where the wing was moved to, or the selected turnpoint. Null without one. */
export function metresNow(): number | null {
  const { along, selected, points } = S.route;
  if (along !== null) return along;
  return selected === null ? null : lengthOf(points.slice(0, selected + 1));
}
/** The place that the wing was moved to. */
export function wingNow() {
  const { along } = S.route;
  const flown = along === null ? null : routeNow();
  return flown && passingAt(flown, along!);
}
/** A selected place: the time there, h, and the height of the wing, m above the sea; null without a forecast. */
interface RoutePlace {
  readonly at: Pos;
  readonly t: number;
  readonly z: number | null;
}
/** The selected turnpoint, or the place that the wing was moved to. */
export function selectedPlace(): RoutePlace | null {
  const { points, selected } = S.route;
  if (selected === null) return wingNow();
  const at = points[selected];
  const flown = routeNow();
  if (!at) return null;
  return { t: startNow(), z: null, ...(flown && passingAt(flown, metresNow()!)), at };
}
/** Distance of the middle of a part from the start, m. */
export const middleOf = ({ metres, length }: Pick<RoutePart, 'metres' | 'length'>): number => metres + length / 2;
/** Where a part shows its reason, m from the start. Landing weather belongs at the goal. */
export function reasonAt(flown: Flight, part: RoutePart): number {
  if (part.landing?.decides) return flown.metres;
  if (part.reason !== 'airspace') return middleOf(part);
  /* a metre inside, because its ends belong to its neighbours too */
  const ends = [part.metres + 1, part.metres + part.length - 1] as const;
  const corners = flown.way.map(([metres]) => metres).filter(metres => metres > ends[0] && metres < ends[1]);
  return minBy([...ends, ...corners], metres => -(passingAt(flown, metres).z ?? 0))!;
}
/** The parts of a route with a warning, one for each reason and each airspace: first the one that decides the verdict, then along the way. */
export function warningsOn({ worst, stretches }: Flight): readonly RoutePart[] {
  const parts = [...(worst ? [worst] : []), ...stretches.filter(({ verdict }) => isWarning(verdict))];
  const all = parts.filter(({ reason }) => reason !== null);
  return all.filter((part, i) => all.findIndex(one => wayReason(one) === wayReason(part)) === i);
}
/** The name of the speed that is set. */
export const speedName = (): string => (overGroundNow() ? 'Average ground speed' : 'Average speed');
/** Time of the landing. */
export const landsAt = ({ times }: Flight): number => times.at(-1)!;
