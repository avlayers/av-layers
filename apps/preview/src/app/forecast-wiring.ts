import { drawableFrames, isGlobeView, normalizePoint, watchBuildExpiry, type PinnedBuild } from '@av/client';
import { createForecastSession } from '../features/forecast/forecast-session';
import { linkedHourNotice } from '../features/navigation/share-link';
import { invMercY, MAX_LAT, mercY } from '../features/map/mercator';
import { spotCameraTarget, type SpotDestination } from '../features/map/spot-camera';
import type { PreviewContext } from './context';
import type { PreviewOps } from './display-ops';
import type { DiscoveryHandoff } from './discovery-handoff';

function spotBounds(map: { getContainer?: () => unknown }, target: SpotDestination): readonly [number, number, number, number] {
  const { clientWidth: w = 0, clientHeight: h = 0 } = (map.getContainer?.() as { clientWidth?: number; clientHeight?: number } | null | undefined) ?? {};
  const { lat, lng } = target.center;
  if (w <= 0 || h <= 0) return [lng, lat, lng, lat];
  const world = 512 * 2 ** target.zoom, halfLon = w * 180 / world, cy = mercY(lat), halfMy = h * Math.PI / world;
  return [lng - halfLon, Math.max(-MAX_LAT, invMercY(cy - halfMy)), lng + halfLon, Math.min(MAX_LAT, invMercY(cy + halfMy))];
}

/** Creates the forecast session and routes its build, expiry and URL events to the display. */
export function createForecastWiring(ctx: PreviewContext, ops: PreviewOps, handoff: DiscoveryHandoff | null = null): ReturnType<typeof createForecastSession> {
  const { writer } = ctx.store, { live, state } = ctx;
  let expiryTimer: number | null = null;
  let intentBuild: PinnedBuild | null = null;
  return createForecastSession({
    api: ctx.services.api, handoff, writer, intent: ctx.intent, forecast: ctx.forecast,
    center: () => {
      const center = spotCameraTarget(live.map)?.center ?? live.map!.getCenter();
      return normalizePoint(center.lat, center.lng);
    },
    bounds: () => {
      if (!live.map) return null;
      const pending = spotCameraTarget(live.map);
      if (pending) return spotBounds(live.map, pending);
      const b = live.map.getBounds();
      return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] as const;
    },
    globe: () => {
      if (!live.map) return false;
      const pending = spotCameraTarget(live.map);
      if (pending) {
        const [west, , east] = spotBounds(live.map, pending);
        return isGlobeView({ zoom: pending.zoom, west, east });
      }
      const bounds = live.map.getBounds();
      return isGlobeView({ zoom: live.map.getZoom(), west: bounds.getWest(), east: bounds.getEast() });
    },
    mapFailed: ctx.mapFailed, aborted: ctx.aborted, now: () => Date.now(),
    hooks: {
      onLoading(model) {
        live.wind?.session.clear();
        if (!(state.pending?.site && !live.point?.at())) live.point?.loading(model);
        writer.notices({ horizon: '', error: '', freshness: 'Loading latest run…', runAge: '' });
        ops.updateTimeUi();
      },
      onBuild(next) {
        state.urlReady = true;
        // Auto re-resolves on every pan; the same build keeps its hours' warm-up.
        if (next !== intentBuild) { intentBuild = next; ops.clearFrameIntent(); }
        ctx.services.pointSeries.retainBuild(next.manifest.buildId);
        ops.syncLayers();
        live.wind?.syncSupport(); ops.updateTimeUi(); ops.updateOverlay(); ops.updateFreshness();
        live.point?.buildChanged(next);
        const linked = state.pendingLinkedTime;
        if (linked) {
          state.pendingLinkedTime = null;
          // An exact chart hour outside the map range is restored by openPendingSite.
          const ms = Date.parse(linked);
          const exactPoint = state.pending?.view?.chart && next.manifest.frames.some(f => Date.parse(f.validTime) === ms);
          if (!exactPoint && !live.route?.encoded() && !ctx.store.view.notices.peek().hint) {
            const frames = drawableFrames(next), frameId = ctx.selectedFrame();
            void Promise.resolve(live.camera?.zoneReady).then(() => {
              if (ctx.aborted() || live.route?.encoded() || ctx.store.view.notices.peek().hint) return;
              const notice = linkedHourNotice(linked, frames, frameId, ctx.forecast().timeZone);
              if (notice) ops.showHint?.(notice, 'info', 6000);
            });
          }
        }
      },
      onSameBuild(frame) {
        if (live.point?.feature.frameId === ctx.selectedFrame()) live.point.feature.followMapFrame(frame);
      },
      onCleared(message) {
        state.urlReady = true;
        live.point?.buildChanged(null);
        live.wind?.syncSupport(); ops.syncLayers(); ops.clearForecast();
        ops.showError(message); writer.notices({ freshness: 'No forecast' });
        live.armTerrain?.(true);
      },
      onExpired() {
        writer.notices({ horizon: '' });
        intentBuild = null;
        ctx.services.clearCaches(); ops.clearForecast();
        writer.notices({ freshness: 'Forecast expired', runAge: '' });
        ops.showError('Forecast expired: reload');
        live.armTerrain?.(true);
      },
      // Every settled load ends here, so a site or glide waiting for its view's build opens now.
      onUrl() { ops.writeUrl('replace'); void ops.openPendingSite(); void ops.openPendingGlide?.(); },
      watchExpiry(next, expire) { return watchBuildExpiry(next.expiresAtMs, expire, [document, window]); },
      startTimer() { if (expiryTimer === null) expiryTimer = window.setInterval(() => ops.updateFreshness(), 5000); },
      stopTimer() { if (expiryTimer !== null) { window.clearInterval(expiryTimer); expiryTimer = null; } }
    }
  });
}
