/** The open route: calculates it with @av/pilot from the state, the forecast, the ground and the airspace, and caches the result. */
import { lackOf, LOADING, missing, valueOf, XC_POLAR_WINGS, type Along, type Reading } from '@av/feed';
import {
  boxOf,
  flyRoute,
  GROUND_CELL,
  latLon,
  lengthOf,
  NO_CALL,
  passingAt,
  placeOn,
  SAME,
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
import { Cache } from '@av/air/cache';
import { minBy } from '@av/air/math';
import {
  activeSchedule,
  assessAt,
  callWithout,
  canShowForecast,
  alongPath,
  clockNow,
  countryOf,
  dataVersion,
  dayOf,
  feed,
  forecastHourMs,
  isOffline,
  knownZones,
  launchOfTurnpoint,
  limitsKey,
  limitsNow,
  lineKey,
  msOf,
  runAt,
  S,
  stableOrigin,
  timeOf,
  unscheduledSpeed,
  type ScheduledRoute
} from '@av/state';
import { toolsFor, type Arrival } from './arrival.ts';
import { slopeAt } from '../places/slope.ts';

/** The start of the open route. */
const startNow = (): number => timeOf('route');
/** Effective route speed and wind mode at `start` (reverts to pilot's own speed when an XC schedule is viewed at another time/run). */
export const routeSpeedNow = (points = S.route.points, start = startNow(), route: ScheduledRoute = S.route) => {
  const first = route.scheduledRun !== null ? stableOrigin(points) : undefined;
  const schedule = activeSchedule(route, msOf(start), first ? runAt(latLon(first), start) : null, S.model);
  const { speed, overGround } = schedule ? route : unscheduledSpeed(route);
  return { speed, overGround, schedule };
};
export const speedNow = (points = S.route.points, start = startNow()): number => routeSpeedNow(points, start).speed;
/** Margin around a line that is loaded, world units. */
const MARGIN = 60;
export const reliefOf = (points: readonly Pos[], grid = GROUND_CELL): Reading<Relief> =>
  feed().relief(boxOf(points, MARGIN), grid);
/**
 * While the line is dragged the forecast stays the one of the line before, so the movement needs no requests. A route that is not open needs
 * only the day of its start.
 */
function airOf(points: readonly Pos[], offered: number | null = null): Reading<Along> {
  if (offered !== null) return alongPath(points, offered, true);
  const { beforeDrag } = S.route;
  const line = beforeDrag && points === S.route.points ? beforeDrag.points : points;
  if (beforeDrag && line.length < 2) return LOADING;
  return alongPath(line, startNow());
}
/** The data of a line that is still missing; null once it is complete. */
export const awaited = (points: readonly Pos[]): Reading<never> | null => missing(reliefOf(points), airOf(points));
export const airspaceOf = (points: readonly Pos[]) => feed().airspace(boxOf(points, MARGIN));
export const zonesOf = (points: readonly Pos[]) => knownZones(airspaceOf(points));

/** The verdict of the launch or the slope where a line starts. Undefined while it is loading. */
function startCall(at: Pos, t: number, relief: Relief): Settled | undefined {
  const { beforeDrag } = S.route;
  /* a start that is dragged passes many places, each with its own forecast */
  if (beforeDrag && at === S.route.points[0] && at !== beforeDrag.points[0]) return openCall('start-unchecked');
  const launch = launchOfTurnpoint(at);
  if (launch.state === 'loading') return undefined;
  const place = valueOf(launch) ?? slopeAt(at, relief);
  if (!place) return NO_CALL;
  const { call } = assessAt(place, msOf(t));
  if (call.waiting) return undefined;
  /* without the list there can be a launch that is closed */
  return launch.state === 'ready' ? call : settle([call, openCall('start-unchecked')]);
}

const f2 = (n: number): string => n.toFixed(2);
/** What a flight depends on apart from its start and the data. The weather between the profiles is loaded for the open day only. */
export const flightKey = (points: readonly Pos[], r: ScheduledRoute = S.route, open = startNow()): string => {
  const w = S.wing;
  const sr = r.scheduledRun;
  return [
    lineKey(points),
    ...[r.speed, w.speed, ...(r.own ? [r.own.speed] : []), ...(r.legSpeeds ?? [])].map(f2),
    r.overGround,
    r.own?.overGround,
    r === S.route && S.route.beforeDrag !== null,
    r.launchDwellS,
    r.scheduledStartMs,
    sr && `${sr.model}:${sr.cycle}:${sr.buildId ?? ''}`,
    r.scheduledPolar,
    w.ratio,
    w.sink,
    S.model,
    limitsKey(),
    dayOf(open)
  ].join('|');
};
/** More than the hours of a day and the open flight; the bars keep their own. A time revisited after 40 others is flown again. */
const flights = new Cache<string, Flight>(40);
/** Of the routes in the XC finder. They keep their forecasts, so they are few. */
const offers = new Cache<string, Flight>(16);
function readLine(points: readonly Pos[], offered: number | null) {
  return { relief: reliefOf(points), air: airOf(points, offered), airspace: airspaceOf(points) };
}
/** Read the visible line and launch every draw. Only the flight calculation can outlive those requests. */
function flightFrom(
  points: readonly Pos[],
  start: number,
  route: ScheduledRoute,
  data: ReturnType<typeof readLine>
): Flight | null {
  const relief = valueOf(data.relief);
  const air = valueOf(data.air);
  const launch = relief && startCall(points[0]!, start, relief);
  if (!relief || !air || !launch) return null;
  const { speed, overGround, schedule } = routeSpeedNow(points, start, route);
  const options = {
    speed,
    overGround,
    ...(schedule && {
      legSpeeds: schedule.legSpeeds,
      launchDwellS: schedule.launchDwellS,
      polarWing: XC_POLAR_WINGS[schedule.polar]
    }),
    wing: S.wing,
    limits: limitsNow(),
    launch,
    ...knownZones(data.airspace)
  };
  const make = (): Flight | null => {
    const country = countryOf(relief, air);
    const flown = flyRoute(points, start, options, country);
    return country.isLoading() ? null : flown;
  };
  const open = route === S.route;
  const key = [flightKey(points, route, open ? startNow() : start), f2(start)].join('|');
  if (open) return flights.of(key, make, [dataVersion()]);
  return offers.of(key, make, [air, valueOf(data.airspace), relief, launch.verdict, launch.reason, launch.soft]);
}
/** The open flight. Null while the ground or forecast is loading or missing. */
export function flight(points: readonly Pos[], start: number): Flight | null {
  if (points.length < 2) return null;
  return flightFrom(points, start, S.route, readLine(points, null));
}
/** The climb rate on a part of a flight, m/s; null if it is not known. */
export const climbOn = ({ air }: Flight['stretches'][number]): number | null => air?.hour.lift.climb ?? null;
/** The open route from its start. */
export const routeNow = (): Flight | null => flight(S.route.points, startNow());
/** The verdict without a flight, by what is missing. */
const callFor = (lack: Reading<never> | null): Settled =>
  lack?.state === 'blank' ? callWithout(!isOffline(lack)) : WAITING;
/** The verdict of a line from that time, also while it is loading and without data. */
export function verdictAlong(points: readonly Pos[]): Settled {
  const lack = awaited(points);
  return flight(points, startNow()) ?? callFor(lack);
}
/**
 * The verdict that a route has once it is open. It waits for all data, because a part of them can give another verdict. A whole list of them
 * is on the screen while the map loads, so each is kept until its own data change. A change of the run at the start changes `air`.
 */
export function verdictOffered(route: ScheduledRoute, start: number): Settled {
  const { points } = route;
  if (points.length < 2) return WAITING;
  const data = readLine(points, start);
  if (Object.values(data).some(part => lackOf(part)?.state === 'loading')) return WAITING;
  return flightFrom(points, start, route, data) ?? callFor(missing(data.relief, data.air));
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
/** A turnpoint stays selectable while the data for the flight are missing. */
export function selectedPlace(flown = routeNow()): Arrival | null {
  const { points, selected } = S.route;
  const metres = metresNow();
  if (metres === null || !points.length) return null;
  const passed = flown && passingAt(flown, metres);
  const at = selected === null ? (passed?.at ?? placeOn(points, metres)) : points[selected];
  if (!at) return null;
  if (metres === 0) return { kind: 'departure', at, t: startNow(), z: passed?.z ?? null };
  if (!passed || !flown) {
    const kind = awaited(points)?.state === 'blank' ? 'unavailable' : 'pending';
    return { kind, at, t: null };
  }
  if (pastStall(flown, metres)) return { kind: 'stalled', at, t: null };
  return { kind: 'ready', at, t: passed.t, z: passed.z };
}
/** The live adapter for the place toolbar and its commands. */
export function selectedTools(flown = routeNow()) {
  const place = selectedPlace(flown);
  if (place?.t == null) return toolsFor(place, null, null);
  const at = latLon(place.at);
  const from = clockNow();
  const to = feed().clock(at);
  /* A provisional device clock can admit an arrival outside the destination's daylight hours. */
  if (place.kind === 'ready' && (from.lack || to.lack)) return toolsFor(place, null, null);
  const ms = forecastHourMs(from, place.t);
  if (!canShowForecast(at, to, ms)) return toolsFor(place, null, null);
  const ground = place.z === null ? null : (valueOf(reliefOf(S.route.points))?.at(...place.at) ?? null);
  return toolsFor(place, ground, ms);
}
/** Distance of the middle of a part from the start, m. */
export const middleOf = ({ metres, length }: Pick<RoutePart, 'metres' | 'length'>): number => metres + length / 2;
/** Where a part shows its reason, m from the start. Landing weather belongs at the goal. */
export function reasonAt(flown: Flight, part: RoutePart): number {
  if (part.landing?.decides) return flown.metres;
  if (part.reason !== 'airspace') return middleOf(part);
  /* a metre inside, because its ends belong to its neighbours too */
  const ends = [part.metres + 1, part.metres + part.length - 1] as const;
  return minBy(ends, metres => -(passingAt(flown, metres).z ?? 0))!;
}
/** The parts of a route with a warning, one for each reason and each airspace: first the one that decides the verdict, then along the way. */
export function warningsOn({ worst, stretches }: Flight): readonly RoutePart[] {
  const parts = [...(worst ? [worst] : []), ...stretches.filter(({ verdict }) => isWarning(verdict))];
  const all = parts.filter(({ reason }) => reason !== null);
  return all.filter((part, i) => all.findIndex(one => wayReason(one) === wayReason(part)) === i);
}
const pastStall = (flown: Flight, metres: number): boolean =>
  flown.stalledAt !== null && metres > flown.stalledAt + SAME;
/** Time at a distance from the start, h; null past a headwind stall. */
export function timeAt(flown: Flight, metres: number): number | null {
  if (pastStall(flown, metres)) return null;
  return passingAt(flown, metres).t;
}
/** Time at turnpoint `i`, h; null past a headwind stall. */
export function turnTime(flown: Flight, i: number): number | null {
  if (!i) return flown.times[0]!;
  const end = flown.stretches.findLast(({ leg }) => leg === i);
  if (end && pastStall(flown, end.metres + end.length)) return null;
  return flown.times[i] ?? null;
}
/** The name of the speed that is set. */
export const speedName = (): string => (routeSpeedNow().overGround ? 'Average ground speed' : 'Average speed');
/** Time of the landing; null if wind stops the wing on the way. */
export const landsAt = ({ times, stalledAt }: Flight): number | null => (stalledAt === null ? times.at(-1)! : null);
/** Marks a clock string with `≈` (or `about ` when `spoken`) if its arrival is rough. */
export const roughText = (text: string, rough: boolean, spoken = false): string =>
  rough ? `${spoken ? 'about ' : '≈'}${text}` : text;
