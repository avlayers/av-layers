/** The hours of a route on the time bar: the verdict of a start at each hour, and the mean lift along the way. */
import { LOADING } from '@av/feed';
import { latLon, type Flight } from '@av/pilot';
import { factsAt } from '../core/assessment.ts';
import { barFrom, NO_BAR, offerOf, type Bar } from '../core/bar.ts';
import { provideBars } from '../core/bars.ts';
import { flightBars } from '../core/flightbars.ts';
import { S } from '../core/state.ts';
import { awaited, flight, flightKey, selectedPlace } from './flight.ts';

const mean = (values: readonly number[]): number => values.reduce((sum, one) => sum + one, 0) / values.length;
/** `ground` is the one at the start, m above the sea. */
function liftAlong({ stretches }: Flight, ground: number) {
  const depths = stretches.map(one => Math.max(0, (one.top ?? 0) - (one.ground ?? 0)));
  return { climb: mean(stretches.map(({ air }) => air?.hour.lift.climb ?? 0)), top: ground + mean(depths) };
}
function barAt(start: number): Bar {
  const { points } = S.route;
  const flown = flight(points, start);
  if (!flown) return NO_BAR;
  const ground = flown.stretches[0]!.ground ?? 0;
  const known = factsAt(points[0]!, ground, start);
  return barFrom(flown, known && offerOf(known, ground, liftAlong(flown, ground)));
}
const days = flightBars({
  keyOf: () => flightKey(S.route.points, S.route.speed),
  barAt,
  awaited: () => (flight(S.route.points, S.t) ? null : (awaited(S.route.points) ?? LOADING)),
  isDragged: () => S.route.isDragged
});
provideBars('route', {
  bars: days.on,
  name: () => 'Start',
  place: () => latLon(S.route.points[0]!),
  now: () => barAt(S.t),
  passing: () => selectedPlace()?.t ?? null,
  has: () => S.route.points.length > 1
});
export const forgetDays = days.forget;
