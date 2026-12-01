import { AUTO_MODEL_ID, normalizePoint, type GeoPoint, type PointHorizon } from '@av/client';
import { liftLayerFor } from '../layers/registry';
import { drawable } from '../features/forecast/forecast-model';
import { opacityKey } from '../stores/layer-opacity';
import type { PreviewContext } from './context';
import type { PreviewOps } from './display-ops';
import type { PreviewCommands } from './preview-commands';
import { findSites, nearestSites, siteHit } from '../features/sites/site-search';

/**
 * Opacity slider writes: a drag saves and writes the URL once, on release; a tap or key step at
 * once. The URL entry is replaced, never pushed: opacity choices persist, so Back could not undo one.
 */
function createOpacityGesture() {
  let dragging = false, dirty = false;
  return {
    begin() { dragging = true; dirty = false; },
    /** Whether to save now; false while a drag is in progress. */
    changed(): boolean {
      if (dragging) dirty = true;
      return !dragging;
    },
    /** Ends the gesture; whether a dragged change is left to save. */
    reset(): boolean {
      const save = dragging && dirty;
      dragging = dirty = false;
      return save;
    }
  };
}

/** A searched site opens at this zoom or the map's closer one: wing icons and names show. */
const SITE_ZOOM = 11, RECENT_SITES = 5;

/** The commands the UI calls; each updates intent, then the channels, preferences and URL. */
/** Focuses the open point card, or `fallback` when no card is showing. */
function focusPointOr(fallback?: HTMLElement): void {
  const body = document.querySelector<HTMLElement>('#point-body');
  (body && !body.closest('[hidden]') ? body : fallback)?.focus();
}

export function createCommands(ctx: PreviewContext, ops: PreviewOps): PreviewCommands {
  const { writer } = ctx.store, { live, history } = ctx, preferences = ctx.startup.preferences;
  const opacity = createOpacityGesture();

  /** Stores the shown view's opacity beside earlier stored choices; a linked opacity for another view stays unsaved. */
  const saveOpacity = (): void => {
    const cur = ctx.intent(), key = opacityKey(cur.theme, cur.customLayer);
    preferences.setOpacityChoices({ ...preferences.opacityChoices(), [key]: cur.opacity });
    ops.writeUrl('replace');
  };

  const showLayer = (patch: Partial<Pick<ReturnType<typeof ctx.intent>, 'reference' | 'customLayer'>>): void => {
    live.timeline?.cancelGesture();
    writer.intent({ ...patch, liftVisible: true, peeking: false });
    ops.syncChannels();
    ops.updateOverlay(); ops.writeUrl('push');
    if (ctx.intent().model === AUTO_MODEL_ID) void ctx.forecastSession.loadAuto();
  };

  const commands: PreviewCommands = {
    selectModel(model) {
      if (ctx.mapFailed()) return;
      live.timeline?.cancelGesture();
      if (ctx.intent().model === AUTO_MODEL_ID) history.cancelRestore();
      void ctx.forecastSession.load(model);
      ops.focusRegion(model);
    },
    selectReference(reference) { showLayer({ reference, customLayer: null }); },
    selectLayer(selected) { showLayer({ customLayer: selected === 'lift' ? null : selected }); },
    prepareLayer(target) {
      const current = ctx.build(), frame = ctx.selectedFrame();
      const id = target === 'lift' ? liftLayerFor(ctx.intent().reference) : target;
      if (current && frame && drawable(current, id)) live.overlay?.prepare(id, frame);
    },
    prepareWeatherChannel(channel) {
      const frame = ctx.selectedFrame();
      if (channel === 'lift') commands.prepareLayer('lift');
      else if (channel !== 'wind' && channel !== 'convergence' && frame) ops.prepareFrame(frame, channel);
    },
    setTheme(theme) {
      if (ctx.intent().theme === theme) return;
      writer.intent({ theme });
      preferences.setTheme(theme);
      ops.syncChannels();
      ops.writeUrl('replace');
    },
    toggleWeatherLayer(channel) {
      const cur = ctx.intent();
      if (channel === 'wind') {
        live.wind?.set({ style: cur.windStyle, visible: cur.peeking ? true : !cur.windVisible, paused: cur.windPaused, height: cur.windHeight });
        return;
      }
      const key = `${channel}Visible` as const;
      writer.intent({ [key]: !cur[key], peeking: false });
      ops.syncChannels();
      ops.writeUrl('replace');
    },
    setAscentOnly(ascentOnly) {
      writer.intent({ ascentOnly });
      ops.syncChannels();
      ops.writeUrl('replace');
    },
    setPeeking(peeking) {
      if (ctx.intent().peeking === peeking) return;
      writer.intent({ peeking });
      ops.syncChannels();
    },
    setOpacity(value) {
      const next = Math.min(1, Math.max(0, value)), cur = ctx.intent();
      if (cur.opacity === next) return;
      writer.intent({ opacityChoices: { ...cur.opacityChoices, [opacityKey(cur.theme, cur.customLayer)]: next } });
      ops.syncChannels();
      if (opacity.changed()) saveOpacity();
    },
    beginOpacityGesture() { opacity.begin(); },
    resetOpacityGesture() { if (opacity.reset()) saveOpacity(); },
    setUnits: units => ops.setUnits(units),
    setWind(state) { live.wind?.set(state); },
    setPointHorizon(horizon) {
      const next = horizon as PointHorizon;
      if (ctx.intent().pointHorizon === next) return;
      writer.intent({ pointHorizon: next });
      void live.point?.feature.setHorizon(next);
    },
    setPointViewMode(mode) {
      // Picking a day view, such as with a shortcut, leaves the Models view.
      live.point?.closeModels();
      const nextHorizon: PointHorizon = mode === '3d' ? 'forecast' : ctx.intent().pointHorizon;
      const horizonChanged = nextHorizon !== ctx.intent().pointHorizon;
      writer.intent({ pointViewMode: mode, pointHorizon: nextHorizon });
      preferences.setPointViewMode(mode);
      if (horizonChanged) void live.point?.feature.setHorizon(nextHorizon);
      else live.point?.feature.syncViewMode?.();
    },
    selectFrame(index, mode) { ops.selectIndex(index, mode); },
    updateRun() {
      // Loading a run closes the point card; reopen it at the same place so the windgram stays in view,
      // and give focus a visible home because the notice holding the Update button hides.
      const point = live.point?.feature.current?.point, before = ctx.build();
      void ctx.forecastSession.updateRun().then(async () => {
        if (point && live.point && ctx.build() !== before) await live.point.feature.open(point);
        if (document.activeElement === document.body || document.activeElement?.closest('[hidden]')) focusPointOr(live.map?.getCanvas());
      }).catch(() => {});
    },
    forecastAtCenter() {
      const map = live.map;
      if (!map || ctx.mapFailed() || !live.point) return;
      const center = map.getCenter(), feature = live.point.feature;
      void feature.open(normalizePoint(center.lat, center.lng)).then(() => { if (feature.current) focusPointOr(); }).catch(() => {});
    },
    locate() { live.locationController?.locate(); },
    prepareSiteSearch: () => live.sites?.loadWorld() ?? Promise.resolve(),
    findSites(query) {
      const map = live.map, catalog = live.sites;
      if (!map || !catalog) return [];
      const center = map.getCenter(), near = { lat: center.lat, lon: center.lng }, named = catalog.named();
      const bounds = map.getBounds(), west = bounds.getWest(), span = bounds.getEast() - west;
      const inView = (site: GeoPoint) => site.lat >= bounds.getSouth() && site.lat <= bounds.getNorth() && (((site.lon - west) % 360) + 360) % 360 <= span;
      const hits = query.trim() ? findSites(named, query, near, inView) : [];
      const groups = query.trim()
        ? hits[0]?.name ? [{ title: 'In this view', hits: hits.filter(inView) }, { title: 'Elsewhere, nearest first', hits: hits.filter(hit => !inView(hit)) }] : [{ title: 'Coordinates', hits }]
        : [{ title: 'Recent', hits: preferences.recentSites().map(site => siteHit(site, near)) }, { title: 'Near this view', hits: nearestSites(named, near, 5) }];
      return groups.filter(group => group.hits.length);
    },
    openSite(site) {
      const map = live.map;
      if (!map || ctx.mapFailed() || !live.point) return;
      const at = { name: site.name, lat: site.lat, lon: site.lon, ...(site.country ? { country: site.country } : {}) };
      if (at.name) preferences.setRecentSites([at, ...preferences.recentSites().filter(recent => recent.lat !== at.lat || recent.lon !== at.lon)].slice(0, RECENT_SITES));
      live.point.close();
      map.jumpTo({ center: [at.lon, at.lat], zoom: Math.max(map.getZoom(), SITE_ZOOM) });
      // Auto picks the build for the new view first; a build change would close a point opened before it.
      const settled = ctx.intent().model === AUTO_MODEL_ID ? ctx.forecastSession.loadAuto() : Promise.resolve();
      void settled.then(() => { if (!ctx.aborted()) return live.point?.feature.open({ lat: at.lat, lon: at.lon }); }).catch(() => {});
    },
    closePoint() { live.point?.close(); },
    refreshPointDiagnostics() { live.point?.feature.refreshDiagnostics(); }
  };
  return commands;
}
