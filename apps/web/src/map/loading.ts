/** What the map draws at an hour, and what of the screen is still loading. */
import { lackOf, LOADING, whole, type Reading } from '@av/feed';
import {
  forecastPlace,
  isMapCovered,
  isMapMoving,
  isSavingData,
  lazyUntilLoaded,
  loaded,
  S,
  shownLayer,
  weekOf
} from '@av/state';
import { isMapHidden } from '../parts/pane/index.ts';
import { layerAt, windReading, xcHour } from './fields.ts';
import { drawnOverlays, OVERLAY_INFO } from './overlays.ts';
import { mapHour } from './tools.ts';

export const isFlatMapVisible = (): boolean => !isMapHidden() && !isMapCovered();
const needsWeather = (): boolean => S.map.rain || S.map.cloud || (S.map.wind && S.map.flow);

/** Preloaded alongside the live feed. A loaded renderer also clears trails when wind is turned off. */
const weather = lazyUntilLoaded(() => import('./weather.ts').then(({ drawWeather }) => drawWeather));
export const weatherOverlay = () => weather.value ?? (needsWeather() ? loaded(weather) : null);

/** The data of the layer and of the overlays. Reading them loads them. */
export function readMap(t?: number): readonly Reading<unknown>[] {
  if (isMapHidden()) return [];
  const at = t ?? mapHour();
  const layer = shownLayer();
  const overlays = drawnOverlays().flatMap(id => OVERLAY_INFO[id].from(at));
  if (!layer || (layer === 'xc' && t !== undefined)) return overlays;
  return [layerAt(layer, layer === 'xc' ? xcHour() : at), ...overlays];
}
export const isLoading = (reading: Reading<unknown>): boolean => lackOf(reading)?.state === 'loading';
/** The map, or the forecast of the place whose hours the time bar has. */
export function isScreenLoading(): boolean {
  const place = forecastPlace();
  return (
    !place ||
    isLoading(weekOf(place)) ||
    readMap().some(isLoading) ||
    (isFlatMapVisible() && needsWeather() && !weather.value)
  );
}

/** During Play, keep one next hour in flight. Data saver loads only its wind until selection. */
export function playWind(next: number): Reading<unknown> {
  if (isMapMoving()) return LOADING;
  const wind = whole(windReading());
  if (wind.state !== 'ready') return wind;
  if (!isSavingData()) readMap(next);
  return whole(windReading(next));
}
