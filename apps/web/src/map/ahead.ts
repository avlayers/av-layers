/** The hour after this one loads before anybody turns to it, on the side the clock was last turned to: the marks of the map are then there at once. */
import { isSparse } from '../core/net.ts';
import { S } from '../core/state.ts';
import { dayOf, FIRST_HOUR, hourOf, LAST_HOUR } from '../core/time.ts';
import { chosen, feed, msOf, viewBox } from '../core/world.ts';

type Step = 1 | -1;
/** Over the edge of a day it is the last hour of the one before, or the first of the next. */
export function nextHour(t: number, step: Step): number {
  const hour = Math.round(hourOf(t)) + step;
  const midnight = dayOf(t) * 24;
  if (hour > LAST_HOUR) return midnight + 24 + FIRST_HOUR;
  return hour < FIRST_HOUR ? midnight - 24 + LAST_HOUR : midnight + hour;
}
let before = NaN;
let step: Step = 1;
/** Called with every drawing of the map; `waits` while the hour on the screen is not all there itself. */
export function lookAhead(waits: boolean): void {
  if (S.t !== before) {
    step = S.t < before ? -1 : 1;
    before = S.t;
  }
  if (!waits && !isSparse()) feed().launchHours(viewBox(), msOf(nextHour(S.t, step)), chosen());
}
