/** The Ridge Field's lazy entry: a map channel drawing [ridge-field.ts](ridge-field.ts) on Climb's ramp, and its key. */
import { computed, signal } from '@preact/signals';
import { FieldMapSource } from '@av/client';
import { WindDataSource } from '@av/client/wind';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Services } from '../../app/services';
import type { MapChannel } from '../../channels/channel';
import type { PreviewStore } from '../../stores/app-store';
import { sampleStops } from '../../themes/palette';
import { installRidgeField } from './ridge-field';
import { CLIMB } from './ridge-status';
import { RIDGE_BUILD } from './ridge-release';

export { ridgeLegend } from './ridge-key';

/** Draws while Ridge is picked and the Field switch is on, unless peek or Glide (`glide`) hides the Field. */
export function installRidge({ map, apiBaseUrl, view, services, glide, onFailed }: {
  map: MapLibreMap; apiBaseUrl: string; view: PreviewStore['view']; services: Services; glide: () => boolean; onFailed: (failed: boolean) => void;
}): MapChannel {
  // One colour means one net climb on Climb and Ridge.
  const top = CLIMB.range[1], ramp = new Uint8Array(256 * 4), active = signal(false);
  for (let i = 0; i < 256; i++) sampleStops(CLIMB.stops.stone, i / 255 * top, ramp, i * 4);
  const wind = new WindDataSource(apiBaseUrl, { cache: services.windCache, request: services.forecastScheduler.request, budget: services.preparationBudget, priority: 'foreground' });
  const stop = installRidgeField({
    map, apiBaseUrl, ridgeBuild: RIDGE_BUILD, active, ramp, rampTopMps: top, onFailed, wind,
    build: computed(() => view.forecast.value.expired ? null : view.forecast.value.build),
    frame: computed(() => view.forecast.value.selectedFrame),
    field: new FieldMapSource({ ...services.mapSource })
  });
  return {
    update() { const intent = view.intent.peek(); active.value = intent.ridge && intent.liftVisible && !intent.peeking && !glide(); },
    clear() {},
    destroy() { stop(); wind.dispose(); }
  };
}
