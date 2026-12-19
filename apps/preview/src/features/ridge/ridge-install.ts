/** The Ridge Field's lazy entry: a map channel drawing [ridge-field.ts](ridge-field.ts) on Climb's ramp, and its key. */
import { computed, signal } from '@preact/signals';
import { FieldMapSource } from '@av/client';
import { WindDataSource } from '@av/client/wind';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Services } from '../../app/services';
import type { MapChannel } from '../../channels/channel';
import { scalarLayer } from '../../layers/registry';
import type { PreviewStore } from '../../stores/app-store';
import { sampleStops } from '../../themes/palette';
import { installRidgeField } from './ridge-field';
import { RIDGE_BUILD } from './ridge-build';

export { ridgeLegend } from './ridge-key';

/** Net climb at the ramp's top (m/s): Climb's range, so one colour means one climb on both Fields. */
const RAMP_TOP_MPS = 5;

/** Draws while Ridge is picked and the Field switch is on, unless peek or Glide (`glide`) hides the Field. */
export function installRidge({ map, apiBaseUrl, view, services, glide }: {
  map: MapLibreMap; apiBaseUrl: string; view: PreviewStore['view']; services: Services; glide: () => boolean;
}): MapChannel {
  const stops = scalarLayer('thermal-velocity')!.stops.stone, ramp = new Uint8Array(256 * 4), active = signal(false);
  for (let i = 0; i < 256; i++) sampleStops(stops, i / 255 * RAMP_TOP_MPS, ramp, i * 4);
  const stop = installRidgeField({
    map, apiBaseUrl, ridgeBuild: RIDGE_BUILD, active, ramp, rampTopMps: RAMP_TOP_MPS,
    build: computed(() => view.forecast.value.expired ? null : view.forecast.value.build),
    frame: computed(() => view.forecast.value.selectedFrame),
    wind: new WindDataSource(apiBaseUrl, { cache: services.windCache, request: services.forecastScheduler.request, budget: services.preparationBudget, priority: 'foreground' }),
    field: new FieldMapSource({ ...services.mapSource })
  });
  return {
    update() { const intent = view.intent.value; active.value = intent.ridge && intent.liftVisible && !intent.peeking && !glide(); },
    clear() {},
    destroy: stop
  };
}
