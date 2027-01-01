import { routeOpen, packsOpen } from './exclusive-panels';
import { effect } from '@preact/signals';
import { heldAreas, packsProgress } from './pack-wiring';
import { AUTO_MODEL_ID, normalizePoint, type GeoPoint } from '@av/client';
import { normalizeLon, withinGeographicBounds } from '@av/contracts/geometry';
import { requestedModel } from '../features/forecast/forecast-model';
import { emptyOverlay } from '../stores/app-store';
import { basemapEvent, basemapHealth, basemapReconnect, SATELLITE_SOURCE_ID } from '../features/map/basemap';
import { hasPackWorker } from '../features/packs/pack-flag';
import { maplibregl } from '../features/map/map-controller';
import { online } from '../platform/network';
import { freePin } from '../features/navigation/url-state';
import { onSettle } from '../features/map/settle';
import { endSpotCamera, spotCameraTarget, type SpotDestination } from '../features/map/spot-camera';
import { traceMark } from '../platform/trace';
import type { PreviewContext } from './context';
import type { PreviewOps } from './display-ops';
import type { PointWiring } from './point-wiring';

/** A tap this soon after the camera stops only stopped the map. */
const SETTLE_MS = 150;

/**
 * Follows the map camera into the clock, timeline, URL and point card. Every map tap goes through one
 * handler: it opens the point at `snap`'s launch, moves an open card there, or takes the Windgram back to the card.
 */
const GPU_RELOAD_KEY = 'av.gpu-reload', GPU_RELOAD_GAP_MS = 60_000;

/** Reads, or with `value` writes, a session entry; blocked storage reads as nothing. */
function sessionValue(key: string, value?: string): string | null {
  try {
    if (value === undefined) return sessionStorage.getItem(key);
    sessionStorage.setItem(key, value);
  } catch { /* blocked storage */ }
  return null;
}

export function installMapWiring(ctx: PreviewContext, ops: PreviewOps, map: maplibregl.Map, point: PointWiring,
  showMapFailure: (error: unknown) => void, { snap, reticlePick, held, collapse }: {
    snap(at: GeoPoint, zoom: number): GeoPoint | null;
    reticlePick(point: { x: number; y: number }): GeoPoint | null;
    held(): boolean;
    collapse(): void;
  }): void {
  const { writer } = ctx.store, { live, state, history } = ctx;

  const followsView = () => requestedModel(ctx.intent().model, ctx.forecast()) === AUTO_MODEL_ID;

  function syncMapClock(settled: boolean): void {
    const camera = live.camera;
    if (!live.map || !camera) return;
    const next = camera.sync(settled, live.point?.clockPoint() ?? undefined);
    if (!Number.isFinite(next.center.lat) || !Number.isFinite(next.center.lng)) return;
    // Avoid re-rendering <App /> or rebuilding the timeline's solar DOM at 60 fps mid-pan.
    if (settled || next.changed || ctx.forecast().mapCenter === null) writer.forecast({ mapCenter: next.center });
    // The Clock's daylight follows the centre once the map rests: sending it mid-pan rebuilt the whole tape every few pixels when zoomed out.
    if ((settled || next.changed || !state.clockCentred) && live.timeline) {
      state.clockCentred = true;
      live.timeline.setMapCenter(next.center.lat, next.center.lng);
    }
    if (!next.changed) return;
    const timeZone = camera.timeZone();
    writer.forecast({ timeZone, timeZoneFallback: camera.zoneFallback() });
    live.timeline?.setTimeZone(timeZone);
    ops.updateTimeUi(); ops.paintMapHorizon(); live.point?.feature.syncSelection();
  }

  const ZOOM_EPS = 1e-4;
  const syncZoomBounds = (): void => {
    const min = map.getMinZoom?.(), max = map.getMaxZoom?.();
    if (min === undefined || max === undefined) return;
    const z = map.getZoom();
    writer.forecast({ atMinZoom: z <= min + ZOOM_EPS, atMaxZoom: z >= max - ZOOM_EPS });
  };
  syncZoomBounds();
  map.on('zoomend', syncZoomBounds);
  let settledAt = -Infinity, moving = false;
  map.on('click', event => {
    // A tap that stopped a moving map (a pan, a fling or the card's own ease) does nothing else; the popover stack swallows one that closed a popover.
    // While planning or downloading, map clicks belong to that view: one opens no forecast over it.
    if (ctx.mapFailed() || moving || performance.now() - settledAt < SETTLE_MS || routeOpen.peek() || packsOpen.peek()) return;
    const input = event.originalEvent;
    if (input?.ctrlKey || input?.shiftKey || input?.metaKey) return;
    history.cancelRestore();
    if (ctx.store.view.point.value.expanded) { collapse(); return; }
    state.pending = null;
    if (live.glide?.pick(normalizePoint(event.lngLat.lat, event.lngLat.lng))) return;
    // A tap on the touch reticle's chip opens the point the chip reads, not the spot under the finger.
    const clicked = reticlePick(event.point) ?? normalizePoint(event.lngLat.lat, event.lngLat.lng);
    // Shift-click belongs to box zoom, so Alt keeps the clicked point.
    void point.open((event.originalEvent?.altKey ? null : snap(clicked, map.getZoom())) ?? freePin(clicked));
  });
  if (live.camera?.zoneReady) void live.camera.zoneReady.then(() => syncMapClock(true));
  let turning = false, latestAuto: object | null = null;
  function cancelAuto() {
    turning = false;
    latestAuto = null;
    history.cancelRestore();
    ctx.forecastSession.cancelAuto();
  }
  map.on('move', () => {
    if (turning && !held()) cancelAuto();
    syncMapClock(false); point.syncPosition();
  });
  map.on('resize', () => { point.syncPosition(); });
  const hasTag = (event: unknown, tag: string): boolean => Boolean(event && typeof event === 'object' && tag in event);
  let spotAutoTarget: SpotDestination | null = null;
  map.on('movestart', event => {
    // MapLibre 6.16 can also count a short pinch, twist or tilt as a two-finger tap on release.
    const input = event?.originalEvent;
    if (input?.type === 'touchmove' && 'touches' in input && input.touches.length === 2 && map.doubleClickZoom.isEnabled()) {
      map.doubleClickZoom.disable();
      map.doubleClickZoom.enable();
    }
    moving = true;
    turning = false;
    const pointCamera = hasTag(event, 'pointCamera'), spotCamera = hasTag(event, 'spotCamera');
    if (!pointCamera) point.cancelEase();
    if (!spotCamera) { spotAutoTarget = null; endSpotCamera(map, false); }
    if (followsView() && !hasTag(event, 'previewHistory') && !hasTag(event, 'terrainCamera') && !pointCamera) {
      if (spotCamera) {
        const pending = spotCameraTarget(map);
        if (pending && pending !== spotAutoTarget && !history.restoring()) {
          spotAutoTarget = pending;
          void ctx.forecastSession.loadAuto();
        }
      } else if (map.getTerrain?.() && held()) turning = true;
      else cancelAuto();
    }
  });
  map.on('moveend', event => {
    const spotCameraMove = hasTag(event, 'spotCamera');
    const spotEnd = endSpotCamera(map, spotCameraMove);
    if (spotEnd === 'staging') return;
    const spotSettled = spotEnd === 'settled';
    if (moving) { settledAt = performance.now(); traceMark('av:settled', { frame: null, layer: null, buildId: null }); }
    moving = false;
    spotAutoTarget = null;
    syncMapClock(true); point.syncPosition(); ops.updateScale();
    const pointCameraMove = hasTag(event, 'pointCamera') || hasTag(event, 'terrainCamera') || (turning && held());
    turning = false;
    if (followsView() && (pointCameraMove || spotSettled)) ops.updateWind();
    if (ctx.build() && !ctx.forecast().expired) ops.updateTimeUi();
    if (followsView() && !history.restoring() && !pointCameraMove && !spotSettled) {
      const run = (latestAuto = {});
      void Promise.resolve(ctx.forecastSession.loadAuto()).finally(() => {
        if (latestAuto === run && state.pending?.site && ctx.build() && !ctx.forecast().pendingModel) void ops.openPendingSite();
      });
    }
    // The camera replaces its entry: Back steps through choices (Field, model, time, site, route), not pans.
    if (state.urlReady && !history.restoring()) ops.writeUrl('replace');
    ops.refreshSeam();
  });
  // Wind keeps its field through a gesture and loads the new view as the camera pauses.
  // Registered after `moveend` clears `spotCamera` so staging `jumpTo` skips `updateWind` while final arrival runs it once.
  ctx.lifecycle.signal.addEventListener('abort', onSettle(map, () => {
    if (!followsView() && !spotCameraTarget(map)) ops.updateWind();
  }), { once: true });
  // A lost GPU context drops deck.gl's GL objects (Field and wind); MapLibre rebuilds only its own layers.
  // A reload rebuilds everything and the URL brings the view back. It runs online, or offline when the service
  // worker controls the page and a saved area covers the view, and waits for any running pack download. When a
  // restore does not reload (offline without a covering area, download running, blocked storage, or a second loss
  // within a minute), Field and wind publish as unavailable with a Reload notice so nothing reads ready over an empty map.
  const canReload = (): boolean => {
    if (packsProgress.peek() !== null) return false;
    if (navigator.onLine) return true;
    if (!hasPackWorker()) return false;
    const areas = heldAreas.peek();
    if (!areas.length) return false;
    const center = map.getCenter();
    return areas.some(box => withinGeographicBounds(center.lat, normalizeLon(center.lng), box));
  };
  let reloading = false;
  map.on('webglcontextrestored', () => {
    if (ctx.aborted()) return;
    if (state.urlReady && !history.restoring()) ops.writeUrl('replace');
    let done = false;
    const tryReload = (): boolean => {
      if (done || ctx.aborted() || !canReload()) return false;
      if (state.urlReady && !history.restoring()) ops.writeUrl('replace');
      // Storage that cannot hold the mark cannot space the reloads either, so the map stays as it is.
      const mark = String(Date.now());
      sessionValue(GPU_RELOAD_KEY, mark);
      if (sessionValue(GPU_RELOAD_KEY) !== mark) { done = true; return false; }
      done = true;
      location.reload();
      return true;
    };
    const recent = Date.now() - Number(sessionValue(GPU_RELOAD_KEY) ?? 0) < GPU_RELOAD_GAP_MS;
    if (!reloading && !recent) {
      reloading = true;
      if (tryReload()) return;
      if (!done) {
        addEventListener('online', tryReload, { signal: ctx.lifecycle.signal });
        ctx.lifecycle.signal.addEventListener('abort', effect(() => { void packsProgress.value; void heldAreas.value; tryReload(); }), { once: true });
      }
    }
    const current = ctx.store.view.overlay.peek();
    const build = ctx.build(), layer = ctx.layer(), frame = ctx.selectedFrame();
    const requested = current.requested ?? current.displayed ?? (build && layer && frame ? { build, layer, frame } : null);
    writer.overlay({ ...emptyOverlay, requested, replacementFailed: true });
    writer.wind({ status: 'unavailable', displayed: false, overview: false });
    writer.notices({ gpuLost: true });
  });
  // Basemap hosts have no SLA: repeated failures with no tile loaded show one notice; a loaded tile clears it.
  const basemap = basemapHealth(), satHealth = basemapHealth();
  map.on('error', (event: { error?: unknown; sourceId?: string }) => {
    if (ctx.mapFailed()) return;
    if (event.error instanceof maplibregl.GPUInitializationError) { showMapFailure(event.error); return; }
    if (event.sourceId === SATELLITE_SOURCE_ID) {
      const status = (event.error as { status?: unknown } | undefined)?.status;
      if (status !== 404 && online.peek() && ctx.intent().satelliteActive && satHealth.fail(Date.now())) writer.notices({ satelliteFailed: true });
      return;
    }
    if (basemapEvent(event) && online.peek() && basemap.fail(Date.now())) writer.notices({ basemapDown: true });
  });
  map.on('sourcedata', (event: { sourceId?: string; tile?: unknown }) => {
    if (!event.tile) return;
    if (event.sourceId === SATELLITE_SOURCE_ID) {
      satHealth.ok(Date.now());
      if (ctx.store.view.notices.peek().satelliteFailed) writer.notices({ satelliteFailed: false });
      return;
    }
    if (!basemapEvent(event)) return;
    basemap.ok(Date.now());
    if (ctx.store.view.notices.peek().basemapDown) writer.notices({ basemapDown: false });
  });
  const reconnect = basemapReconnect(map, online.peek());
  ctx.lifecycle.signal.addEventListener('abort', effect(() => reconnect(online.value)), { once: true });
  map.once('style.load', () => {
    if (ctx.aborted() || ctx.mapFailed()) return;
    if (!ctx.startup.camera) ops.focusRegion(ctx.intent().model);
    writer.forecast({ mapReady: true });
    syncZoomBounds();
    ops.updateOverlay(); ops.refreshSeam(); ops.writeUrl('replace');
    void ops.openPendingGlide?.();
  });
}
