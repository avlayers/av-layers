/** The hours of a route on the time bar: the verdict and the mean lift of a start at each hour. */
import { LOADING } from '@av/feed';
import { barFrom, NO_BAR, skyIn, tallFor, type Bar } from '../core/bar.ts';
import { provideBars } from '../core/bars.ts';
import { flightBars } from '../core/flightbars.ts';
import { S } from '../core/state.ts';
import { awaited, flight, flightKey } from './flight.ts';

function barAt(start: number): Bar {
  const flown = flight(S.route.points, start);
  if (!flown) return NO_BAR;
  const depths = flown.stretches.map(({ ground, top }) => Math.max(0, (top ?? 0) - (ground ?? 0)));
  const room = depths.reduce((sum, one) => sum + one, 0) / depths.length;
  return barFrom(flown, tallFor(room), skyIn(flown.stretches[0]!.air?.hour ?? null));
}
const days = flightBars({
  keyOf: () => flightKey(S.route.points, S.route.speed),
  barAt,
  awaited: () => (flight(S.route.points, S.t) ? null : (awaited(S.route.points) ?? LOADING)),
  isDragged: () => S.route.isDragged
});
provideBars('route', { bars: days.on, now: () => barAt(S.t), has: () => S.route.points.length > 1 });
export const forgetDays = days.forget;
