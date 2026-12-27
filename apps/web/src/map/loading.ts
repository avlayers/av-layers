/** What the map draws at an hour, and what of the screen is still loading. */
import { lackOf, type Reading } from '@av/feed';
import { forecastPlace } from '../core/bars.ts';
import { weekOf } from '../core/forecast.ts';
import { shownLayer } from '../core/state.ts';
import { isMapHidden } from '../parts/pane/index.ts';
import { layerAt } from './fields.ts';
import { drawnOverlays, OVERLAY_INFO } from './overlays.ts';
import { mapHour } from './tools.ts';

/** The data of the layer and of the overlays. Reading them loads them. */
export function readMap(t = mapHour()): readonly Reading<unknown>[] {
  if (isMapHidden()) return [];
  const layer = shownLayer();
  const overlays = drawnOverlays().flatMap(id => OVERLAY_INFO[id].from(t));
  return layer ? [layerAt(layer, t), ...overlays] : overlays;
}
const isLoading = (reading: Reading<unknown>): boolean => lackOf(reading)?.state === 'loading';
/** The map, or the forecast of the place whose hours the time bar has. */
export function isScreenLoading(): boolean {
  const place = forecastPlace();
  return !place || isLoading(weekOf(place)) || readMap().some(isLoading);
}
