/** Loads the hour next to the current one in advance, on the side time was last moved to. */
import { msOf } from '../core/clock.ts';
import { chosen, feed } from '../core/feed.ts';
import { isSavingData } from '../core/net.ts';
import { S } from '../core/state.ts';
import { dayOf, FIRST_HOUR, hourOf, LAST_HOUR } from '../core/time.ts';
import { viewBox } from '../core/view.ts';

type Step = 1 | -1;
/** Beyond the ends of a day it is the last hour of the previous day or the first of the next. */
export function nextHour(t: number, step: Step): number {
  const hour = Math.round(hourOf(t)) + step;
  const midnight = dayOf(t) * 24;
  if (hour > LAST_HOUR) return midnight + 24 + FIRST_HOUR;
  return hour < FIRST_HOUR ? midnight - 24 + LAST_HOUR : midnight + hour;
}
let before = NaN;
let step: Step = 1;
/** Runs in every frame of the map. `waits`: the current hour is still loading. */
export function lookAhead(waits: boolean): void {
  if (S.t !== before) {
    step = S.t < before ? -1 : 1;
    before = S.t;
  }
  if (!waits && !isSavingData()) feed().launchHours(viewBox(), msOf(nextHour(S.t, step)), chosen());
}
