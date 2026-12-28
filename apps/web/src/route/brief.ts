/** The verdict of a saved line for its list: from map data at a few points, each at the hour it is reached, over a coarse terrain. */
import { known, type Standing } from '@av/feed';
import {
  airOver,
  distance,
  flyRoute,
  latLon,
  lengthOf,
  stopsOn,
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
import { chosen, dataVersion, feed } from '../core/feed.ts';
import { callWithout } from '../core/lack.ts';
import { limitsNow } from '../core/limits.ts';
import { ownSpeed, S } from '../core/state.ts';
import { launchOfTurnpoint } from '../core/placeat.ts';
import { flightKey, reliefOf, zonesOf } from './flight.ts';

/** Distance between two points, m, and the greatest number of them. */
const EVERY_M = 7000;
const MAX_STOPS = 8;
/** Resolution of the terrain, m. Routes of one region share its tiles. */
const GRID = 250;

function hourOn(place: Standing, ms: number): Hour | null | undefined {
  const hours = known(feed().hoursAt([place], ms, chosen()));
  return hours && hours[0];
}
function judge(points: readonly Pos[]): Settled {
  const { speed, overGround } = ownSpeed(S);
  const length = lengthOf(points);
  const every = Math.max(EVERY_M, length / (MAX_STOPS - 1));
  const launch = known(launchOfTurnpoint(points[0]!));
  if (launch === undefined) return WAITING;
  const stops = stopsOn(points, every).map((at, i) => {
    const hours = Math.min(i * every, length) / speed / 3600;
    return { at, hour: hourOn((i === 0 && launch) || latLon(at), fullHour(S.t + hours)) };
  });
  const relief = known(reliefOf(points, GRID));
  if (relief === undefined || stops.some(({ hour }) => hour === undefined)) return WAITING;
  if (!relief || stops.every(({ hour }) => hour === null)) return callWithout(feed().online);
  const nearest = (at: Pos) => minBy(stops, one => distance(one.at, at))!;
  const country: Country = {
    groundAt: at => relief.at(...at),
    airAt(at) {
      const { hour } = nearest(at);
      /* the weather between the points is not known, so only a no is certain */
      return hour ? airOver({ ...hour, rough: 'nearby' }, latLon(at)) : null;
    }
  };
  const start = launch ? assessHour(launch, stops[0]!.hour).call : openCall('start-unchecked');
  const options = { speed, overGround, wing: S.wing, limits: limitsNow(), launch: start, ...zonesOf(points) };
  return flyRoute(points, S.t, options, country);
}
const calls = new Cache<string, Settled>(60);
export const briefCall = (points: readonly Pos[]): Settled => {
  const own = ownSpeed(S);
  return calls.of(
    [flightKey(points), own.speed.toFixed(2), own.overGround, dataVersion(), S.t.toFixed(2)].join('|'),
    () => judge(points)
  );
};
