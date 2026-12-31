/** The verdict of a saved line for its list: from map data at a few points, each at the hour it is reached, over a coarse terrain. */
import { known, type Standing } from '@av/feed';
import {
  airOver,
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
  // Rounding the spacing can put an extra stop just before the goal.
  const places = stopsOn(points, every).slice(0, MAX_STOPS);
  const stops = places.map((at, i) => {
    const last = i === places.length - 1;
    const metres = last ? length : i * every;
    const place = (i === 0 && launch) || latLon(last ? points.at(-1)! : at);
    return { metres, hour: hourOn(place, fullHour(S.t + metres / speed / 3600)) };
  });
  const relief = known(reliefOf(points, GRID));
  if (relief === undefined || stops.some(({ hour }) => hour === undefined)) return WAITING;
  if (!relief || stops.every(({ hour }) => hour === null)) return callWithout(feed().online);
  const country: Country = {
    groundAt: at => relief.at(...at),
    airAt(at, _t, metres) {
      const { hour } = minBy(stops, one => Math.abs(one.metres - metres))!;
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
