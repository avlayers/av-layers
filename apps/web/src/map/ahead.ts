/** Loads the next hour of the map in advance, on the side time was last moved to. */
import { hasFailed } from '@av/feed';
import { isSavingData } from '../core/net.ts';
import { S, shownLayer } from '../core/state.ts';
import { barHour, dayOf, firstHour, lastHour, weekDays } from '../core/time.ts';
import { isMapMoving, viewBox } from '../core/view.ts';
import { heightKey, xcKey } from './fields.ts';
import { isScreenLoading, readMap } from './loading.ts';
import { drawnOverlays } from './overlays.ts';
import { mapHour } from './tools.ts';

type Step = 1 | -1;
/** Beyond the ends of a day it is the last hour of the previous day or the first of the next, and null beyond those of the time bar. */
export function nextHour(t: number, step: Step): number | null {
  const hour = barHour(t) + step;
  const day = dayOf(t);
  if (hour >= firstHour() && hour <= lastHour()) return day * 24 + hour;
  const beside = day + step;
  if (!weekDays(day).includes(beside)) return null;
  return beside * 24 + (step > 0 ? firstHour() : lastHour());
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
  if (isSavingData() || isMapMoving()) return;
  const next = nextHour(t, step);
  if (next === null) return;
  const layer = shownLayer();
  const wanted = [
    ...viewBox(),
    next,
    S.model,
    layer,
    layer === 'xc' ? xcKey() : '',
    heightKey(),
    ...drawnOverlays()
  ].join();
  if (wanted !== ahead && (isScreenLoading() || readMap().some(hasFailed))) return;
  ahead = wanted;
  readMap(next);
}
