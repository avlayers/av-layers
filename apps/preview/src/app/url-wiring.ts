import { packsOpen } from './exclusive-panels';
import { AUTO_MODEL_ID, samePoint, type GeoPoint } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { keptRequest, restoredCustomLayer, visibleCustomLayer } from '../features/forecast/forecast-model';
import { committedFrame } from '../features/timeline/timeline-model';
import type { PreviewViewState } from '../features/navigation/history-controller';
import { GLIDE_DEFAULT_SETTINGS, DEFAULT_GLIDE_MODE } from '../features/glide/glide-settings';
import { previewUrl, type GlideUrlState, type PointChartView } from '../features/navigation/url-state';
import { formatShareText, shareLink, type ShareSubject } from '../features/navigation/share-link';
import { OUTLOOK_MODEL, type PreviewContext } from './context';
import { pinShownHour, type PreviewOps, type UrlOps } from './display-ops';
import { resolveDisplay } from './startup';
import { opacityKey } from '../stores/layer-opacity';
import { cloudsPrecluded, convergenceLayer, fieldOf } from '../features/controls/field-overlays';
import { AIRSPACE_TAG } from '../features/airspace/airspace-release';
import { spotCameraTarget } from '../features/map/spot-camera';
import { syncSnowglobeFromSearch, withSnowglobeUrl } from './snowglobe-state';

/** A link with omitted options explicitly restores defaults. Ordinary opens keep the pilot's last settings. */
function restoredGlide({ mode, settings }: GlideUrlState) {
  return { push: false, mode: mode ?? DEFAULT_GLIDE_MODE, settings: settings ?? { ...GLIDE_DEFAULT_SETTINGS } };
}

/** Writes the view into the URL and restores it on back/forward, with the same precedence as startup for all but the Layers and Settings choices. */
export function createUrlWiring(
  ctx: PreviewContext, ops: Pick<PreviewOps, 'syncTimeZone' | 'showHint' | 'syncChannels' | 'updateTimeUi' | 'updateOverlay'>
): UrlOps {
  const { writer } = ctx.store, { live, history, state } = ctx;
  let opening: { site: GeoPoint; promise: Promise<void> } | null = null;
  let openingGlide: { pending: GlideUrlState; promise: Promise<void> } | null = null;
  // Startup uses the same site object for the reserved card and the pending request.
  const reserved = (site: GeoPoint) => state.pending?.site === site && ctx.store.view.point.peek().at === site;
  function currentView(): PreviewViewState {
    if (packsOpen.peek()) return { kind: 'packs' };
    const glideView = live.glide?.viewState?.();
    if (glideView) return glideView;
    const pending = state.pending;
    if (pending?.glide) return { kind: 'glide', ...pending.glide };
    const route = live.route?.encoded();
    if (route) return { kind: 'route', encoded: route };
    const at = live.point?.at ? live.point.at() : (live.point?.site() ?? null);
    if (at) {
      const mode = live.point?.shownAs ? live.point.shownAs() : 'card';
      const pt = ctx.store.view.point.value;
      const expanded = mode !== 'card';
      return {
        kind: 'point',
        at: { lat: at.lat, lon: at.lon },
        mode,
        ...(expanded ? { chart: live.point?.activeView ? live.point.activeView() : 'windgram', span: ctx.intent().pointViewMode } : {}),
        ...(expanded && pt.full ? { full: true } : {}),
        ...(!expanded && pt.windOpen ? { windOpen: true } : {})
      };
    }
    if (pending?.site && reserved(pending.site)) {
      const pv = pending.view;
      return {
        kind: 'point',
        at: pending.site,
        mode: pv?.mode ?? 'card',
        ...(pv?.chart ? { chart: pv.chart } : {}),
        ...(pv?.full ? { full: true } : {}),
        ...(pv?.span ? { span: pv.span } : {}),
        ...(pv?.windOpen ? { windOpen: true } : {})
      };
    }
    return { kind: 'map' };
  }
  const mapTime = () => ctx.build()?.manifest.frames.find(frame => frame.id === ctx.selectedFrame())?.validTime;
  /** An outlook hour can be days past the map. The same instant goes in the link and its text. */
  function shareTime(view: PreviewViewState): string | undefined {
    const pt = ctx.store.view.point.peek();
    if (view.kind === 'point' && pt.open && pt.validMs != null) return new Date(pt.validMs).toISOString();
    return mapTime() ?? ctx.intent().requestedTime ?? undefined;
  }
  function buildUrlState(forShare: boolean, routeFit?: boolean): Parameters<typeof previewUrl>[1] | null {
    const map = live.map;
    if (!map || (!forShare && (!ctx.forecast().mapReady || !ctx.state.urlReady || ctx.forecast().pendingModel))) return null;
    const pending = spotCameraTarget(map);
    const center = pending?.center ?? map.getCenter(), zoom = pending?.zoom ?? map.getZoom();
    const current = ctx.build(), cur = ctx.intent(), outlook = state.outlook;
    const view = currentView();
    const model = forShare
      ? (outlook ? current?.manifest.model ?? OUTLOOK_MODEL : cur.model)
      : (outlook?.from ?? cur.model);
    const validTime = forShare
      ? shareTime(view)
      : (outlook ? outlook.requestedTime ?? undefined
        : cur.requestedTime ?? (model === AUTO_MODEL_ID ? undefined : mapTime()));
    const routeEncoded = live.route?.encoded() ?? null;
    const run = routeEncoded && (!outlook || forShare) ? current?.manifest.buildId ?? cur.requestedRun : (outlook && forShare ? null : cur.requestedRun);
    const pointSite = view.kind === 'point' ? view.at : live.point?.site() ?? (state.pending?.arriving ? null : state.pending?.site ?? null);
    const pointExpanded = view.kind === 'point' && view.mode !== 'card';
    const glide: GlideUrlState | null = view.kind === 'glide'
      ? { from: view.from, ...(view.to ? { to: view.to } : {}), ...(view.mode ? { mode: view.mode } : {}), ...(view.settings ? { settings: view.settings } : {}) }
      : null;
    return {
      // A link carries the chosen Field, and its opacity only while that Field draws.
      model: run && (!outlook || forShare) ? current?.manifest.model ?? model : model, run, reference: cur.reference, layer: cur.requestedLayer,
      opacity: (cur.xcDistance || opacityKey(cur.theme, cur.requestedLayer, cur.satelliteActive) === opacityKey(cur.theme, cur.customLayer, cur.satelliteActive))
        ? cur.opacityChoices[opacityKey(cur.theme, cur.customLayer, cur.satelliteActive, Boolean(cur.xcDistance))]
        : undefined,
      lat: center.lat, lon: center.lng, zoom, validTime, theme: cur.theme, units: cur.linkedUnits ?? null,
      liftVisible: cur.liftVisible, ridge: cur.ridge, ridgeHatches: cur.ridge ? cur.ridgeHatches : undefined,
      xcDistance: cur.xcDistance, xcShape: cur.xcShape, xcWindow: cur.xcWindow, xcPolar: cur.xcPolar, xcHatches: cur.xcHatches,
      cloudsVisible: !cloudsPrecluded(cur) && cur.cloudsVisible, rainVisible: cur.rainVisible, isobarsVisible: cur.isobarsVisible, convergenceLinesVisible: cur.convergenceLinesVisible, ascentOnly: cur.ascentOnly, airspaceVisible: cur.airspaceVisible && AIRSPACE_TAG !== '', satelliteVisible: cur.satelliteActive, satelliteSeason: cur.satelliteSeason,
      windVisible: cur.windVisible,
      // A search pick sets arriving: the camera replace leaves site= out so siteChanged can push it and Back closes it.
      // A shared link's pending site (arriving false) stays in every replace until the point opens.
      windStyle: cur.windStyle, windHeight: cur.windHeight,
      site: pointSite,
      view: pointExpanded ? (view.chart ?? 'windgram') : null,
      full: pointExpanded ? Boolean(view.full) : false,
      span: pointExpanded ? (view.span ?? cur.pointViewMode) : null,
      ribbon: view.kind === 'point' && !pointExpanded ? Boolean(view.windOpen) : false,
      glide,
      route: routeEncoded, ...(routeEncoded ? live.route?.briefing() : {}),
      ...(routeEncoded && routeFit ? { routeFit: true } : {})
    };
  }
  async function openSite(site: GeoPoint): Promise<void> {
    await live.camera?.zoneReady;
    const pending = state.pending;
    if (ctx.aborted() || pending?.site !== site || !live.point || !ctx.build() || ctx.forecast().pendingModel || ctx.forecast().expired) return;
    const { view, arriving: push } = pending;
    ops.syncTimeZone(site);
    // A site that lands while downloading is dropped: the download view opens no forecast over itself.
    if (packsOpen.peek()) { state.pending = null; return; }
    if (push) pinShownHour(ctx);
    if (view?.span && view.span !== ctx.intent().pointViewMode) {
      writer.intent({ pointViewMode: view.span, ...(view.span === '3d' ? { pointHorizon: 'forecast' } : {}) });
    }
    if (reserved(site) && ctx.store.view.point.peek().failed) writer.point({ busy: true, failed: false });
    await new Promise<void>(resolve => {
      void live.point!.open(site, view?.mode ?? 'card', () => {
        if (state.pending?.site !== site) return resolve();
        state.pending = null;
        if (view?.chart) {
          const time = Date.parse(ctx.intent().requestedTime ?? '');
          const frame = ctx.build()?.manifest.frames.find(f => Date.parse(f.validTime) === time);
          if (frame && frame.id !== ctx.selectedFrame()) void live.point?.feature.showFrame(frame.id);
          if (view.chart !== 'windgram') live.point?.expand(view.chart);
        }
        const fullBtn = typeof document !== 'undefined' ? document.querySelector<HTMLElement>('#point-card-full') : null;
        if (view?.full && fullBtn?.checkVisibility?.() !== false) writer.point({ full: true });
        if (view?.windOpen) writer.point({ windOpen: true });
        resolve();
      }, { push }).then(resolve, resolve);
    });
    if (!ctx.aborted() && reserved(site)) writer.point({ busy: false, failed: true });
  }
  const urls: UrlOps = {
    openPendingSite() {
      const site = state.pending?.site;
      if (!site) return Promise.resolve();
      if (ctx.forecast().expired && ctx.store.view.point.value.open && !live.point?.at()) {
        state.pending = null;
        live.point?.close();
        return Promise.resolve();
      }
      if (!live.point || !ctx.build() || ctx.forecast().pendingModel || ctx.forecast().expired || ctx.aborted()) return Promise.resolve();
      if (opening?.site === site) return opening.promise;
      const promise = openSite(site);
      opening = { site, promise };
      const settled = () => { if (opening?.promise === promise) opening = null; };
      void promise.then(settled, settled);
      return promise;
    },

    openPendingGlide() {
      const pending = state.pending?.glide;
      if (!pending || !live.openGlide || !live.map || !ctx.forecast().mapReady || ctx.aborted() || packsOpen.peek() || live.route?.encoded()) return Promise.resolve();
      if (openingGlide?.pending === pending) return openingGlide.promise;
      const promise = live.openGlide(pending.from, pending.to ?? undefined, restoredGlide(pending))
        .finally(() => {
          if (state.pending?.glide === pending) state.pending = null;
          if (openingGlide?.promise === promise) openingGlide = null;
        });
      openingGlide = { pending, promise };
      return promise;
    },

    shareUrl(options) {
      const urlState = buildUrlState(true, options?.routeFit);
      if (!urlState) return typeof window !== 'undefined' ? withSnowglobeUrl(window.location.href) : null;
      const path = withSnowglobeUrl(previewUrl(typeof window !== 'undefined' ? window.location.pathname : '/', urlState));
      return typeof window !== 'undefined' ? new URL(path, window.location.origin).href : path;
    },

    shareView(options) {
      const url = urls.shareUrl?.({ routeFit: options?.routeFit }) ?? (typeof window !== 'undefined' ? window.location.href : '');
      if (!url) return;
      const view = currentView();
      const shownIso = (view.kind === 'route' ? live.route?.briefing()?.routeAt : null) ?? shareTime(view);
      const validMs = shownIso ? Date.parse(shownIso) : null;
      const zone = ctx.forecast().timeZone;
      let subject: ShareSubject = { kind: 'map' };
      if (view.kind === 'route') {
        subject = { kind: 'route', startName: options?.routeSummary?.startName, distance: options?.routeSummary?.distance };
      } else if (view.kind === 'glide') {
        subject = { kind: 'glide', fromName: view.from.name || `${view.from.lat.toFixed(3)}°, ${view.from.lon.toFixed(3)}°` };
      } else if (view.kind === 'point') {
        const place = live.point?.at?.()?.name || ctx.store.view.point.value.location || `${view.at.lat.toFixed(3)}°, ${view.at.lon.toFixed(3)}°`;
        subject = { kind: 'point', place, chart: view.mode !== 'card' ? (view.chart ?? 'windgram') : null };
      }
      const text = formatShareText(subject, typeof validMs === 'number' && Number.isFinite(validMs) ? validMs : null, zone);
      shareLink({ url, text, hint: msg => ops.showHint?.(msg) });
    },

    writeUrl(mode) {
      const urlState = buildUrlState(false);
      if (!urlState) return false;
      const current = ctx.build(), cur = ctx.intent(), outlook = state.outlook;
      const effectiveMode = outlook ? 'replace' : mode;
      const auto = cur.model === AUTO_MODEL_ID ? current?.manifest.model ?? null : null;
      const wrote = history.write(urlState, effectiveMode, currentView(), search => {
        if (!ctx.aborted()) ctx.startup.preferences.setView(new URLSearchParams(search), auto);
      });
      return wrote && effectiveMode === 'push';
    },

    async applyHistory() {
      if (ctx.aborted()) return;
      syncSnowglobeFromSearch(window.location.search);
      live.timeline?.cancelGesture();
      const avView = history.readView();
      const urlState = history.read(window.location.search), change = history.beginRestore();
      const active = () => history.restoring() && history.revision() === change;
      try {
        live.cancelPanel?.();
        // Back ends a GFS outlook view the in-app way, with no load of its own; the entry's model (the one the view
        // kept in the URL) then loads as on any Back.
        const outlook = state.outlook;
        outlook?.cancel();
        if (outlook) urlState.model ??= outlook.from;
        const display = resolveDisplay(urlState, ctx.startup.preferences), cur = ctx.intent(), current = ctx.build();
        const keepForecast = avView !== null;
        // A URL may target the model still on screen while a different one is loading.
        if ((!keepForecast || outlook) && current && (ctx.forecast().autoSwitching || ctx.forecast().pendingModel)) ctx.forecastSession.cancelSwitch();
        // The glide goes now; a pending site stays until the point below is settled.
        if (state.pending?.glide) state.pending = null;
        const targetKind = avView?.kind ?? (urlState.route ? 'route' : urlState.site ? 'point' : urlState.glide ? 'glide' : 'map');
        const targetRoute = avView?.kind === 'route' ? avView.encoded : (!avView ? urlState.route : null);
        const targetPoint = avView?.kind === 'point' ? avView.at : (!avView ? urlState.site : null);
        const targetPointMode: 'card' | 'expanded' | 'windgram' = avView?.kind === 'point' ? avView.mode : (!avView && urlState.view ? 'expanded' : 'card');
        const targetPointChart: PointChartView | undefined = avView?.kind === 'point' ? avView.chart : (!avView ? urlState.view ?? undefined : undefined);
        const targetPointFull = avView?.kind === 'point' ? Boolean(avView.full) : (!avView ? urlState.full : false);
        const targetPointSpan = avView?.kind === 'point' ? avView.span : (!avView ? urlState.span ?? undefined : undefined);
        const targetPointWindOpen = avView?.kind === 'point' ? Boolean(avView.windOpen) : (!avView ? urlState.ribbon : false);
        const targetGlide = avView?.kind === 'glide'
          ? { from: avView.from, to: avView.to ?? undefined, mode: avView.mode, settings: avView.settings }
          : (!avView ? urlState.glide : null);
        state.pendingLinkedTime = !avView && !targetRoute ? urlState.validTime : null;
        const targetModel = keepForecast ? (outlook ? outlook.from : cur.model) : urlState.model;
        const targetTime = keepForecast ? (outlook ? outlook.requestedTime : cur.requestedTime) : urlState.validTime;
        // Route entries carry the build shown so Copy link shares an exact briefing; moving between them keeps Auto and live-run mode.
        const sameLiveRoute = Boolean(targetRoute && urlState.run && !cur.requestedRun && current?.manifest.model === urlState.model && current.manifest.buildId === urlState.run);
        const changedRun = !keepForecast && !sameLiveRoute && urlState.run !== (cur.requestedRun ?? null);
        const changingBuild = keepForecast
          ? Boolean(outlook && targetModel && targetModel !== cur.model)
          : !sameLiveRoute && Boolean(urlState.model && (urlState.model !== cur.model || changedRun));
        if (keepForecast) {
          if (cur.peeking) writer.intent({ peeking: false });
          ops.syncChannels();
        } else {
          // The Layers and Settings choices (switches, wind style, theme, units) hold for the session; an entry brings back its Field, drawn as they say.
          const linked = visibleCustomLayer(urlState.layer);
          const requestedLayer = fieldOf(linked) === 'bl-convergence' ? convergenceLayer(cur.terrainWave) : linked;
          writer.intent({
            reference: urlState.reference, requestedLayer,
            customLayer: restoredCustomLayer(current, requestedLayer, !sameLiveRoute && Boolean(urlState.model && urlState.model !== cur.model)),
            // The entry's opacity is keyed to its theme and Field, so it applies only while that theme shows.
            opacityChoices: display.theme === cur.theme ? { ...cur.opacityChoices, ...display.opacityChoices } : cur.opacityChoices,
            liftVisible: display.liftVisible, ridge: display.ridge,
            xcDistance: display.xcDistance, xcShape: display.xcShape, xcWindow: display.xcWindow, xcPolar: display.xcPolar, xcHatches: display.xcHatches,
            cloudsVisible: display.cloudsVisible, rainVisible: display.rainVisible, peeking: false
          });
          ops.syncChannels();
          live.wind?.restore({ visible: display.windVisible, style: cur.windStyle, height: display.windHeight, previousReference: cur.reference });
        }

        const shownAt = live.point?.at ? live.point.at() : (live.point?.site() ?? null);
        const shownSite = live.point?.site() ?? null;
        const keepingSamePoint = !changingBuild && targetPoint !== null && shownAt !== null && samePoint(shownAt, targetPoint);
        // Clear any suspended route unless stepping between views of the same open point (e.g. Windgram -> PointCard).
        if (!keepingSamePoint) live.clearAside?.();
        if (targetKind !== 'glide') live.glide?.dismiss?.();
        if (targetKind !== 'packs' && packsOpen.peek()) live.packs?.escape();
        if (!targetRoute) live.route?.restore(null, false);

        if (!shownAt && state.pending?.site && live.point?.isOpen()) live.point.close();
        if (targetPoint) {
          if (keepingSamePoint) {
            if (targetPointMode === 'card') {
              live.point?.collapse?.();
              if (Boolean(ctx.store.view.point.value.windOpen) !== targetPointWindOpen) live.point?.toggleWind?.(targetPointWindOpen);
            } else {
              if (targetPointSpan && targetPointSpan !== ctx.intent().pointViewMode) {
                writer.intent({ pointViewMode: targetPointSpan, ...(targetPointSpan === '3d' ? { pointHorizon: 'forecast' } : {}) });
                live.point?.feature.syncViewMode?.();
              }
              if (!ctx.store.view.point.value.expanded || (targetPointChart && live.point?.activeView?.() !== targetPointChart)) {
                live.point?.expand?.(targetPointChart);
              }
              if (!targetPointFull) live.point?.setFullPushed?.(false);
              writer.point({ full: targetPointFull });
            }
            state.pending = null;
            // Stepping through this point's panels keeps its camera and the Auto result already shown.
            if (keepForecast && !outlook) return;
          } else {
            if (shownAt && !samePoint(shownAt, targetPoint)) live.point?.close();
            state.pending = {
              site: targetPoint,
              view: {
                mode: targetPointMode,
                ...(targetPointChart ? { chart: targetPointChart } : {}),
                full: targetPointFull,
                ...(targetPointSpan ? { span: targetPointSpan } : {}),
                ...(targetPointWindOpen ? { windOpen: true } : {})
              },
              arriving: false
            };
          }
        } else {
          if (shownAt && (avView !== null || !outlook || shownSite !== null)) live.point?.close();
          state.pending = null;
        }

        if (urlState.camera) live.map?.jumpTo(urlState.camera, { previewHistory: true });
        if (targetRoute) {
          const pending = live.route?.restore(targetRoute, !urlState.camera, urlState);
          if (pending) await pending;
        } else if (targetKind === 'packs' && !packsOpen.peek()) {
          const pending = live.packs?.toggle();
          if (pending) await pending;
        } else if (targetKind === 'glide' && targetGlide) {
          await live.openGlide?.(targetGlide.from, targetGlide.to ?? undefined, restoredGlide(targetGlide));
        }

        if (!active()) return;
        if (!urlState.run || !targetRoute || sameLiveRoute) state.routeRun = false;
        else if (changedRun) state.routeRun = true;
        if (!keepForecast || outlook) {
          writer.intent({ requestedTime: targetTime, requestedRun: keepForecast ? (cur.requestedRun ?? null) : (sameLiveRoute ? null : urlState.run) });
        }
        if (changingBuild) {
          // Leaving the outlook view, a point that stays reopens on the entry's model, as Back would have kept it.
          const release = outlook && live.point?.hold(targetModel as ModelId);
          await ctx.forecastSession.load(targetModel as ModelId);
          release?.();
          return;
        }
        if (!sameLiveRoute && ctx.intent().model === AUTO_MODEL_ID) { await ctx.forecastSession.loadAuto(); return; }
        if (current && (!keepForecast || outlook)) {
          const committed = committedFrame(current, targetTime, Date.now());
          if (committed.id !== ctx.selectedFrame()) live.point?.feature.followMapFrame(committed.id);
          if (committed.id && committed.validTime) ctx.forecastSession.commitFrame(committed.id, keptRequest(targetTime, committed.validTime));
          ops.updateTimeUi(); ops.updateOverlay();
        } else if (current) {
          ops.updateTimeUi();
        }
      } finally {
        // Only a restore still in charge, with a build shown, rewrites its entry; a drag or a newer entry took over otherwise.
        if (active() && state.pending?.site) await urls.openPendingSite();
        const own = active() && ctx.build() !== null;
        history.endRestore(change);
        // The entry then carries the Layers and Settings choices the view kept, so a reload or a shared link shows what is on screen.
        if (own) urls.writeUrl('replace');
      }
    }
  };
  return urls;
}
