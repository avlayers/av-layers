/** The verdict of a saved line for its list: from map data at a few points of the line, each at the hour it is reached. */
import { known, type Standing } from '@av/feed';
import {
  airOver,
  distance,
  flyRoute,
  latLon,
  lengthOf,
  NO_CALL,
  stopsOn,
  takeoff,
  openCall,
  WAITING,
  type Country,
  type Pos,
  type Settled
} from '@av/pilot';
import type { Hour } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { minBy } from '@av/sky/math';
import { assessHour } from '../core/assessment.ts';
import { fullHour } from '../core/clock.ts';
import { chosen, feed } from '../core/feed.ts';
import { limitsNow } from '../core/limits.ts';
import { S } from '../core/state.ts';
import { launchOfTurnpoint } from '../core/placeat.ts';
import { flightKey, zonesOf } from './flight.ts';

/** Distance between two points, m, and the greatest number of them. */
const EVERY_M = 7000;
const MAX_STOPS = 8;

function hourOn(place: Standing, ms: number): Hour | null | undefined {
  const hours = known(feed().hoursAt([place], ms, chosen()));
  return hours && hours[0];
}
function judge(points: readonly Pos[]): Settled {
  const { speed, overGround } = S.route;
  const length = lengthOf(points);
  const every = Math.max(EVERY_M, length / (MAX_STOPS - 1));
  const launch = known(launchOfTurnpoint(points[0]!));
  if (launch === undefined) return WAITING;
  const stops = stopsOn(points, every).map((at, i) => {
    const hours = Math.min(i * every, length) / speed / 3600;
    return { at, hour: hourOn((i === 0 && launch) || latLon(at), fullHour(S.t + hours)) };
  });
  if (stops.some(({ hour }) => hour === undefined)) return WAITING;
  if (stops.every(({ hour }) => hour === null)) return NO_CALL;
  const nearest = (at: Pos) => minBy(stops, one => distance(one.at, at))!;
  const country: Country = {
    groundAt: at => nearest(at).hour?.ground ?? null,
    airAt(at) {
      const { at: near, hour } = nearest(at);
      /* the weather between the points is not known, so only a no is certain */
      return hour ? airOver({ ...hour, rough: true }, latLon(near)) : null;
    }
  };
  const start = launch ? takeoff(assessHour(launch, { hour: stops[0]!.hour }).call) : openCall('start-unchecked');
  const options = { speed, overGround, wing: S.wing, limits: limitsNow(), launch: start, ...zonesOf(points) };
  return flyRoute(points, S.t, options, country);
}
const calls = new Cache<string, Settled>(60);
export const briefCall = (points: readonly Pos[]): Settled =>
  calls.of(`${flightKey(points, S.route.speed)}|${S.t.toFixed(2)}`, () => judge(points));
