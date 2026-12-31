/** The hours of a route on the time bar: the verdict of a start at each hour, and the mean lift along the way. */
import { LOADING } from '@av/feed';
import { mean } from '@av/air/math';
import { barFrom, NO_BAR, offerOf, type Bar } from '../bar.ts';
import { factsAt } from '../assessment.ts';
import { flightBars } from '../flightbars.ts';
import { S } from '../state.ts';
import { stableOrigin } from '../forecast.ts';
import { awaited, climbOn, flight, flightKey } from './flight.ts';

function barAt(start: number): Bar {
  const { points } = S.route;
  const flown = flight(points, start);
  if (!flown) return NO_BAR;
  const ground = flown.stretches[0]!.ground ?? 0;
  const known = factsAt(stableOrigin(points)!, ground, start);
  const climbs = known ? flown.stretches.filter(one => climbOn(one) !== null) : [];
  const depth = mean(climbs.map(one => Math.max(0, (one.top ?? 0) - (one.ground ?? 0))));
  return barFrom(
    flown,
    known && offerOf(known, ground, { climb: mean(climbs.map(climbOn)), top: depth === null ? null : ground + depth })
  );
}
const days = flightBars({
  keyOf: () => flightKey(S.route.points),
  barAt,
  awaited: () => (flight(S.route.points, S.t) ? null : (awaited(S.route.points) ?? LOADING)),
  isDragged: () => S.route.isDragged
});
export const routeBars = days.on;
export const routeBarNow = (): Bar => barAt(S.t);
export const forgetRouteDays = days.forget;
