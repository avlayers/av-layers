import { pointWindVisible } from '../stores/app-store';
import { routeAside, packsOpen } from './exclusive-panels';
import { copyText } from '../features/navigation/share-link';
import type { XcSettings } from '../features/xc/xc-settings';
import { RIDGE_BUILD } from '../features/ridge/ridge-release';
import { clearStoredRoutes } from './route-wiring';
import { asStartField, CLOUD_COVER_OVERLAY, cloudsPrecluded, convergenceLayer, DEFAULT_OVERLAYS, fieldOf, overlayIntent, overlaysOf, type MoreSet } from '../features/controls/field-overlays';
import { AUTO_MODEL_ID, drawableFrames, normalizePoint, type GeoPoint, type PointHorizon } from '@av/client';
import { withinGeographicBounds } from '@av/contracts/geometry';
import { regionBounds } from '../features/controls/topbar-model';
import { fixture } from './services';
import { liftLayerFor } from '../layers/registry';
import { requestedModel, validatedCustomLayer } from '../features/forecast/forecast-model';
import { capSatelliteOpacities, opacityKey } from '../stores/layer-opacity';
import { satelliteActive } from '../features/map/basemap';
import { online } from '../platform/network';
import type { PreviewContext } from './context';
import { pinShownHour, type PreviewOps } from './display-ops';
import type { PreviewCommands } from './preview-commands';
import type { Site } from '../features/sites/site-catalog';
import { zoneClock } from './overlay-status';
import { nearestSites, prepareSearch, searchSites, siteHit } from '../features/sites/site-search';
import { defaultName, sameSavedSpot, type SavedPlace } from '../features/sites/saved-places';
import { easePointIntoClearView } from '../features/point/point-camera';
import { lonNear } from '../features/map/mercator';
import { moveToSpot, spotCameraTarget } from '../features/map/spot-camera';
import { prefersReducedMotion } from '../platform/layout';
// Eager: a lazy link builder saved 690 B gzip but left the Settings rows dead until its chunk loaded.
import { googleMapsLink, meteoblueLink, windyLink, type ElsewhereView } from '../features/point/elsewhere';
import { translateWindHeight } from '../features/wind/wind-model';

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
const SITE_ZOOM = 11;
/** Sites the search lists before typing: a few recent, then nearby ones, and near the user within `NEAR_ME_M`. */
const RECENT_SHOWN = 3, NEARBY_SITES = 5, NEAR_ME_SITES = 8, NEAR_ME_M = 200_000;

/** `-45.03121, 168.66270`: decimal degrees, latitude first, as Google, Apple and OSM maps and most flight apps paste them. */
export const pointCoordsText = (at: GeoPoint): string => `${at.lat.toFixed(5)}, ${lonNear(at.lon, 0).toFixed(5)}`;

/** Focuses the open point: the Windgram when expanded, else the card. */
function focusPointOr(fallback?: HTMLElement): void {
  const shown = [...document.querySelectorAll<HTMLElement>('#point-body, #point-summary')].find(node => !node.closest('[hidden], [inert]'));
  (shown ?? fallback)?.focus();
}

/** The commands the UI calls; each updates intent, then the channels, preferences and URL. */
export function createCommands(ctx: PreviewContext, ops: PreviewOps): PreviewCommands {
  const { writer } = ctx.store, { live, history, state } = ctx, preferences = ctx.startup.preferences;
  const opacity = createOpacityGesture();
  let hintTimer: ReturnType<typeof setTimeout> | null = null;
  /** Last custom point unstarred while still open, so re-starring before close restores its name and terrain sectors. */
  let unstashed: { place: SavedPlace; session: number } | null = null;
  /** The jump whose switch to Auto is loading, or null. */
  let autoJump: object | null = null;

  /** Stores the shown view's opacity beside earlier stored choices; a linked opacity for another view stays unsaved. */
  const saveOpacity = (): void => {
    const cur = ctx.intent(), key = opacityKey(cur.theme, cur.customLayer, cur.satelliteActive, Boolean(cur.xcDistance));
    preferences.setOpacityChoices({ ...preferences.opacityChoices(), [key]: cur.opacity });
    ops.writeUrl('replace');
  };

  /** The Field the pilot chose, drawn or not in this view. */
  const chosen = () => ctx.intent().requestedLayer;

  /** Stores the shown row toggles as the chosen Field's set. */
  const saveOverlays = (): void => {
    const field = fieldOf(chosen());
    if (!field) return;
    const stored = preferences.fields(), currentSet = overlaysOf(ctx.intent());
    const set = field === 'cloud-cover-total' ? { ...currentSet, clouds: false } : currentSet;
    preferences.setFields({ ...stored, sets: { ...stored.sets, [field]: set }, last: asStartField(field) ?? stored.last });
  };
  /** Stores one Layers switch for every Field; the others keep their stored state, whatever a link shows now. */
  const saveMore = (patch: Partial<MoreSet>): void => { const stored = preferences.fields(); preferences.setFields({ ...stored, more: { ...stored.more, ...patch } }); };

  const setXc = (patch: Partial<XcSettings>): void => {
    writer.intent(patch);
    preferences.setFields({ ...preferences.fields(), ...patch });
    ops.syncChannels();
    ops.writeUrl('replace');
  };

  /** Routine layer, reference and Layers changes replace the current history entry; only view transitions push. */
  let pairedWindStop: { agl: number; msl: number; groundM: number | null } | null = null;
  const localGroundM = (): number | null => {
    const point = ctx.store.view.point.value;
    const pointElev = point.open ? (point.elevationM ?? point.site?.altitude ?? null) : null;
    if (pointElev !== null && Number.isFinite(pointElev)) return pointElev;
    const center = live.map?.getCenter();
    return center ? (live.wind?.groundAt?.(center.lat, center.lng) ?? null) : null;
  };
  const showLayer = (
    patch: Partial<Pick<ReturnType<typeof ctx.intent>, 'reference' | 'customLayer' | 'requestedLayer' | 'convergenceLinesVisible' | 'cloudsVisible' | 'rainVisible' | 'windVisible' | 'windHeight' | 'fixedWindHeight' | 'fixedMslWindHeight' | 'liftVisible' | 'ridge' | 'xcDistance'>>,
    mode: 'push' | 'replace' = 'replace',
    afterIntent?: () => void
  ): void => {
    history.cancelRestore();
    live.timeline?.cancelGesture();
    writer.intent({ liftVisible: true, ...patch, peeking: false });
    afterIntent?.();
    // Select first, so a Field shown again loads the new layer, not the one it hid with.
    ops.updateOverlay(); ops.syncChannels(); ops.updateTimeUi(); ops.writeUrl(mode);
    void ctx.forecastSession.loadAuto();
  };

  const commands: PreviewCommands = {
    async selectModel(model, temporary) {
      if (ctx.mapFailed()) return;
      if (!temporary) state.outlook = null;
      if (model !== AUTO_MODEL_ID) autoJump = null;
      live.timeline?.cancelGesture();
      history.cancelRestore();
      state.routeRun = false;
      // A model that draws in the camera keeps the view and redraws the open point; one that doesn't takes the map to its region once its build commits.
      const away = !ops.inView(model), release = live.point?.hold(away ? null : model);
      // What a link still has to open waits aside; a later pick, tap or switch replaces it.
      const set = state.pending, aside = away ? { aside: set?.aside === undefined ? set : set.aside } : null;
      if (aside) state.pending = aside;
      // The next model opens on the hour on screen.
      if (model !== AUTO_MODEL_ID) pinShownHour(ctx);
      // Auto's hold lasts until a build ends it, since a map move restarts its resolve; a switch that settles with Auto not taken ends it.
      const switched = await ctx.forecastSession.load(model, undefined, !temporary).finally(() => { if (model !== AUTO_MODEL_ID || ctx.intent().model !== AUTO_MODEL_ID) release?.(); });
      const committed = switched === true || (switched === undefined && ctx.intent().model === model);
      if (aside && state.pending === aside) {
        state.pending = committed ? null : aside.aside;
        if (committed) ops.focusRegion(model);
      }
      await live.point?.settled();
    },
    modelInView: model => ops.inView(model),
    autoAfterJump(at) {
      // A jump without a card (Locate) also replaces a pending fit to the model's region.
      if (state.pending?.aside !== undefined) state.pending = null;
      // The model loading decides (under the outlook view, the one it returns to). An earlier jump's Auto still loading resolves again for this view.
      if (!autoJump) {
        const model = state.outlook?.from ?? requestedModel(ctx.intent().model, ctx.forecast()), bounds = model === AUTO_MODEL_ID || fixture ? undefined : regionBounds(model), { lat, lon } = normalizePoint(at.lat, at.lon);
        if (!bounds || withinGeographicBounds(lat, lon, bounds)) return false;
      }
      const jump = autoJump = {};
      // A failed Auto keeps the model on screen, and the site waiting on it opens there.
      void commands.selectModel(AUTO_MODEL_ID).finally(() => {
        if (autoJump !== jump) return;
        autoJump = null;
        void ops.openPendingSite();
      }).catch(() => {});
      return true;
    },
    // While Lift draws in place of a Field this model lacks, the Field stays chosen.
    selectReference(reference) {
      const cur = ctx.intent();
      if (reference === cur.reference) return;
      const previousReference = cur.reference;
      let nextHeight = cur.windHeight;
      let fixedWindHeight = cur.fixedWindHeight;
      let fixedMslWindHeight = cur.fixedMslWindHeight;
      const ground = localGroundM();
      if (typeof cur.windHeight === 'number') {
        if (reference === 'msl' && pairedWindStop?.agl === cur.windHeight && pairedWindStop.groundM === ground) {
          nextHeight = pairedWindStop.msl;
        } else if (reference === 'agl' && pairedWindStop?.msl === cur.windHeight && pairedWindStop.groundM === ground) {
          nextHeight = pairedWindStop.agl;
        } else {
          const translated = translateWindHeight(cur.windHeight, previousReference, reference, ground) as number;
          pairedWindStop = reference === 'msl'
            ? { agl: cur.windHeight, msl: translated, groundM: ground }
            : { agl: translated, msl: cur.windHeight, groundM: ground };
          nextHeight = translated;
        }
        if (reference === 'msl') fixedMslWindHeight = nextHeight as number;
        else fixedWindHeight = nextHeight as number;
      } else if (reference === 'msl' && ground !== null && (fixedMslWindHeight === undefined || fixedMslWindHeight <= ground)) {
        fixedMslWindHeight = translateWindHeight(fixedWindHeight, 'agl', 'msl', ground) as number;
      }
      const keepHidden = !cur.liftVisible && cur.windVisible;
      showLayer(
        {
          reference,
          windHeight: nextHeight,
          fixedWindHeight,
          ...(fixedMslWindHeight !== undefined ? { fixedMslWindHeight } : {}),
          ...(keepHidden ? { liftVisible: false } : {})
        },
        'replace',
        () => live.wind?.setReference?.(reference, previousReference, nextHeight)
      );
    },
    selectLayer(selected) {
      // Convergence draws as the Terrain and wave switch says, whichever of its layers was asked for.
      const layer = selected === 'lift' ? null : fieldOf(selected) === 'bl-convergence' ? convergenceLayer(ctx.intent().terrainWave) : selected;
      const from = fieldOf(chosen()), to = fieldOf(layer);
      if (to !== from) { state.previousField = from; saveOverlays(); }
      const cur = ctx.intent();
      // Each Field brings back the overlays it had when the pilot last left it.
      const overlays = to !== from && to ? preferences.fields().sets[to] ?? DEFAULT_OVERLAYS[to] : null;
      const windChanged = Boolean(overlays && overlays.wind !== cur.windVisible && live.wind && ctx.store.view.wind.value.supported);
      // A Field the model in view lacks stays chosen: Lift draws until a model with it comes into view.
      showLayer(
        {
          customLayer: validatedCustomLayer(ctx.build(), layer),
          requestedLayer: layer,
          ridge: false,
          xcDistance: false,
          ...(overlays ? overlayIntent(overlays) : to === 'cloud-cover-total' ? { cloudsVisible: false } : {}),
          ...(windChanged ? { windVisible: overlays!.wind } : {})
        },
        'replace',
        windChanged ? () => live.wind!.set({ style: cur.windStyle, visible: overlays!.wind, paused: cur.windPaused, height: cur.windHeight }, 'defer') : undefined
      );
      const prevFields = preferences.fields();
      const last = asStartField(to) ?? (prevFields.last === 'xc-distance' ? 'lift' : prevFields.last);
      if (last !== prevFields.last) preferences.setFields({ ...prevFields, last });
    },
    selectRidge() {
      if (!RIDGE_BUILD) return;
      if (!ctx.intent().ridge && !ctx.intent().xcDistance) state.previousField = fieldOf(chosen());
      showLayer({ ridge: true, xcDistance: false });
    },
    selectXcDistance() {
      if (!ctx.intent().ridge && !ctx.intent().xcDistance) state.previousField = fieldOf(chosen());
      showLayer({ xcDistance: true, ridge: false });
      preferences.setFields({ ...preferences.fields(), last: 'xc-distance' });
    },
    setXcShape: xcShape => setXc({ xcShape }),
    setXcWindow: xcWindow => setXc({ xcWindow }),
    setXcPolar: xcPolar => setXc({ xcPolar }),
    setXcHatches: xcHatches => setXc({ xcHatches }),
    hint(text, tone = 'info') {
      if (ops.showHint) { ops.showHint(text, tone); return; }
      writer.notices({ hint: text, hintTone: tone });
      if (hintTimer !== null) clearTimeout(hintTimer);
      hintTimer = setTimeout(() => { hintTimer = null; if (ctx.store.view.notices.value.hint === text) writer.notices({ hint: '', hintTone: 'info' }); }, 3000);
    },
    revealPoint() {
      const at = ctx.store.view.point.value.at;
      if (at && live.map) easePointIntoClearView(live.map, document, at, true);
    },
    copyPointCoords() {
      const at = live.point?.feature.current?.point;
      if (!at) return;
      const text = pointCoordsText(at);
      void copyText(text, commands.hint, `Copied ${text}`);
    },
    shareView() {
      ops.shareView?.();
    },
    pointElsewhere() {
      const at = live.point?.feature.current?.point, intent = ctx.intent(), point = ctx.store.view.point.value;
      if (!at) return null;
      const view: ElsewhereView = {
        lat: at.lat, lon: lonNear(at.lon, 0), zoom: live.map?.getZoom() ?? 9, validMs: point.validMs ?? null, nowMs: Date.now(),
        model: ctx.build()?.manifest.model ?? intent.model, layer: intent.customLayer, wind: intent.windVisible ? intent.windHeight : null,
        reference: intent.reference, groundM: point.elevationM ?? null, liftMslM: point.card?.liftMslM ?? null, isobars: intent.isobarsVisible
      };
      return { Windy: windyLink(view), Meteoblue: meteoblueLink(view), 'Google Maps': googleMapsLink(view) };
    },
    selectPreviousField() {
      const cur = ctx.intent();
      const previous = (cur.ridge || cur.xcDistance) ? (state.previousField ?? fieldOf(chosen()) ?? 'lift') : state.previousField;
      if (previous) commands.selectLayer(previous);
    },
    prepareLayer(target) {
      const current = ctx.build(), frame = ctx.selectedFrame();
      const id = validatedCustomLayer(current, target === 'lift' ? liftLayerFor(ctx.intent().reference) : fieldOf(target) === 'bl-convergence' ? convergenceLayer(ctx.intent().terrainWave) : target);
      if (current && frame && id) return live.overlay?.prepare(id, frame);
    },
    prepareWeatherChannel(channel) {
      const frame = ctx.selectedFrame();
      if (channel === 'lift') commands.prepareLayer('lift');
      else if (channel !== 'wind' && channel !== 'convergenceLines' && frame) ops.prepareFrame(frame, channel);
    },
    setTheme(theme) {
      if (ctx.intent().theme === theme) return;
      writer.intent({ theme });
      preferences.setTheme(theme);
      ops.syncChannels();
      ops.writeUrl('replace');
    },
    setWindgramTheme(theme) {
      if (ctx.intent().windgramTheme === theme) return;
      writer.intent({ windgramTheme: theme });
      preferences.setWindgramTheme(theme);
      live.point?.feature.syncSelection();
    },
    toggleWeatherLayer(channel) {
      const cur = ctx.intent();
      if (channel === 'clouds' && cloudsPrecluded(cur)) {
        commands.hint(CLOUD_COVER_OVERLAY);
        return;
      }
      if (channel === 'wind') {
        live.wind?.set({ style: cur.windStyle, visible: cur.peeking ? true : !cur.windVisible, paused: cur.windPaused, height: cur.windHeight });
        saveOverlays();
        return;
      }
      const key = `${channel}Visible` as const;
      writer.intent({ [key]: !cur[key], peeking: false });
      ops.syncChannels();
      ops.writeUrl('replace');
      if (channel === 'isobars') saveMore({ isobars: !cur.isobarsVisible });
      else if (channel === 'convergenceLines') saveMore({ convergenceLines: !cur.convergenceLinesVisible });
      else if (channel !== 'lift') saveOverlays();
    },
    setRidgeHatches(ridgeHatches) {
      writer.intent({ ridgeHatches });
      saveMore({ ridgeHatches });
      ops.writeUrl('replace');
    },
    setAscentOnly(ascentOnly) {
      writer.intent({ ascentOnly });
      ops.syncChannels();
      ops.writeUrl('replace');
      saveMore({ ascentOnly });
    },
    setAirspace(airspace) {
      writer.intent({ airspaceVisible: airspace, peeking: false });
      ops.syncChannels();
      live.point?.syncAirspace();
      ops.writeUrl('replace');
      saveMore({ airspace });
    },
    setLaunches(launches) {
      writer.intent({ sitesVisible: launches, peeking: false });
      ops.syncChannels();
      saveMore({ launches });
    },
    setSatellite(satellite) {
      const cur = ctx.intent(), active = satelliteActive({ satelliteVisible: satellite }, online.peek());
      const opacityChoices = satellite ? capSatelliteOpacities(cur.opacityChoices) : cur.opacityChoices;
      writer.intent({ satelliteVisible: satellite, satelliteActive: active, opacityChoices, peeking: false });
      if (opacityChoices !== cur.opacityChoices) preferences.setOpacityChoices(opacityChoices);
      if (!satellite && ctx.store.view.notices.peek().satelliteFailed) writer.notices({ satelliteFailed: false });
      ops.syncChannels();
      ops.writeUrl('replace');
      saveMore({ satellite });
    },
    setSatelliteSeason(satelliteSeason) {
      if (ctx.intent().satelliteSeason === satelliteSeason) return;
      writer.intent({ satelliteSeason, peeking: false });
      const stored = preferences.fields();
      const { satSeason: _prev, ...rest } = stored;
      preferences.setFields(satelliteSeason === 'base' ? rest : { ...rest, satSeason: satelliteSeason });
      ops.syncChannels();
      ops.writeUrl('replace');
    },
    setTerrainWave(terrainWave) {
      writer.intent({ terrainWave });
      saveMore({ terrainWave });
      if (fieldOf(chosen()) !== 'bl-convergence') return;
      const layer = convergenceLayer(terrainWave);
      showLayer({ customLayer: validatedCustomLayer(ctx.build(), layer), requestedLayer: layer }, 'replace');
    },
    setPeeking(peeking) {
      if (ctx.intent().peeking === peeking) return;
      writer.intent({ peeking });
      ops.syncChannels();
    },
    setOpacity(value) {
      const next = Math.min(1, Math.max(0, value)), cur = ctx.intent();
      if (cur.opacity === next) return;
      writer.intent({ opacityChoices: { ...cur.opacityChoices, [opacityKey(cur.theme, cur.customLayer, cur.satelliteActive, Boolean(cur.xcDistance))]: next } });
      ops.syncChannels();
      if (opacity.changed()) saveOpacity();
    },
    beginOpacityGesture() { opacity.begin(); },
    resetOpacityGesture() { if (opacity.reset()) saveOpacity(); },
    setUnits: units => ops.setUnits(units),
    setWind(state, dragging) {
      const visible = ctx.intent().windVisible;
      live.wind?.set(state, dragging ? 'live' : true);
      if (ctx.intent().windVisible !== visible) saveOverlays();
    },
    async setPointHorizon(horizon) {
      const next = horizon as PointHorizon;
      if (ctx.intent().pointHorizon === next) return;
      writer.intent({ pointHorizon: next });
      await live.point?.feature.loadRange();
    },
    setPointViewMode(mode) {
      // Picking a day view, such as with a shortcut, leaves the Models view.
      live.point?.closeModels();
      const nextHorizon: PointHorizon = mode === '3d' ? 'forecast' : ctx.intent().pointHorizon;
      const horizonChanged = nextHorizon !== ctx.intent().pointHorizon;
      writer.intent({ pointViewMode: mode, pointHorizon: nextHorizon });
      preferences.setPointViewMode(mode);
      if (horizonChanged) void live.point?.feature.loadRange();
      else live.point?.feature.syncViewMode?.();
      ops.writeUrl('replace');
      // 1 and 3 on the card open the Windgram in that view.
      if (live.point?.isOpen() && !ctx.store.view.point.value.expanded && !ctx.forecast().expired && ctx.forecast().pendingModel === null) live.point.expand();
    },
    selectFrame(index, mode) { state.pendingLinkedTime = null; ops.selectIndex(index, mode); },
    selectFrameId(id, mode) {
      state.pendingLinkedTime = null;
      const build = ctx.build(), index = build ? drawableFrames(build).findIndex(frame => frame.id === id) : -1;
      if (index >= 0) ops.selectIndex(index, mode);
    },
    updateRun() {
      // A second tap while the run loads must not replace the first one's hold.
      if (ctx.store.view.notices.peek().newRunState === 'loading') return;
      history.cancelRestore();
      state.routeRun = false;
      // The open point waits through the new run as a model switch's does, and the hold ends with the Update, Auto's too.
      // Focus gets a visible home because the notice holding the Update button hides.
      const release = live.point?.hold(ctx.intent().model);
      void ctx.forecastSession.updateRun().finally(release).then(async () => {
        await live.point?.settled();
        if (document.activeElement === document.body || document.activeElement?.closest('[hidden]')) focusPointOr(live.map?.getCanvas());
      }).catch(() => {});
    },
    forecastAtCenter() {
      const center = live.map?.getCenter();
      if (center) void commands.openWindgramAt(live.reticleTarget?.() ?? normalizePoint(center.lat, center.lng));
    },
    async openWindgramAt(at, opened) {
      if (!live.map || ctx.mapFailed() || !live.point) return;
      history.cancelRestore();
      state.pending = null;
      const feature = live.point.feature;
      await live.point.open(at, 'windgram', opened).then(() => { if (feature.current) focusPointOr(); }, () => {});
    },
    locate() { live.locationController?.locate(); },
    clearLocationData() {
      // Without a map (no WebGL), fixes and routes can still be on this device.
      const fix = live.locationController?.clear() ?? ctx.startup.fixes.forget();
      const camera = preferences.clearView(new URLSearchParams(window.location.search));
      const sites = preferences.clearRecentSites(live.point?.openSession());
      const routes = live.route ? live.route.forget() : clearStoredRoutes(false);
      commands.hint(fix && camera && sites && routes ? 'Location data cleared' : 'Couldn\'t clear all location data');
    },
    zoomIn() { live.map?.zoomIn(prefersReducedMotion() ? { duration: 0 } : undefined); },
    zoomOut() { live.map?.zoomOut(prefersReducedMotion() ? { duration: 0 } : undefined); },
    prepareSiteSearch: async () => {
      await live.sites?.loadWorld();
      if (!live.sites?.worldLoaded) return false;
      prepareSearch(live.sites.named()); prepareSearch(live.sites.places());
      return true;
    },
    findSites(query, from) {
      const map = live.map, catalog = live.sites;
      if (!map || !catalog) return [];
      const center = map.getCenter(), near = { lat: center.lat, lon: center.lng }, named = catalog.named();
      const bounds = map.getBounds(), west = bounds.getWest(), span = bounds.getEast() - west;
      const inView = (site: GeoPoint) => site.lat >= bounds.getSouth() && site.lat <= bounds.getNorth() && (((site.lon - west) % 360) + 360) % 360 <= span;
      const savedSites: Site[] = ctx.savedPlaces.list.peek().map(place => catalog.launchAt(place) ?? {
        name: place.name, lat: place.lat, lon: place.lon,
        ...(place.wind ? { wind: place.wind, windEstimated: true as const } : {}),
        ...(place.own ? { own: true as const } : {})
      });
      const extraSaved = savedSites.filter(site => site.own || !catalog.launchAt(site));
      if (query.trim()) return searchSites(named, catalog.places(), query, near, inView, extraSaved);
      if (from) {
        const hits = [...nearestSites(named, from, NEAR_ME_SITES, NEAR_ME_M), ...nearestSites(extraSaved, from, NEAR_ME_SITES, NEAR_ME_M)]
          .sort((a, b) => a.distanceM - b.distanceM).slice(0, NEAR_ME_SITES);
        return [{ title: 'Near me', hits }].filter(group => group.hits.length);
      }
      const saved = savedSites.map(site => siteHit(site, near));
      // Once the index has loaded, a stored launch shows its region and altitude, and one the data no longer has is left out.
      const recent = preferences.recentSites()
        .filter(site => !saved.some(other => sameSavedSpot(other, site)))
        .flatMap(site => { const known = catalog.launchAt(site) ?? (catalog.worldLoaded ? null : site); return known ? [siteHit(known, near)] : []; })
        .slice(0, RECENT_SHOWN);
      // Near this view leaves out launches listed above, so its slots show new ones.
      const listed = [...saved, ...recent];
      const nearby = nearestSites(named, near, NEARBY_SITES, undefined, site => !listed.some(other => sameSavedSpot(other, site)));
      return [{ title: 'Favourites', hits: saved, favourites: true }, { title: 'Recent', hits: recent }, { title: 'Near this view', hits: nearby }].filter(group => group.hits.length);
    },
    searchMarks() {
      const marks = live.sitesLayer?.marksFor();
      return marks && Number.isFinite(marks.validMs) ? { ...marks, hour: zoneClock(marks.validMs, ctx.forecast().timeZone, true) } : null;
    },
    locateForSearch(answer) {
      const controller = navigator.geolocation ? live.locationController : null;
      if (controller) controller.position(fix => answer(fix && { lat: fix.lat, lon: fix.lon }));
      else answer(null);
    },
    toggleSaved() {
      const point = live.point, at = point?.at();
      if (!point || !at) return;
      const existing = ctx.savedPlaces.at(at), session = point.openSession();
      if (existing) {
        unstashed = existing.own ? { place: existing, session } : null;
        ctx.savedPlaces.toggle(existing);
        return;
      }
      const launch = live.sites?.launchAt(at);
      // A catalog row with no name is a point the pilot can name. An empty string would blank the card.
      const named = launch?.name ? launch : null;
      const restored = !named && unstashed?.session === session && sameSavedSpot(unstashed.place, at) ? unstashed.place : null;
      unstashed = null;
      ctx.savedPlaces.toggle(named
        ? { name: named.name, lat: named.lat, lon: named.lon }
        : restored ?? { name: defaultName(at), lat: at.lat, lon: at.lon, own: true });
    },
    renameSaved(name) {
      const at = live.point?.at();
      if (!at) return;
      const existing = ctx.savedPlaces.at(at);
      if (existing?.own) ctx.savedPlaces.rename(existing, name);
    },
    openSite(site) {
      const map = live.map;
      if (!map || ctx.mapFailed() || !live.point) return;
      history.cancelRestore();
      const at = { lat: site.lat, lon: site.lon };
      // Broad places/towns and the download view only frame the map: no forecast opens over them.
      const downloading = packsOpen.peek(), openCard = !site.place && !downloading;
      if (!downloading) pinShownHour(ctx);
      if (openCard) {
        live.cancelPanel?.();
        const keepWind = Boolean(ctx.store.view.point.value.windOpen);
        live.point.close();
        state.pending = { site: at, view: keepWind ? { mode: 'card', windOpen: true } : null, arriving: true };
      } else if (site.place && !downloading) {
        live.point.close();
        state.pending = null;
      }
      // Under Auto the move loads the build for the new view, and the site opens when that settles.
      const currentZoom = spotCameraTarget(map)?.zoom ?? map.getZoom();
      moveToSpot(map, { lat: at.lat, lon: at.lon, zoom: site.place ? SITE_ZOOM : Math.max(currentZoom, SITE_ZOOM) });
      if (!commands.autoAfterJump(at) && openCard && requestedModel(ctx.intent().model, ctx.forecast()) !== AUTO_MODEL_ID) ops.openPendingSite();
    },
    pickPoint(at, siteName) {
      if (!live.map || ctx.mapFailed() || !live.point) return;
      live.cancelPanel?.();
      history.cancelRestore();
      const keepWind = Boolean(ctx.store.view.point.value.windOpen);
      state.pending = null;
      const pt = normalizePoint(at.lat, at.lon);
      ops.syncTimeZone(pt);
      const named = live.sites?.at(pt) ?? (siteName ? { ...pt, name: siteName } : pt);
      const curBuild = ctx.build();
      const inCurrentBounds = Boolean(curBuild && withinGeographicBounds(pt.lat, pt.lon, curBuild.manifest.descriptors.bounds));
      const pendingView = keepWind ? { mode: 'card' as const, windOpen: true } : null;
      if (requestedModel(ctx.intent().model, ctx.forecast()) === AUTO_MODEL_ID && (!inCurrentBounds || ctx.forecast().resolving)) {
        live.point.close();
        state.pending = { site: named, view: pendingView, arriving: false };
        live.map.jumpTo({ center: [pt.lon, pt.lat] });
        return;
      }
      live.map.jumpTo({ center: [pt.lon, pt.lat] }, inCurrentBounds ? { pointCamera: true } : undefined);
      if (commands.autoAfterJump(pt) || !curBuild || ctx.forecast().pendingModel !== null) {
        live.point.close();
        state.pending = { site: named, view: pendingView, arriving: false };
        return;
      }
      void live.point.open(named, undefined, undefined, { push: false });
    },
    selectPointPanel(view) {
      return Boolean(ctx.store.view.point.peek().expanded && live.point?.feature.showPanel(view));
    },
    pointAction(id) {
      if (id !== 'route') { live.point?.expand(id); return; }
      const at = live.point?.at();
      if (at) { live.route?.fromPoint(at); live.point?.close(); }
    },
    toggleRoute() {
      if (live.glide?.isOpen.peek()) {
        if (!live.glide.plan()) commands.hint(live.glide.viewState()?.to ? 'Arrival out of reach' : 'Pin an arrival first');
        return;
      }
      // With a point open the button starts there, like the card; a route set aside behind the card comes back.
      if (live.point?.at() && ctx.store.view.point.peek().open && !routeAside.peek()) { commands.pointAction('route'); return; }
      live.route?.toggle();
    },
    togglePacks() { live.packs?.toggle(); },
    retryPacks() { live.packs?.retry(); },
    backPoint() {
      const pt = ctx.store.view.point.value;
      if (state.pending?.site) commands.closePoint();
      else if (pt.full) commands.togglePointFull();
      else if (live.point?.shownAs() === 'expanded') commands.collapsePoint();
      else if (pointWindVisible(pt)) commands.togglePointWind?.(false);
      else commands.closePoint();
    },
    closePoint() {
      state.pending = null;
      const point = live.point;
      if (!point) return;
      const card = point.cardPushed?.() ?? false;
      const expanded = point.expandedPushed?.() ?? false;
      const full = point.fullPushed?.() ?? false;
      if (card && expanded) history.traverse(full ? -3 : -2, point.close);
      else if (card && !ctx.store.view.point.value.expanded) history.traverse(-1, point.close);
      else point.close();
    },
    collapsePoint() {
      const point = live.point;
      if (!point) return;
      const expanded = point.expandedPushed?.() ?? false;
      const full = point.fullPushed?.() ?? false;
      if (expanded) history.traverse(full ? -2 : -1, point.collapse);
      else point.collapse();
    },
    togglePointFull() {
      const next = !ctx.store.view.point.value.full;
      const apply = () => {
        writer.point({ full: next });
        const pushed = ops.writeUrl(next ? 'push' : 'replace');
        live.point?.setFullPushed?.(next && pushed);
      };
      if (!next && live.point?.fullPushed?.()) history.traverse(-1, apply);
      else apply();
    },
    togglePointWind(open) {
      live.point?.toggleWind?.(open);
    },
    refreshPointDiagnostics() { live.point?.feature.refreshDiagnostics(); }
  };
  return commands;
}
