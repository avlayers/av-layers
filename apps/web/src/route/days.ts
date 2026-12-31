/** The hours of a route on the time bar: the verdict of a start at each hour, and the mean lift along the way. */
import { LOADING } from '@av/feed';
import { latLon } from '@av/pilot';
import { mean } from '@av/air/math';
import { factsAt } from '../core/assessment.ts';
import { barFrom, NO_BAR, offerOf, type Bar } from '../core/bar.ts';
import { provideBars } from '../core/bars.ts';
import { flightBars } from '../core/flightbars.ts';
import { stableOrigin } from '../core/forecast.ts';
import { S } from '../core/state.ts';
import { inViewRoute } from './commands.ts';
import { awaited, climbOn, flight, flightKey, selectedPlace } from './flight.ts';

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
provideBars('route', {
  bars: days.on,
  name: () => 'Start',
  place: () => latLon(stableOrigin(S.route.points)!),
  now: () => barAt(S.t),
  passing: () => selectedPlace()?.t ?? null,
  has: () => S.route.points.length > 1 && !(S.page === 'xc' && !inViewRoute())
});
export const forgetDays = days.forget;
