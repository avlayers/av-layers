/** Loads the hour next to the current one in advance, on the side time was last moved to. */
import { msOf } from '../core/clock.ts';
import { chosen, viewFeed } from '../core/feed.ts';
import { launchHoursReading } from '../core/launchhours.ts';
import { isSavingData } from '../core/net.ts';
import { barHour, dayOf, firstHour, lastHour } from '../core/time.ts';
import { viewBox } from '../core/view.ts';
import { isScreenLoading } from './loading.ts';
import { mapHour } from './tools.ts';

type Step = 1 | -1;
/** Beyond the ends of a day it is the last hour of the previous day or the first of the next. */
export function nextHour(t: number, step: Step): number {
  const hour = barHour(t) + step;
  const midnight = dayOf(t) * 24;
  if (hour > lastHour()) return midnight + 24 + firstHour();
  return hour < firstHour() ? midnight - 24 + lastHour() : midnight + hour;
}
let before = NaN;
let step: Step = 1;
/** Runs in every frame of the map. Waits for everything on the screen, and does not go on after a failure. */
export function lookAhead(): void {
  const t = mapHour();
  if (t !== before) {
    step = t < before ? -1 : 1;
    before = t;
  }
  if (isSavingData() || launchHoursReading(t).state !== 'ready' || isScreenLoading()) return;
  viewFeed().launchHours(viewBox(), msOf(nextHour(t, step)), chosen());
}
