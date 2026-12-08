import { AUTO_MODEL_ID, samePoint } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import { arrivalFrameIndex } from '../features/timeline/arrival-hour';
import type { ModelId } from '@av/contracts/publication';
import { committedFrame, keptRequest, restoredCustomLayer, visibleCustomLayer } from '../features/forecast/forecast-model';
import type { PreviewContext } from './context';
import type { PreviewOps } from './display-ops';
import { resolveDisplay } from './startup';
import { opacityKey } from '../stores/layer-opacity';
import { convergenceLayer, rowField } from '../features/controls/field-overlays';
import { packsOpen } from './pack-wiring';

/** Writes the view into the URL and restores it on back/forward, with the same precedence as startup for all but the ⋯ settings. */
export function createUrlWiring(ctx: PreviewContext, ops: PreviewOps): Pick<PreviewOps, 'writeUrl' | 'applyHistory' | 'openPendingSite'> {
  const { writer } = ctx.store, { live, history, state } = ctx;
  return {
    openPendingSite() {
      const site = state.pendingSite;
      if (!site || !live.point || !ctx.build() || ctx.forecast().pendingModel || ctx.forecast().expired || ctx.aborted()) return;
      state.pendingSite = null;
      // A site that lands while downloading is dropped: the download view opens no forecast over itself.
      if (packsOpen.peek()) { state.arriving = false; return; }
      if (state.arriving) {
        state.arriving = false;
        const build = ctx.build()!, frames = renderedFrames(build.manifest);
        const index = state.hourSet ? -1 : arrivalFrameIndex(frames, frames.findIndex(frame => frame.id === ctx.selectedFrame()), ctx.forecast().timeZone, Date.now());
        // The jump is not the pilot's hour, so a later pick still lands on 13:00.
        // No Auto reload here: the build on screen has the frame, and a reload would close the card this opens.
        if (index >= 0 && frames[index]!.id !== ctx.selectedFrame()) { ops.selectIndex(index, 'none'); ops.writeUrl('replace'); state.hourSet = false; }
      }
      void live.point.open(site).catch(() => {});
    },

    writeUrl(mode) {
      const map = live.map;
      if (!map || !ctx.forecast().mapReady || !ctx.state.urlReady || ctx.forecast().pendingModel) return;
      const center = map.getCenter(), current = ctx.build(), cur = ctx.intent();
      // The request rather than the frame shown, so a reload or a link returns to an hour this model lacks; Auto with none follows the clock.
      const validTime = cur.requestedTime ?? (cur.model === AUTO_MODEL_ID ? undefined : current?.manifest.frames.find(frame => frame.id === ctx.selectedFrame())?.validTime);
      history.write({
        // A link carries the chosen Field, and its opacity only while that Field draws.
        model: cur.model, reference: cur.reference, layer: cur.requestedLayer, opacity: opacityKey(cur.theme, cur.requestedLayer) === opacityKey(cur.theme, cur.customLayer) ? cur.opacityChoices[opacityKey(cur.theme, cur.customLayer)] : undefined,
        lat: center.lat, lon: center.lng, zoom: map.getZoom(), validTime, theme: cur.theme,
        liftVisible: cur.liftVisible, cloudsVisible: cur.cloudsVisible, rainVisible: cur.rainVisible, isobarsVisible: cur.isobarsVisible, convergenceLinesVisible: cur.convergenceLinesVisible, ascentOnly: cur.ascentOnly,
        windVisible: cur.windVisible,
        // A search pick sets arriving: the camera replace leaves site= out so siteChanged can push it and Back closes it.
        // A shared link's pendingSite (arriving false) stays in every replace until the point opens.
        windStyle: cur.windStyle, windHeight: cur.windHeight, units: cur.units, site: live.point?.site() ?? (state.arriving ? null : state.pendingSite),
        route: live.route?.encoded() ?? null
      }, mode, true);
      ctx.startup.preferences.setView(new URLSearchParams(window.location.search), cur.model === AUTO_MODEL_ID ? current?.manifest.model ?? null : null);
    },

    async applyHistory() {
      if (ctx.aborted()) return;
      live.timeline?.cancelGesture();
      const urlState = history.read(window.location.search), change = history.beginRestore();
      try {
        const display = resolveDisplay(urlState, ctx.startup.preferences), cur = ctx.intent();
        // The ⋯ settings (switches, wind style, theme, units) hold for the session; an entry brings back its Field, drawn as they say.
        const linked = visibleCustomLayer(urlState.layer);
        const requestedLayer = rowField(linked) === 'bl-convergence' ? convergenceLayer(cur.terrainWave) : linked;
        writer.intent({
          reference: urlState.reference, requestedLayer,
          customLayer: restoredCustomLayer(ctx.build(), requestedLayer, Boolean(urlState.model && urlState.model !== cur.model)),
          // The entry's opacity is keyed to its theme and Field, so it applies only while that theme shows.
          opacityChoices: display.theme === cur.theme ? { ...cur.opacityChoices, ...display.opacityChoices } : cur.opacityChoices,
          liftVisible: display.liftVisible, cloudsVisible: display.cloudsVisible, rainVisible: display.rainVisible, peeking: false
        });
        ops.syncChannels();
        live.wind?.restore({ visible: display.windVisible, style: cur.windStyle, height: display.windHeight });
        // The entry's flying site replaces the one shown; a point that is no site stays.
        const shown = live.point?.site() ?? null;
        if (shown && !samePoint(shown, urlState.site)) live.point?.close();
        state.pendingSite = samePoint(shown, urlState.site) ? null : urlState.site; state.arriving = false;
        if (urlState.camera) live.map?.jumpTo(urlState.camera, { previewHistory: true });
        live.route?.restore(urlState.route, !urlState.camera);
        writer.intent({ requestedTime: urlState.validTime });
        if (urlState.model && urlState.model !== ctx.intent().model) { await ctx.forecastSession.load(urlState.model as ModelId); return; }
        if (ctx.intent().model === AUTO_MODEL_ID) { await ctx.forecastSession.loadAuto(); return; }
        const current = ctx.build();
        if (current) {
          const committed = committedFrame(current, urlState.validTime, Date.now());
          if (committed.id !== ctx.selectedFrame()) live.point?.feature.followMapFrame(committed.id);
          if (committed.id && committed.validTime) ctx.forecastSession.commitFrame(committed.id, keptRequest(urlState.validTime, committed.validTime, Date.now()));
          ops.updateTimeUi(); ops.updateOverlay();
        }
      } finally {
        // Only a restore still in charge, with a build shown, rewrites its entry; a drag or a newer entry took over otherwise.
        const own = history.restoring() && history.revision() === change && ctx.build() !== null;
        ops.openPendingSite(); history.endRestore(change);
        // The entry then carries the ⋯ settings the view kept, so a reload or a shared link shows what is on screen.
        if (own) ops.writeUrl('replace');
      }
    }
  };
}
