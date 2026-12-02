import { AUTO_MODEL_ID, formatBuildFreshness, formatRunAge, formatZoneTime, mapForecastHorizonNotice, type PinnedBuild, type UnitSystem } from '@av/client';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames, type ModelId } from '@av/contracts/publication';
import { drawable, layerOptions, validatedCustomLayer } from '../features/forecast/forecast-model';
import { localMinuteOfDay } from '../features/timeline/arrival-hour';
import { DEFAULT_OVERLAYS, overlayIntent, rowField, type RowField } from '../features/controls/field-overlays';
import { preparedAxisReadiness } from '../stores/app-store';
import { themeOption } from '../themes/registry';
import type { PreviewContext } from './context';
import { effect, untracked } from '@preact/signals';
import { overlayNotices, shownTimeNote } from './overlay-status';
import { traceMark } from '../platform/trace';

/** The operations the wiring modules call on each other, resolved at call time. */
export interface PreviewOps {
  syncChannels(): void;
  syncSky(revealing?: { build: PinnedBuild; frame: string } | null): void;
  clearForecast(): void;
  /** Drops the frame-intent hint; the timeline sends a fresh one for the next build. */
  clearFrameIntent(): void;
  syncLayers(): void;
  /** Shows `field`'s remembered overlays (or its defaults), wind included; null keeps the current ones. */
  showFieldOverlays(field: RowField | null): void;
  syncSelectedAdmission(): void;
  showError(message: string): void;
  updatePreparation(): void;
  updateScale(): void;
  paintMapHorizon(now?: number): void;
  updateFreshness(): void;
  updateTimeUi(): void;
  updateWind(): void;
  refreshSeam(): void;
  updateOverlay(): void;
  prepareFrame(frameId: string, channel?: 'clouds' | 'rain' | 'isobars'): void;
  prepareFrameIndex(index: number): void;
  selectIndex(index: number, mode: 'none' | 'push' | 'replace', fromTimeline?: boolean): void;
  focusRegion(model: ModelId, keepView?: boolean): void;
  setUnits(units: UnitSystem): void;
  writeUrl(mode: 'push' | 'replace'): void;
  applyHistory(): Promise<void>;
  /** Opens the pending site's forecast, if one waits and a build is shown. */
  openPendingSite(): void;
}

/** Keeps the store's notices, the timeline and every map channel in step with the selected build and frame. */
export function createDisplayOps(ctx: PreviewContext, ops: PreviewOps): Omit<PreviewOps, 'writeUrl' | 'applyHistory' | 'openPendingSite'> {
  const { writer, view } = ctx.store, { live, state } = ctx;
  // The raster selection on screen: the latest reveal (which can precede the overlay state commit) or the committed display.
  let onScreen: { build: PinnedBuild; frame: string } | null = null;
  return {
    /** Forwards theme, opacity, visibility and units to every map channel. */
    syncChannels() {
      for (const channel of live.channels) channel.update(ctx.intent());
      live.wind?.syncHostVisibility();
      if (!state.selectingOverlay) ops.syncSky();
    },

    /**
     * Sky (clouds, isobars, rain) shows the hour of the visible lift raster, which the timeline reports, and
     * warms the selected hour meanwhile. Call it with the raster selection about to appear, or with `null`
     * when the committed display changed. With lift hidden or nothing on screen, sky follows the selection.
     */
    syncSky(revealing) {
      if (revealing !== undefined) onScreen = revealing ?? view.overlay.value.displayed;
      // A raster cleared with nothing requested (page hide, forecast cleared) must not restart sky.
      if (revealing === null && !view.overlay.value.requested) return;
      const current = ctx.build(), frame = ctx.selectedFrame(), intent = ctx.intent();
      if (!live.sky || !current || !frame) return;
      const shown = intent.liftVisible && !intent.peeking ? onScreen : null;
      if (!shown) { live.sky.select(current, frame); return; }
      live.sky.select(shown.build, shown.frame);
      if (shown.build !== current || shown.frame !== frame) live.sky.prepare(current, frame);
    },

    clearFrameIntent() {
      live.overlay?.preferPreviewFrames([]); live.wind?.session.preferFrames([]); live.sky?.preferFrames([]);
    },

    clearForecast() {
      ops.clearFrameIntent();
      live.wind?.session.clear(); live.point?.close();
      ctx.services.pointSeries.retainBuild(null);
      for (const channel of [...live.channels].reverse()) channel.clear();
      live.seam?.sync(null, null); ops.updateTimeUi();
    },

    syncLayers() {
      const current = ctx.build();
      writer.forecast({ layers: layerOptions(current) });
      // The pilot's field where this build has it, else Lift; the request stays for the next build. Falling back to lift also moves opacity to lift's.
      const customLayer = validatedCustomLayer(current, ctx.intent().requestedLayer);
      if (customLayer === ctx.intent().customLayer) return;
      // The Field drawn instead keeps its own look, so the request's look never lands in its set.
      writer.intent({ customLayer });
      ops.showFieldOverlays(rowField(customLayer));
      ops.syncChannels();
    },

    showFieldOverlays(field) {
      if (!field) return;
      const overlays = ctx.startup.preferences.fields().sets[field] ?? DEFAULT_OVERLAYS[field], cur = ctx.intent();
      writer.intent(overlayIntent(overlays));
      if (overlays.wind !== cur.windVisible && live.wind && view.wind.value.supported) live.wind.set({ style: cur.windStyle, visible: overlays.wind, paused: cur.windPaused, height: cur.windHeight });
    },

    syncSelectedAdmission() {
      ctx.services.forecastScheduler.setForegroundPending(++state.admissionEpoch, state.rasterPending || state.windPending);
    },

    showError(message) { writer.notices({ error: message }); },

    updatePreparation() {
      const current = ctx.build(), raster = view.overlay.value;
      const frames = current && !ctx.forecast().expired ? renderedFrames(current.manifest) : [];
      const compatible = raster.requested?.build === current && raster.requested?.layer === ctx.layer();
      const previews = new Set(compatible ? raster.previewReadyFrames ?? [] : []);
      const details = new Set(compatible ? raster.detailDrawableFrames ?? raster.detailReadyFrames ?? [] : []);
      const readiness = preparedAxisReadiness(frames, previews, details, live.wind?.readyFrames() ?? null);
      writer.notices({ ...readiness, preparationLimited: Boolean(raster.limited || live.wind?.limited()) });
      live.timeline?.setReadiness?.(readiness.overviewReady, readiness.overviewTotal, raster.viewLoading);
    },

    updateScale() {
      if (!live.camera) return;
      const scale = live.camera.scale(ctx.intent().units);
      writer.notices({ scaleWidth: scale.width, scaleText: scale.text });
    },

    paintMapHorizon(now = Date.now()) {
      const current = ctx.build();
      if (!current || ctx.forecast().expired) return;
      writer.notices({ horizon: mapForecastHorizonNotice(current.manifest, now, ms => formatZoneTime(ms, ctx.forecast().timeZone, 'stamp')) ?? '' });
    },

    updateFreshness() {
      live.overlay?.refresh();
      const current = ctx.build();
      if (!current || ctx.forecast().expired) return;
      const now = Date.now();
      if (current.expiresAtMs <= now) { ctx.forecastSession.expire(); return; }
      ops.paintMapHorizon(now);
      writer.notices({
        freshness: (ctx.intent().model === AUTO_MODEL_ID ? `${current.manifest.model} · ` : '') + formatBuildFreshness(current.manifest, current.expiresAtMs, now),
        runAge: formatRunAge(current.manifest.cycle, now)
      });
      void ctx.forecastSession.checkNewRun();
    },

    updateTimeUi() {
      const current = ctx.build(), frames = current ? renderedFrames(current.manifest) : [];
      live.timeline?.update(frames, ctx.selectedFrame(), !current || ctx.forecast().expired || ctx.forecast().mapFailed);
    },

    updateWind() { live.wind?.session.update(); live.point?.feature.syncWind(); },
    refreshSeam() { live.seam?.sync(ctx.build(), ctx.layer()); },

    updateOverlay() {
      const current = ctx.build(), frame = ctx.selectedFrame(), selected = ctx.layer();
      if (!ctx.forecast().mapReady || !current || !frame || !selected || !ctx.forecastSession.ensureLive()) return;
      traceMark('av:requested', { frame, layer: selected, buildId: current.manifest.buildId });
      ops.updateWind();
      writer.notices({ error: '' }); state.selectingOverlay = true;
      try {
        // Before select: the raster may reveal the new hour synchronously and advance sky through beforeReveal.
        ops.syncSky();
        live.overlay!.select(current, selected, frame);
        ops.syncChannels();
        ops.refreshSeam();
      } catch (error) { ops.showError(`Overlay failed: ${error instanceof Error ? error.message : String(error)}`); }
      finally { state.selectingOverlay = false; live.point?.feature.syncSelection(); }
    },

    /** Warms `frameId` for every visible channel, or for one sky channel. */
    prepareFrame(frameId, channel) {
      const current = ctx.build();
      if (!current) return;
      const selected = ctx.layer();
      if (!channel && selected && drawable(current, selected) && ctx.intent().liftVisible) live.overlay?.prepare(selected, frameId);
      live.sky?.prepare(current, frameId, channel);
    },

    prepareFrameIndex(index) {
      const current = ctx.build();
      const frame = current && ctx.forecast().mapReady && !ctx.forecast().expired ? renderedFrames(current.manifest)[index] : undefined;
      if (frame) ops.prepareFrame(frame.id);
    },

    selectIndex(index, mode, fromTimeline = false) {
      const current = ctx.build();
      const frame = current ? renderedFrames(current.manifest)[index] : undefined;
      if (!frame) return;
      if (!fromTimeline) live.timeline?.cancelGesture();
      const previous = renderedFrames(current!.manifest).findIndex(item => item.id === ctx.selectedFrame());
      // A new hour of day counts as setting the hour; a day pick keeps the hour, so it does not.
      const before = renderedFrames(current!.manifest)[previous], zone = ctx.forecast().timeZone;
      if (before && localMinuteOfDay(before.validTime, zone) !== localMinuteOfDay(frame.validTime, zone)) state.hourSet = true;
      if (previous >= 0 && previous !== index) state.scrubDirection = index > previous ? 1 : -1;
      if (ctx.intent().model === AUTO_MODEL_ID && ctx.intent().requestedTime !== frame.validTime) ctx.forecastSession.cancelAuto();
      ctx.forecastSession.commitFrame(frame.id, frame.validTime);
      ops.updateTimeUi(); live.point?.feature.followMapFrame(frame.id); ops.updateOverlay(); live.point?.feature.syncSelection();
      if (mode !== 'none') {
        ops.writeUrl(mode);
        if (ctx.intent().model === AUTO_MODEL_ID) void ctx.forecastSession.loadAuto();
      }
    },

    focusRegion(model, keepView) {
      live.camera?.focusRegion(MODEL_OPTIONS.find(choice => choice.modelId === model)?.bounds, keepView);
    },

    setUnits(units) {
      writer.intent({ units });
      ctx.startup.preferences.setUnits(units);
      live.wind?.setUnits(units);
      ops.syncChannels();
      live.point?.relabel(units);
      ops.updateScale(); live.point?.feature.syncSelection();
      ops.writeUrl('replace');
    }
  };
}

/**
 * Effects for the views that derive purely from store signals (root chrome, frame status line, tile
 * notice, run age cleared with the build, the readout's "Showing 13:00 · loading" note), so every change repaints them without a caller remembering to. Disposed when `signal` aborts.
 */
export function installDerivedViews(ctx: PreviewContext, root: HTMLElement, signal: AbortSignal): void {
  const { writer, view } = ctx.store;
  const disposers = [
    effect(() => { root.dataset.chrome = themeOption(view.intent.value.theme).darkChrome ? 'dark' : 'light'; }),
    effect(() => {
      const { pendingModel, resolving, expired, timeZone } = view.forecast.value;
      const notices = overlayNotices(view.overlay.value, { pendingModel, resolving, expired, timeZone });
      untracked(() => writer.notices(notices));
    }),
    effect(() => { if (!view.forecast.value.build) untracked(() => writer.notices({ runAge: '', newRun: '' })); }),
    effect(() => {
      const note = shownTimeNote(view.overlay.value, view.forecast.value.timeZone);
      untracked(() => ctx.live.timeline?.setShowing?.(note));
    }),
    // Day previews follow overview readiness, the requested layer, lift visibility and the theme.
    effect(() => {
      void view.overlay.value; void view.intent.value.liftVisible; void view.intent.value.theme;
      untracked(() => ctx.live.timeline?.refreshPreviews?.());
    })
  ];
  signal.addEventListener('abort', () => { for (const dispose of disposers) dispose(); }, { once: true });
}
