/** The hours of a route on the time bar: the verdict of a start at each hour, and the mean lift along the way. */
import { LOADING } from '@av/feed';
import { latLon, type Flight } from '@av/pilot';
import { mean } from '@av/sky/math';
import { factsAt } from '../core/assessment.ts';
import { barFrom, NO_BAR, offerOf, type Bar } from '../core/bar.ts';
import { provideBars } from '../core/bars.ts';
import { flightBars } from '../core/flightbars.ts';
import { stableOrigin } from '../core/forecast.ts';
import { S } from '../core/state.ts';
import { awaited, climbOn, flight, flightKey, selectedPlace } from './flight.ts';

/** The mean lift where it is known. `ground` is the one at the start, m above the sea. */
function liftAlong({ stretches }: Flight, ground: number) {
  const known = stretches.filter(one => climbOn(one) !== null);
  const depth = mean(known.map(one => Math.max(0, (one.top ?? 0) - (one.ground ?? 0))));
  return { climb: mean(known.map(climbOn)), top: depth === null ? null : ground + depth };
}
function barAt(start: number): Bar {
  const { points } = S.route;
  const flown = flight(points, start);
  if (!flown) return NO_BAR;
  const ground = flown.stretches[0]!.ground ?? 0;
  const known = factsAt(stableOrigin(points)!, ground, start);
  return barFrom(flown, known && offerOf(known, ground, liftAlong(flown, ground)));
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
  has: () => S.route.points.length > 1
});
export const forgetDays = days.forget;
