import { AUTO_MODEL_ID, samePoint, type GeoPoint } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { keptRequest, restoredCustomLayer, visibleCustomLayer } from '../features/forecast/forecast-model';
import { committedFrame } from '../features/timeline/timeline-model';
import type { PreviewViewState } from '../features/navigation/history-controller';
import type { PreviewContext } from './context';
import { pinShownHour, type PreviewOps } from './display-ops';
import { resolveDisplay } from './startup';
import { opacityKey } from '../stores/layer-opacity';
import { convergenceLayer, fieldOf } from '../features/controls/field-overlays';
import { packsOpen } from './pack-wiring';
import { AIRSPACE_TAG } from '../features/airspace/airspace-release';
import { spotCameraTarget } from '../features/map/spot-camera';

/** Writes the view into the URL and restores it on back/forward, with the same precedence as startup for all but the Layers and Settings choices. */
export function createUrlWiring(ctx: PreviewContext, ops: PreviewOps): Pick<PreviewOps, 'writeUrl' | 'applyHistory' | 'openPendingSite'> {
  const { writer } = ctx.store, { live, history, state } = ctx;
  let opening: { site: GeoPoint; promise: Promise<void> } | null = null;
  function clearPendingSite(): void {
    state.pendingSite = null; state.pendingPointView = null; state.arriving = false;
  }
  // Startup uses the same site object for the reserved card and the pending request.
  const reserved = (site: GeoPoint) => state.pendingSite === site && ctx.store.view.point.peek().at === site;
  function currentView(): PreviewViewState {
    if (packsOpen.peek()) return { kind: 'packs' };
    const glideView = live.glide?.viewState?.();
    if (glideView) return glideView;
    const route = live.route?.encoded();
    if (route) return { kind: 'route', encoded: route };
    const at = live.point?.at ? live.point.at() : (live.point?.site() ?? null);
    if (at) {
      return {
        kind: 'point',
        at: { lat: at.lat, lon: at.lon },
        mode: live.point?.shownAs ? live.point.shownAs() : 'card',
        ...(ctx.store.view.point.value.full ? { full: true } : {})
      };
    }
    if (state.pendingSite && reserved(state.pendingSite)) return { kind: 'point', at: state.pendingSite, mode: 'card' };
    return { kind: 'map' };
  }
  async function openSite(site: GeoPoint): Promise<void> {
    await live.camera?.zoneReady;
    if (ctx.aborted() || state.pendingSite !== site || !live.point || !ctx.build() || ctx.forecast().pendingModel || ctx.forecast().expired) return;
    const view = state.pendingPointView;
    ops.syncTimeZone(site);
    // A site that lands while downloading is dropped: the download view opens no forecast over itself.
    if (packsOpen.peek()) { clearPendingSite(); return; }
    const push = state.arriving;
    if (push) pinShownHour(ctx);
    if (reserved(site) && ctx.store.view.point.peek().failed) writer.point({ busy: true, failed: false });
    await new Promise<void>(resolve => {
      void live.point!.open(site, view?.mode ?? 'card', () => {
        if (state.pendingSite !== site) return resolve();
        clearPendingSite();
        if (view?.full) writer.point({ full: true });
        if (view?.windOpen) writer.point({ windOpen: true });
        resolve();
      }, { push }).then(resolve, resolve);
    });
    if (!ctx.aborted() && reserved(site)) writer.point({ busy: false, failed: true });
  }
  return {
    openPendingSite() {
      const site = state.pendingSite;
      if (!site) return Promise.resolve();
      if (ctx.forecast().expired && ctx.store.view.point.value.open && !live.point?.at()) {
        clearPendingSite();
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

    writeUrl(mode) {
      const map = live.map;
      if (!map || !ctx.forecast().mapReady || !ctx.state.urlReady || ctx.forecast().pendingModel) return false;
      // The GFS outlook view is temporary: the URL keeps the model and hour it returns to, never GFS's run, and it adds no entry.
      const pending = spotCameraTarget(map);
      const center = pending?.center ?? map.getCenter(), zoom = pending?.zoom ?? map.getZoom();
      const current = ctx.build(), cur = ctx.intent(), outlook = state.outlook, model = outlook?.from ?? cur.model;
      // The request rather than the frame shown, so a reload or a link returns to an hour this model lacks; Auto with none follows the clock.
      const validTime = outlook ? outlook.requestedTime ?? undefined
        : cur.requestedTime ?? (model === AUTO_MODEL_ID ? undefined : current?.manifest.frames.find(frame => frame.id === ctx.selectedFrame())?.validTime);
      const run = live.route?.encoded() && !outlook ? current?.manifest.buildId ?? cur.requestedRun : cur.requestedRun;
      const effectiveMode = outlook ? 'replace' : mode;
      const view = currentView();
      const wrote = history.write({
        // A link carries the chosen Field, and its opacity only while that Field draws.
        model: run && !outlook ? current?.manifest.model ?? model : model, run, reference: cur.reference, layer: cur.requestedLayer, opacity: opacityKey(cur.theme, cur.requestedLayer) === opacityKey(cur.theme, cur.customLayer) ? cur.opacityChoices[opacityKey(cur.theme, cur.customLayer)] : undefined,
        lat: center.lat, lon: center.lng, zoom, validTime, theme: cur.theme, units: cur.linkedUnits ?? null,
        liftVisible: cur.liftVisible, ridge: cur.ridge, ridgeHatches: cur.ridge ? cur.ridgeHatches : undefined, cloudsVisible: cur.cloudsVisible, rainVisible: cur.rainVisible, isobarsVisible: cur.isobarsVisible, convergenceLinesVisible: cur.convergenceLinesVisible, ascentOnly: cur.ascentOnly, airspaceVisible: cur.airspaceVisible && AIRSPACE_TAG !== '',
        ...cur.requestedLayer === 'star-rating' ? { stormMarks: cur.stormMarks, windMarks: cur.windMarks, gustMarks: cur.gustMarks } : {},
        windVisible: cur.windVisible,
        // A search pick sets arriving: the camera replace leaves site= out so siteChanged can push it and Back closes it.
        // A shared link's pendingSite (arriving false) stays in every replace until the point opens.
        windStyle: cur.windStyle, windHeight: cur.windHeight, site: view.kind === 'point' ? view.at : live.point?.site() ?? (state.arriving ? null : state.pendingSite),
        route: live.route?.encoded() ?? null, ...live.route?.briefing()
      }, effectiveMode, true, view);
      if (wrote) ctx.startup.preferences.setView(new URLSearchParams(window.location.search), cur.model === AUTO_MODEL_ID ? current?.manifest.model ?? null : null);
      return wrote && effectiveMode === 'push';
    },

    async applyHistory() {
      if (ctx.aborted()) return;
      live.timeline?.cancelGesture();
      const avView = history.readView();
      const urlState = history.read(window.location.search), change = history.beginRestore();
      try {
        // Back ends a GFS outlook view the in-app way, with no load of its own; the entry's model (the one the view
        // kept in the URL) then loads as on any Back.
        const outlook = state.outlook;
        outlook?.cancel();
        if (outlook) urlState.model ??= outlook.from;
        const display = resolveDisplay(urlState, ctx.startup.preferences), cur = ctx.intent(), current = ctx.build();
        const keepForecast = avView !== null;
        const targetKind = avView?.kind ?? (urlState.route ? 'route' : urlState.site ? 'point' : 'map');
        const targetRoute = avView?.kind === 'route' ? avView.encoded : (!avView ? urlState.route : null);
        const targetPoint = avView?.kind === 'point' ? avView.at : (!avView ? urlState.site : null);
        const targetPointMode = avView?.kind === 'point' ? avView.mode : 'card';
        const targetPointFull = avView?.kind === 'point' ? Boolean(avView.full) : false;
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
            liftVisible: display.liftVisible, ridge: display.ridge, cloudsVisible: display.cloudsVisible, rainVisible: display.rainVisible, peeking: false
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

        if (!shownAt && state.pendingSite && live.point?.isOpen()) live.point.close();
        if (targetPoint) {
          if (keepingSamePoint) {
            if (targetPointMode === 'card') live.point?.collapse?.();
            else {
              if (!ctx.store.view.point.value.expanded) live.point?.expand?.();
              if (!targetPointFull) live.point?.setFullPushed?.(false);
              writer.point({ full: targetPointFull });
            }
            clearPendingSite();
          } else {
            if (shownAt && !samePoint(shownAt, targetPoint)) live.point?.close();
            state.pendingSite = targetPoint;
            state.pendingPointView = { mode: targetPointMode, full: targetPointFull };
            state.arriving = false;
          }
        } else {
          if (shownAt && (avView !== null || !outlook || shownSite !== null)) live.point?.close();
          clearPendingSite();
        }

        if (urlState.camera) live.map?.jumpTo(urlState.camera, { previewHistory: true });
        if (targetRoute) {
          const pending = live.route?.restore(targetRoute, !urlState.camera, urlState);
          if (pending) await pending;
        } else if (targetKind === 'packs' && !packsOpen.peek()) {
          const pending = live.packs?.toggle();
          if (pending) await pending;
        } else if (targetKind === 'glide' && avView?.kind === 'glide') {
          await live.openGlide?.(avView.from, avView.to ?? undefined);
        }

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
        await ops.openPendingSite();
        const own = history.restoring() && history.revision() === change && ctx.build() !== null;
        history.endRestore(change);
        // The entry then carries the Layers and Settings choices the view kept, so a reload or a shared link shows what is on screen.
        if (own) ops.writeUrl('replace');
      }
    }
  };
}
