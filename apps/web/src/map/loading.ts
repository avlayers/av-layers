/** What of the screen is still loading. */
import { lackOf, type Reading } from '@av/feed';
import { forecastPlace } from '../core/bars.ts';
import { weekOf } from '../core/forecast.ts';
import { shownLayer } from '../core/state.ts';
import { layerReading } from './fields.ts';
import { drawnOverlays, overlayLack } from './overlays.ts';

const isLoading = (lack: Reading<never> | null): boolean => lack?.state === 'loading';
function isMapLoading(): boolean {
  const layer = shownLayer();
  if (layer && isLoading(lackOf(layerReading(layer)))) return true;
  return drawnOverlays().some(id => isLoading(overlayLack(id)));
}
/** The map, or the forecast of the place whose hours the time bar has. */
export function isScreenLoading(): boolean {
  const place = forecastPlace();
  return !place || isLoading(lackOf(weekOf(place))) || isMapLoading();
}
