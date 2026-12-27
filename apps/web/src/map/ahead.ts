/** Loads the next hour of the map in advance, on the side time was last moved to. */
import { hasFailed } from '@av/feed';
import { isSavingData } from '../core/net.ts';
import { S, shownLayer } from '../core/state.ts';
import { barHour, dayOf, firstHour, lastHour } from '../core/time.ts';
import { viewBox } from '../core/view.ts';
import { heightKey } from './fields.ts';
import { isScreenLoading, readMap } from './loading.ts';
import { drawnOverlays } from './overlays.ts';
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
/** What loads in advance: the hour of a view with its layer and overlays. */
let ahead = '';
/** Runs in every frame of the map. Begins after everything on the screen has loaded, and not after a failure. */
export function lookAhead(): void {
  const t = mapHour();
  if (t !== before) {
    step = t < before ? -1 : 1;
    before = t;
  }
  if (isSavingData()) return;
  const next = nextHour(t, step);
  const wanted = [...viewBox(), next, S.model, shownLayer(), heightKey(), ...drawnOverlays()].join();
  if (wanted !== ahead && (isScreenLoading() || readMap().some(hasFailed))) return;
  ahead = wanted;
  readMap(next);
}
