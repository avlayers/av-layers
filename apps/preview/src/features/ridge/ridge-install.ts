/** The Ridge Field's lazy map channel and selected point. */
import { computed, signal, type ReadonlySignal } from '@preact/signals';
import { FieldMapSource, type GeoPoint } from '@av/client';
import { WindDataSource } from '@av/client/wind';
import type { PreviewContext } from '../../app/context';
import { constrainedNetwork } from '../../platform/connection';
import { sampleStops } from '../../themes/palette';
import { installRidgeField } from './ridge-field';
import type { RidgeDisplay } from './ridge-readout';
import { RIDGE_STOPS, RIDGE_TOP_MPS } from './ridge-status';

/** Installs the Ridge channel at first pick, including the current Clock targets. */
export function installRidge({ live, state, services, store: { view, writer } }: PreviewContext, point: ReadonlySignal<GeoPoint | null>, updatePreparation: () => void, visible: () => void, onDisplay: (display: RidgeDisplay | null) => void) {
  const preferred = signal<readonly string[]>([]);

  const ramp = new Uint8Array(256 * 4), active = signal(false);
  for (let i = 0; i < 256; i++) sampleStops(RIDGE_STOPS, i / 255 * RIDGE_TOP_MPS, ramp, i * 4);
  const source = { ...services.mapSource, cache: services.windCache };
  const frame = signal<string | null>(null);
  let capacity = 0;
  const targets = () => {
    const selected = frame.peek();
    live.ridgeTargets = live.ridgeReady && selected
      ? preferred.peek()[0] === selected ? preferred.peek().slice(0, capacity) : [selected]
      : undefined;
  };
  const preferFrames = () => { preferred.value = constrainedNetwork() ? [] : state.targetFrames; targets(); };
  preferFrames();
  const stop = installRidgeField({
    map: live.map!, services, active, ramp, rampTopMps: RIDGE_TOP_MPS, frame, point, onDisplay,
    pointFrame: computed(() => {
      const p = view.point.value, f = view.forecast.value, build = f.build;
      if (!build || p.failed || p.outside || f.expired || f.pendingModel || p.seriesBuild !== build) return null;
      const hour = build.manifest.frames.find(h => h.id === f.selectedFrame);
      return hour && Date.parse(hour.validTime) === p.validMs ? hour.id : null;
    }),
    onPoint: writer.ridgeMps,
    onFailed: ridgeFailed => writer.notices({ ridgeFailed }),
    onReady(ready, limit, shown) {
      live.ridgeReady = ready; capacity = limit ?? 0; targets();
      if (shown) visible();
      updatePreparation();
    },
    preferred, wind: priority => new WindDataSource(source.baseUrl, { ...source, priority, overviewForHorizon: true }),
    hatches: computed(() => view.intent.value.ridgeHatches),
    build: computed(() => view.forecast.value.expired ? null : view.forecast.value.build),
    field: new FieldMapSource(services.mapSource)
  });
  const update = () => {
    const intent = view.intent.peek();
    frame.value = view.forecast.peek().selectedFrame;
    active.value = intent.ridge && intent.liftVisible && !intent.peeking && !live.glide?.active.peek();
  };
  update();
  return { update, preferFrames, clear() { active.value = false; preferred.value = []; }, destroy: stop };
}
