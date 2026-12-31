import { AUTO_MODEL_ID, drawableFrames, formatBuildFreshness, hourlyFrameCount, formatRunAge, formatZoneTime, runCycle, mapForecastHorizonNotice, syncCoverageSeam, type DisplayUnits, type GeoPoint, type PinnedBuild } from '@av/client';
import { toUnitPreferences } from '../platform/units';
import { RIDGE_VISIBLE_ZOOM } from '../features/ridge/ridge-release';
import { isobarsFar } from '../features/sky/isobars';
import { renderedFrames, type ModelId } from '@av/contracts/publication';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { drawable, layerOptions, numericAvailable, validatedCustomLayer } from '../features/forecast/forecast-model';
import { cloudsPrecluded } from '../features/controls/field-overlays';
import { modelInView, modelLabel, regionBounds } from '../features/controls/topbar-model';
import { linkDay } from '../features/timeline/day-scale';
import { linkMs } from '../features/timeline/arrival-hour';
import { preparedAxisReadiness } from '../stores/app-store';
import { effectiveMapTheme } from '../features/map/basemap';
import { themeOption } from '../themes/registry';
import { OUTLOOK_MODEL, type PreviewContext } from './context';
import { effect, untracked } from '@preact/signals';
import { shownTimeNote } from './overlay-status';
import { snowglobeOpen } from './snowglobe-state';
import { traceMark } from '../platform/trace';
import { online } from '../platform/network';
import { AIRSPACE_MIN_ZOOM } from '../features/airspace/airspace-release';

/** The operations the wiring modules call on each other, resolved at call time. */
export interface PreviewOps {
  fieldLeads(): boolean;
  syncChannels(): void;
  syncSky(): void;
  clearForecast(): void;
  /** Drops the frame-intent hint; the timeline sends a fresh one for the next build. */
  clearFrameIntent(): void;
  syncLayers(): void;
  syncSelectedAdmission(): void;
  showError(message: string): void;
  showHint?(text: string, tone?: 'info' | 'warn', durationMs?: number): void;
  updatePreparation(): void;
  updateScale(): void;
  paintMapHorizon(now?: number): void;
  updateFreshness(): void;
  updateTimeUi(): void;
  syncTimeZone(point?: GeoPoint): void;
  updateWind(): void;
  refreshSeam(): void;
  updateOverlay(): void;
  prepareFrame(frameId: string, channel?: 'clouds' | 'rain' | 'isobars'): void;
  prepareFrameIndex(index: number): void;
  selectIndex(index: number, mode: 'none' | 'push' | 'replace', fromTimeline?: boolean): void;
  /** Selects frame `id` (the Windgram's hours, the route's start hour), ending a timeline drag first. */
  selectFrameById(id: string): void;
  /** Fits the map to `model`'s region. */
  focusRegion(model: ModelId): void;
  /** Whether `model` draws any of the camera's view or the open point. */
  inView(model: ModelId): boolean;
  setUnits(units: DisplayUnits): void;
  writeUrl(mode: 'push' | 'replace'): boolean;
  shareUrl?(options?: { readonly routeFit?: boolean }): string | null;
  shareView?(options?: { readonly routeFit?: boolean; readonly routeSummary?: { readonly startName?: string; readonly distance?: string } }): void;
  applyHistory(): Promise<void>;
  /** Opens the pending site's forecast, if one waits and a build is shown. */
  openPendingSite(): Promise<void>;
  /** Opens a pending glide from a shared link, if one waits and the map is ready. */
  openPendingGlide?(): Promise<void>;
}

/** Auto with no hour asked follows the clock; this makes the hour on screen the request, so the next build opens on it. */
export function pinShownHour(ctx: Pick<PreviewContext, 'store' | 'intent' | 'build' | 'selectedFrame'>): void {
  if (ctx.intent().requestedTime) return;
  const validTime = ctx.build()?.manifest.frames.find(frame => frame.id === ctx.selectedFrame())?.validTime;
  if (validTime) ctx.store.writer.intent({ requestedTime: validTime });
}

/** Keeps the store's notices, the timeline and every map channel in step with the selected build and frame. */
export function createDisplayOps(ctx: PreviewContext, ops: PreviewOps): Omit<PreviewOps, 'writeUrl' | 'shareUrl' | 'shareView' | 'applyHistory' | 'openPendingSite' | 'openPendingGlide'> {
  const { writer, view } = ctx.store, { live, state } = ctx;
  let hintTimer: ReturnType<typeof setTimeout> | null = null;
  ctx.lifecycle?.signal.addEventListener('abort', () => { if (hintTimer !== null) { clearTimeout(hintTimer); hintTimer = null; } }, { once: true });
  /** The dashed cell-centre edge of `build`'s surface for the Field shown, once the style has loaded. */
  const seam = (build: PinnedBuild | null) => {
    if (live.map && ctx.forecast().mapReady) syncCoverageSeam(live.map, build, ctx.layer(), Boolean(live.map.getStyle()?.glyphs));
  };
  return {
    fieldLeads: () => ctx.intent().liftVisible && !ctx.intent().ridge && !ctx.intent().xcDistance && !live.glide?.active.peek(),
    /** Forwards theme, opacity, visibility and units to every map channel. */
    syncChannels() {
      // Glide owns the colour field while it is visible. Leave airspace, sites and the pilot's preferences intact.
      const raw = ctx.intent(), intent = raw.satelliteActive ? { ...raw, theme: effectiveMapTheme(raw.theme, true), opacityTheme: raw.theme } : raw;
      // Ridge and XC distance draw in the chosen Field's place, so the Field's channels see it hidden; Cloud cover precludes the Clouds overlay.
      const base = live.glide?.active.peek() ? { ...intent, liftVisible: false, cloudsVisible: false,
        rainVisible: false, isobarsVisible: false, convergenceLinesVisible: false }
        : intent.ridge || intent.xcDistance ? { ...intent, liftVisible: false }
        : cloudsPrecluded(intent) ? { ...intent, cloudsVisible: false } : intent;
      // Pause wind and rain animations while 3D Snowglobe occludes the 2D map without altering rainVisible or pilot preferences.
      const display = snowglobeOpen.peek() ? { ...base, windPaused: true, occluded: true } : base;
      for (const channel of live.channels) channel.update(display);
      // The Field shown or hidden decides which hour leads.
      if (!state.selectingOverlay) { ops.syncSky(); live.clock?.sync(); }
    },

    /**
     * Sky (clouds, isobars, rain) shows the clock's hour and warms the selected hour meanwhile. While
     * peeking, or before the Field shows anything, it follows the selection.
     */
    syncSky() {
      const current = ctx.build(), frame = ctx.selectedFrame();
      if (!live.sky || !current || !frame) return;
      const shown = ctx.intent().peeking ? null : live.clock?.displayed ?? null;
      if (!shown) { live.sky.select(current, frame); return; }
      live.sky.select(shown.build, shown.frame);
      if (shown.build !== current || shown.frame !== frame) live.sky.prepare(current, frame);
    },

    clearFrameIntent() {
      state.targetFrames = [];
      live.overlay?.preferPreviewFrames([]); live.wind?.session.preferFrames([]); live.sky?.preferFrames([]);
    },

    clearForecast() {
      ops.clearFrameIntent();
      live.wind?.session.clear(); live.point?.close();
      ctx.services.pointSeries.retainBuild(null);
      for (const channel of [...live.channels].reverse()) channel.clear();
      seam(null); ops.updateTimeUi();
    },

    showHint(text, tone = 'info', durationMs = 3000) {
      writer.notices({ hint: text, hintTone: tone });
      if (hintTimer !== null) clearTimeout(hintTimer);
      hintTimer = setTimeout(() => { hintTimer = null; if (ctx.store.view.notices.value.hint === text) writer.notices({ hint: '', hintTone: 'info' }); }, durationMs);
    },

    syncLayers() {
      const current = ctx.build();
      writer.forecast({ layers: layerOptions(current) });
      // The pilot's field where this build has it, else Lift; the request stays for the next build. Falling back to lift also moves opacity to lift's.
      const customLayer = validatedCustomLayer(current, ctx.intent().requestedLayer);
      if (customLayer === ctx.intent().customLayer) return;
      // The overlays stay the chosen Field's, so panning between models never switches them.
      writer.intent({ customLayer });
      ops.syncChannels();
    },

    syncSelectedAdmission() {
      ctx.services.forecastScheduler.setForegroundPending(++state.admissionEpoch, state.rasterPending || state.windPending);
    },

    showError(message) { writer.notices({ error: message }); },

    updatePreparation() {
      const current = ctx.build(), raster = view.overlay.value;
      const allFrames = current && !ctx.forecast().expired ? drawableFrames(current) : [];
      const target = live.ridgeTargets ?? state.targetFrames;
      const frames = target.length ? allFrames.filter(frame => target.includes(frame.id)) : allFrames;
      const compatible = raster.requested?.build === current && raster.requested?.layer === ctx.layer();
      // A hidden Field holds no hour back.
      const all = live.ridgeReady ?? (ops.fieldLeads() ? null : new Set(frames.map(frame => frame.id)));
      const previews = all ?? new Set(compatible ? raster.previewReadyFrames : []);
      const details = all ?? new Set(compatible ? raster.detailDrawableFrames ?? raster.detailReadyFrames : []);
      const readiness = preparedAxisReadiness(frames, previews, details, live.wind?.readyFrames() ?? null);
      live.timeline?.setReadiness(readiness.overviewReady, readiness.overviewTotal, !all && raster.viewLoading);
    },

    updateScale() {
      if (!live.camera) return;
      const scale = live.camera.scale(ctx.intent().units), zoom = live.map?.getZoom() ?? Infinity;
      writer.notices({ scaleWidth: scale.width, scaleText: scale.text, airspaceFar: zoom < AIRSPACE_MIN_ZOOM, ridgeFar: zoom < RIDGE_VISIBLE_ZOOM, isobarsFar: isobarsFar(zoom) });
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
        runAge: formatRunAge(runCycle(current.manifest), now)
      });
      // A first catalog read names Auto's next model, or says GFS publishes its outlook: either adds the Clock's link chip.
      void ctx.forecastSession.checkNewRun().then(read => { if (read) ops.updateTimeUi(); });
    },

    updateTimeUi() {
      // Offline from a pack, the map's days past the hourly map it holds stay outlook chips that open the Windgram.
      const current = ctx.build(), frames = current ? drawableFrames(current) : [];
      // Online, with no pinned run (`run=`), the Clock ends in a link chip on the day after its last covered afternoon.
      // In Auto it opens the next model Auto ranks there (Alps: ICON-CH1, ICON-CH2, then GFS). Otherwise another model's
      // Clock links GFS's outlook where GFS can answer: its latitude band holds the open point (else the map centre),
      // and its build has frames past the map.
      const lat = live.point?.at()?.lat ?? live.map?.getCenter().lat ?? NaN, [, south, , north] = MODEL_OPTIONS.find(option => option.modelId === OUTLOOK_MODEL)!.bounds;
      const open = !!current && !ctx.intent().requestedRun && online.peek(), timeZone = ctx.forecast().timeZone;
      const day = open && ctx.intent().model === AUTO_MODEL_ID ? linkDay(frames, timeZone) : null;
      const next = day ? ctx.forecastSession.autoNext(linkMs(day, Date.parse(frames.at(-1)!.validTime), timeZone)) : null;
      const link = next && next !== OUTLOOK_MODEL ? { name: modelLabel(next), outlook: false }
        : open && current.manifest.model !== OUTLOOK_MODEL && lat >= south! && lat <= north! && ctx.forecastSession.outlook(OUTLOOK_MODEL) ? { name: modelLabel(OUTLOOK_MODEL), outlook: true } : null;
      live.timeline?.update(frames, ctx.selectedFrame(), !current || ctx.forecast().expired || ctx.forecast().mapFailed, current?.manifest.frames.slice(frames.length), link, current ? hourlyFrameCount(current.manifest) : 0);
    },

    updateWind() { live.wind?.session.update(); live.point?.feature.syncWind(); },
    refreshSeam() { seam(ctx.build()); },

    updateOverlay() {
      const current = ctx.build(), frame = ctx.selectedFrame(), selected = ctx.layer();
      // Neither GPU nor CPU draws map-data here.
      if (current && !selected && !numericAvailable()) { ops.showError('Map can\'t draw on this device'); live.armTerrain?.(true); }
      if (!ctx.forecast().mapReady || !current) return;
      if (!frame || !selected || !ctx.forecastSession.ensureLive()) { live.armTerrain?.(true); return; }
      traceMark('av:requested', { frame, layer: ctx.intent().ridge ? 'ridge' : ctx.intent().xcDistance ? 'xc-distance' : selected, buildId: current.manifest.buildId });
      live.armTerrain?.();
      ops.updateWind();
      writer.notices({ error: '' }); state.selectingOverlay = true;
      try {
        // Sync visibility first so precluded channels (Clouds over Cloud cover) clear before select reveals the new hour.
        ops.syncChannels();
        ops.syncSky();
        live.overlay!.select(current, selected, frame);
        live.clock?.sync();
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
      if (!channel && selected && drawable(current, selected) && ops.fieldLeads()) live.overlay?.prepare(selected, frameId);
      live.sky?.prepare(current, frameId, channel);
    },

    prepareFrameIndex(index) {
      const current = ctx.build();
      const frame = current && ctx.forecast().mapReady && !ctx.forecast().expired ? renderedFrames(current.manifest)[index] : undefined;
      if (frame) ops.prepareFrame(frame.id);
    },

    selectIndex(index, mode, fromTimeline = false) {
      const current = ctx.build(), frames = current ? renderedFrames(current.manifest) : [], frame = frames[index];
      if (!frame) return;
      if (fromTimeline || mode !== 'none') ctx.history.cancelRestore();
      if (!fromTimeline) live.timeline?.cancelGesture();
      const previous = frames.findIndex(item => item.id === ctx.selectedFrame());
      if (previous >= 0 && previous !== index) state.scrubDirection = index > previous ? 1 : -1;
      if (ctx.intent().model === AUTO_MODEL_ID && ctx.intent().requestedTime !== frame.validTime) ctx.forecastSession.cancelAuto();
      ctx.forecastSession.commitFrame(frame.id, frame.validTime);
      ops.updateTimeUi(); live.point?.feature.followMapFrame(frame.id); ops.updateOverlay(); live.point?.feature.syncSelection();
      if (mode !== 'none') {
        ops.writeUrl('replace');
        if (ctx.intent().model === AUTO_MODEL_ID) void ctx.forecastSession.loadAuto();
      }
    },

    selectFrameById(id) {
      const cancelled = live.timeline?.cancelGesture();
      const current = ctx.build();
      const index = current ? renderedFrames(current.manifest).findIndex(frame => frame.id === id) : -1;
      if (index >= 0) { ops.selectIndex(index, 'replace'); return; }
      if (cancelled?.changed) ops.writeUrl('replace');
      if (cancelled?.changed && ctx.intent().model === AUTO_MODEL_ID) void ctx.forecastSession.loadAuto();
    },

    syncTimeZone(point) {
      if (!live.camera?.sync(true, point).changed) return;
      const timeZone = live.camera.timeZone();
      writer.forecast({ timeZone, timeZoneFallback: live.camera.zoneFallback() });
      live.timeline?.setTimeZone(timeZone);
      ops.updateTimeUi(); ops.paintMapHorizon(); live.point?.feature.syncSelection();
    },

    focusRegion(model) { live.camera?.focusRegion(regionBounds(model)); },

    inView(model) {
      const view = live.map?.getBounds();
      return !view || modelInView(model, [view.getWest(), view.getSouth(), view.getEast(), view.getNorth()], live.point?.at());
    },

    setUnits(rawUnits) {
      const units = toUnitPreferences(rawUnits);
      writer.intent({ units, linkedUnits: ctx.intent().linkedUnits ? units : null });
      ctx.startup.preferences.setUnits(units);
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
    effect(() => {
      const chrome = themeOption(view.intent.value.theme).darkChrome ? 'dark' : 'light';
      if (root.dataset.chrome !== chrome) root.dataset.chrome = chrome;
      const wgTheme = view.intent.value.windgramTheme;
      if (root.dataset.wgTheme !== wgTheme) root.dataset.wgTheme = wgTheme;
    }),
    effect(() => { if (!view.forecast.value.build) untracked(() => writer.notices({ runAge: '', newRun: '', newRunState: 'offered' })); }),
    effect(() => {
      const note = snowglobeOpen.value ? '' : shownTimeNote(view.overlay.value, view.forecast.value.timeZone);
      untracked(() => ctx.live.timeline?.setShowing(note));
    }),
    // The frames to prepare follow overview readiness, the requested layer, lift visibility and the theme.
    effect(() => {
      void view.overlay.value; void view.intent.value.liftVisible; void view.intent.value.theme;
      untracked(() => ctx.live.timeline?.rewarm());
    })
  ];
  signal.addEventListener('abort', () => { for (const dispose of disposers) dispose(); }, { once: true });
}
