/** What the map draws at an hour, and what of the screen is still loading. */
import { lackOf, LOADING, whole, type Reading } from '@av/feed';
import {
  forecastPlace,
  isMapCovered,
  isMapMoving,
  isMeteredLink,
  isSavingData,
  S,
  shownLayer,
  viewBox,
  weekOf
} from '@av/state';
import { overlay } from './overlay.ts';
import { isMapHidden } from '../parts/pane/index.ts';
import { heightKey, layerAt, windReading, xcHour, xcKey } from './fields.ts';
import { drawnOverlays, OVERLAY_INFO } from './overlays.ts';
import { mapHour } from './tools.ts';

export const isFlatMapVisible = (): boolean => !isMapHidden() && !isMapCovered();
const needsWeather = (): boolean =>
  !!shownLayer() || S.map.meeting || S.map.rain || S.map.cloud || (S.map.wind && S.map.flow);

/** Preloaded alongside the live feed. A loaded renderer also clears trails when wind is turned off. */
const weather = overlay(() => import('./weather.ts').then(m => m.WEATHER));
export const weatherOverlay = (visible: boolean) => weather.prepare(visible && needsWeather());

/** The inputs shared by all hours of a map read. Changing one retires speculative loads. */
export function mapInputs() {
  const metered = isMeteredLink();
  const layer = shownLayer();
  const key = [
    ...viewBox(),
    S.model,
    metered,
    layer,
    layer === 'xc' ? xcKey() : '',
    heightKey(),
    ...drawnOverlays()
  ].join();
  return { key, metered };
}

/** The data of the layer and of the overlays. Reading them loads them. */
export function readMap(t?: number): readonly Reading<unknown>[] {
  if (isMapHidden()) return [];
  const at = t ?? mapHour();
  const layer = shownLayer();
  // Request the colour field first so its tiles lead the packs of this frame.
  const colour = layer && (layer !== 'xc' || t === undefined) ? layerAt(layer, layer === 'xc' ? xcHour() : at) : null;
  const overlays = drawnOverlays().flatMap(id => OVERLAY_INFO[id].from(at));
  return colour ? [colour, ...overlays] : overlays;
}
export const isLoading = (reading: Reading<unknown>): boolean => lackOf(reading)?.state === 'loading';
/** The map can prepare its neighbours while the rest of the time bar fills in. */
export function isMapLoading(screen: readonly Reading<unknown>[]): boolean {
  return screen.some(isLoading) || (isFlatMapVisible() && needsWeather() && !weather.value);
}
/** The map, or the forecast of the place whose hours the time bar has. */
export function isScreenLoading(): boolean {
  const place = forecastPlace();
  return !place || isLoading(weekOf(place)) || isMapLoading(readMap());
}

/** During Play, keep one next hour in flight. Data saver loads only its wind until selection. */
export function playWind(next: number): Reading<unknown> {
  if (isMapMoving()) return LOADING;
  const wind = whole(windReading());
  if (wind.state !== 'ready') return wind;
  if (!isSavingData()) readMap(next);
  return whole(windReading(next));
}
