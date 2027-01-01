import { createPanelRequests, installExclusivePanels, routeOpen, glideOpen, packsOpen } from './exclusive-panels';
import { computed, effect, untracked } from '@preact/signals';
import { drawableFrames, FieldMapSource, LiftMapSource, timeZoneOffsetMinutesAt, type GeoPoint, type PinnedBuild } from '@av/client';
import { WIPE_KEY } from '@av/versions';
import type { LayerId } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import { publishClearances } from '../features/controls/clearances';
import { createLocationController } from '../features/location/location-controller';
import { BasemapChannel, ensureSatelliteMeta, resolveSatelliteMode, SATELLITE_SOURCE_ID, satelliteActive, satelliteCreditsForView, showTerrain } from '../features/map/basemap';
import { closeCredits, createMap, createMapCamera, maplibregl, setModelCredit } from '../features/map/map-controller';
import { installTerrainView } from '../features/map/terrain-view';
import { installNorthCompass } from '../features/map/north-compass';
import { ConvergenceLinesChannel } from '../features/lift-map/convergence-lines-channel';
import type { ChannelView, MapChannel } from '../channels/channel';
import type { CloudBaseLinesChannel } from '../features/lift-map/cloud-base-lines';
import { CLOUD_PLANE_BYTES } from '../features/lift-map/cloud-base-prep';
import { FIELD_ENCODINGS } from '@av/contracts/wind-data';
import { scalarLayer } from '../layers/registry';
import { LiftMapOverlay } from '../features/lift-map/lift-map-overlay';
import { COVER_PLANE_BYTES, fieldKind, liftKind } from '../features/lift-map/numeric-kinds';
import { registerWorkerWhenPresented } from '../features/packs/worker-registration';
import { SkyComposite } from '../features/sky/sky-composite';
import { SiteCatalog, type Site } from '../features/sites/site-catalog';
import { UNSAVED_PLACES, spotKey, type SavedPlace } from '../features/sites/saved-places';
import { SitesChannel } from '../features/sites/sites-layer';
import { createClock } from '../shell/clock';
import { hoverHtml } from '../shell/hover';
import { stepDayIndex, stepFrameIndex } from '../features/timeline/steps';
import { bandSwatches } from '../layers/bands';
import { createClockStars, followClockStars } from './clock-stars';
import { reloadOnDeploy } from '../platform/deploy-reload';
import { constrainedNetwork, offWifi } from '../platform/connection';
import { onNetworkChange, online } from '../platform/network';
import { PRESENTED_WAIT_MS } from '../platform/trace';
import type { PreviewStore } from '../stores/app-store';
import { createCommands } from './command-handlers';
import { createPreviewContext } from './context';
import type { FirstVisitArea } from './first-visit';
import { createDisplayOps, installDerivedViews, type PreviewOps } from './display-ops';
import { frameIntent } from './frame-intent';
import { createForecastWiring } from './forecast-wiring';
import { markFieldless, markFieldMissing, markLiftUnsupported, markNumericUnavailable, validatedCustomLayer } from '../features/forecast/forecast-model';
import { fieldOf, otherRowLayers } from '../features/controls/field-overlays';
import { LiftRouter, type FallbackScope } from './lift-router';
import { PresentationClock, type ShownHour } from './presentation-clock';
import { installMapWiring } from './map-wiring';
import { packsProgress, createPackWiring } from './pack-wiring';
import { createDismissStack } from './dismiss-stack';
import { layerDepth, layerPop } from './layer-history';
import { overlayUiChanged, sameSelection } from './overlay-status';
import { createPageLifecycle } from './page-lifecycle';
import { installMapReadout, lazyHazardLookup, type MapReadout } from '../features/lift-map/map-readout';
import { readRidge, type RidgeDisplay } from '../features/ridge/ridge-readout';
import type { XcDisplay } from '../features/xc/xc-status';
import { RIDGE_BUILD, RIDGE_VISIBLE_ZOOM } from '../features/ridge/ridge-release';
import { createVisibleBounds } from '../features/map/visible-bounds';
import { installMapReticle, reticleParts, visibleCentre, type MapReticle } from '../features/lift-map/map-reticle';
import { COARSE_MEDIA } from '../platform/layout';
import type { GlideOpenOptions } from '../features/glide/glide-settings';
import { createPointWiring } from './point-wiring';
import { closeSnowglobe, closeSnowglobeMenu, flushSnowglobeBrowserUrl, resetSnowglobeState, setSnowglobeUrlFlushHook, snowglobeOpen } from './snowglobe-state';
import type { PreviewCommands } from './preview-commands';
import { installShortcuts, type ShellActions } from './shortcuts';
import { singleKeysEnabled } from '../features/controls/single-keys';
import { apiBaseUrl, offlineFixture, type Services } from './services';
import { reportLiftFallback } from './lift-fallback-report';
import type { DiscoveryHandoff } from './discovery-handoff';
import { createUrlWiring } from './url-wiring';
import { createWindWiring } from './wind-wiring';
import { packsSupported } from '../features/packs/pack-flag';
import { createRouteWiring } from './route-wiring';
import type { RoutePlannerModule } from '../features/route/route-types';
import { AirspaceChannel } from '../features/airspace/airspace-channel';
import { AIRSPACE_TAG } from '../features/airspace/airspace-release';

/** Longest wait for the first forecast picture before DEM terrain loads anyway. */
const TERRAIN_WAIT_MS = 3000;

export interface PreviewApp {
  readonly Example?: FirstVisitArea['Example'];
  readonly store: PreviewStore;
  readonly commands: PreviewCommands;
  readonly services?: Pick<Services, 'api' | 'mapSource'> & Partial<Pick<Services, 'pointSeries'>> & { readonly sites?: () => SiteCatalog | null };
  start(root: HTMLElement, shell?: ShellActions): void;
  dispose(): void;
}

/**
 * Composition root: builds the shared context and the wiring modules, then on `start` creates
 * the map, its channels (basemap, lift map, sky weather, wind), the timeline, the point card
 * and the shortcuts. Behaviour lives in the wiring modules; this file connects them.
 */
export function createPreviewApp(options: {
  services?: Services; handoff?: DiscoveryHandoff;
  /** The route planner chunk; without it the planner stays closed. */
  routePlanner?: () => Promise<RoutePlannerModule>;
  /** Where a bare first visit opens (`first-visit.tsx`). */
  firstVisit?: FirstVisitArea | null;
} = {}): PreviewApp {
  // The session notifies the display. Only event handlers read back the session or write the URL.
  const ctx = createPreviewContext(() => session, options.services, options.firstVisit);
  const { store, live, state, services, startup } = ctx, { writer, view } = store;
  const display = createDisplayOps(ctx, () => url.writeUrl('replace'));
  const url = createUrlWiring(ctx, display);
  const ops: PreviewOps = { ...display, ...url };
  const session = createForecastWiring(ctx, ops, options.handoff ?? null);
  const commands = createCommands(ctx, ops);
  const page = createPageLifecycle(ctx, ops);

  function start(root: HTMLElement, shell?: ShellActions): void {
    if (live.map || state.destroyed) return;
    // First visible forecast picture (Field — coarse or detail — or wind, including field=0), or PRESENTED_WAIT_MS if none lands.
    let forecastVisible = false;
    const onForecastVisible = new Set<() => void>();
    const markForecastVisible = () => {
      if (forecastVisible) return;
      forecastVisible = true;
      const listeners = [...onForecastVisible];
      onForecastVisible.clear();
      for (const listener of listeners) listener();
    };
    const stopForecastWatch = effect(() => {
      if (forecastVisible) return;
      if (view.overlay.value.displayed || view.wind.value.displayed) markForecastVisible();
    });
    ctx.lifecycle.signal.addEventListener('abort', () => { stopForecastWatch(); onForecastVisible.clear(); }, { once: true });
    const whenFirstForecast = (waitSignal: AbortSignal = ctx.lifecycle.signal): Promise<void> => new Promise(resolve => {
      if (waitSignal.aborted) return;
      if (forecastVisible) { resolve(); return; }
      const stop = () => { onForecastVisible.delete(done); clearTimeout(timer); waitSignal.removeEventListener('abort', stop); };
      const done = () => { stop(); resolve(); };
      const timer = setTimeout(done, PRESENTED_WAIT_MS);
      onForecastVisible.add(done);
      waitSignal.addEventListener('abort', stop, { once: true });
    });
    void registerWorkerWhenPresented(whenFirstForecast);
    reloadOnDeploy(ctx.lifecycle.signal, () => packsProgress.peek() !== null, () => { ops.writeUrl?.('replace'); });
    const installHost = root.querySelector<HTMLElement>('#install-host');
    if (installHost) {
      void whenFirstForecast().then(async () => {
        if (ctx.lifecycle.signal.aborted) return;
        const { startInstallOffer } = await import('../features/install/install-offer');
        if (!ctx.lifecycle.signal.aborted) startInstallOffer(installHost, ctx.lifecycle.signal);
      }).catch(() => {});
    }
    installDerivedViews(ctx, root, ctx.lifecycle.signal);
    const container = root.querySelector<HTMLElement>('#map');
    if (!container) throw new Error('Missing element #map');
    if (!root.querySelector('#clock')) throw new Error('Missing element #clock');
    let map: maplibregl.Map;
    try { map = live.map = createMap({ container, offlineFixture, camera: startup.camera, theme: ctx.intent().theme, terrainHidden: true }); }
    catch (error) {
      // No WebGL2: the same alert and disabled controls as a GPU failure after start, and no session left loading.
      if (!(error instanceof maplibregl.GPUInitializationError)) throw error;
      page.showMapFailure(error);
      return;
    }
    // Terrain waits for the first forecast picture (the Field's or wind's), TERRAIN_WAIT_MS after the first forecast is requested, or PRESENTED_WAIT_MS overall so a stalled discovery never hides cached terrain indefinitely.
    let terrainShown = false, terrainTimer: ReturnType<typeof setTimeout> | undefined;
    const revealTerrain = () => {
      if (terrainShown) return;
      terrainShown = true;
      clearTimeout(terrainTimer); terrainTimer = undefined;
      // An object style adds its layers on a later animation frame, which a background tab may not run yet.
      if (!state.destroyed && !showTerrain(map)) map.once('style.load', () => { if (!state.destroyed) showTerrain(map); });
    };
    live.armTerrain = (now = false) => {
      if (terrainShown || state.destroyed) return;
      if (now) { revealTerrain(); return; }
      if (terrainTimer === undefined) terrainTimer = setTimeout(revealTerrain, TERRAIN_WAIT_MS);
    };
    void whenFirstForecast().then(revealTerrain);
    ctx.lifecycle.signal.addEventListener('abort', () => { terrainShown = true; clearTimeout(terrainTimer); terrainTimer = undefined; }, { once: true });
    const openedAt = map.getCenter();
    const camera = live.camera = createMapCamera(map, {
      home: { lat: openedAt.lat, lng: openedAt.lng },
      followsPlace: startup.camera !== null,
      browserTimeZone: startup.browserZone,
      loadZoneLookup: () => import('@av/client/timezone').then(module => module.mapClockTimeZone)
    });

    const { forecastScheduler, preparationBudget } = services;
    let sites: SitesChannel | null = null;
    let readout: MapReadout | null = null, reticle: MapReticle | null = null;
    const refreshReadouts = () => { readout?.refresh(); reticle?.refresh(); };
    const wind = live.wind = createWindWiring({
      map, store, preferences: startup.preferences, apiBaseUrl, scheduler: forecastScheduler, cache: services.windCache, budget: preparationBudget,
      lowMemory: preparationBudget.limit <= 128 * 1024 * 1024,
      raster: () => live.overlay,
      sky: () => live.sky,
      shownHour: (): ShownHour | null => clock.displayed,
      selectedPending: pending => { state.windPending = pending; ops.syncSelectedAdmission(); },
      syncChannels: () => ops.syncChannels(), preparationChanged: () => ops.updatePreparation(), pointWindChanged: () => { if (view.wind.value.displayed) revealTerrain(); live.point?.feature.syncWind(); sites?.refit(); refreshReadouts(); },
      writeUrl: () => ops.writeUrl('replace'), destroyed: () => state.destroyed, aborted: ctx.aborted
    });
    // The frames to prepare are ranked again as each overview frame lands, not only when the overlay's own state changes.
    const onPreviewsChanged = () => live.timeline?.rewarm();

    // Builds from before scalar fields: once a field source finds none, stop offering field layers there.
    // After the load that found it settles; a field layer on screen falls back to lift.
    /** Re-syncs layers after `mark` stops offering some; a drawn layer that is no longer offered is replaced. */
    const dropFields = (buildId: string | null, mark: () => boolean) => {
      const drawn = ctx.layer();
      if (!mark()) return;
      queueMicrotask(() => {
        if (state.destroyed || (buildId !== null && ctx.build()?.manifest.buildId !== buildId)) return;
        const before = ctx.intent().customLayer;
        ops.syncLayers();
        if (ctx.intent().customLayer !== before) { ops.updateOverlay(); ops.writeUrl('replace'); }
        else if (ctx.layer() !== drawn) ops.updateOverlay();
      });
    };
    // A field published after the build (CAPE on an older run) stops being offered there the same way.
    const fieldSource = { ...services.mapSource, onUnsupported: (buildId: string) => dropFields(buildId, () => markFieldless(buildId)), onFieldMissing: (buildId: string, layer: string) => dropFields(buildId, () => markFieldMissing(buildId, layer)) };
    const mapFieldSource = { ...fieldSource, derivedTexelBytes: (layer: string) => scalarLayer(layer as LayerId)?.cloudTiers ? CLOUD_PLANE_BYTES : scalarLayer(layer as LayerId) && FIELD_ENCODINGS[layer as LayerId]?.aggregate === 'cover' ? COVER_PLANE_BYTES : 0 };
    const liftSource = { ...services.mapSource, onUnsupported: (buildId: string) => dropFields(buildId, () => markLiftUnsupported(buildId)) };
    // Bound once the router exists: lines over a convergence Field trace the Field's own picture.
    let fieldScene: () => ReturnType<LiftRouter['scene']> = () => null;
    const convergence = new ConvergenceLinesChannel(map, new FieldMapSource(fieldSource), () => fieldScene(), ctx.intent(), convergenceFailed => writer.notices({ convergenceFailed }));
    // Cloud base note channel loads with the Field's first pick.
    let cloudBase: CloudBaseLinesChannel | 'loading' | null = null;
    const cloudLines = {
      follow: () => { if (typeof cloudBase === 'object') cloudBase?.follow(); },
      update(next: ChannelView) {
        if (cloudBase === null && next.customLayer === 'surface-lcl-msl') {
          cloudBase = 'loading';
          // Lazy: keep the Cloud base empty-view note off the first forecast.
          void import('../features/lift-map/cloud-base-lines').then(({ CloudBaseLinesChannel }) => {
            if (state.destroyed) return;
            cloudBase = new CloudBaseLinesChannel(map, () => fieldScene(), ctx.intent(), cloudNote => writer.notices({ cloudNote }));
            // The Field's picture may already be on screen.
            cloudBase.follow();
          }, () => { cloudBase = null; });
        } else if (typeof cloudBase === 'object') cloudBase?.update(next);
      },
      clear: () => { if (typeof cloudBase === 'object') cloudBase?.clear(); },
      destroy: () => { if (typeof cloudBase === 'object') cloudBase?.destroy(); }
    } satisfies MapChannel & { follow(): void };
    // Ridge and XC distance hide the chosen Field the way the Field switch does.
    const fieldDrawn = () => ctx.intent().liftVisible && !ctx.intent().ridge && !ctx.intent().xcDistance;
    const clock: PresentationClock = live.clock = new PresentationClock({
      selected: () => { const build = ctx.build(), frame = ctx.selectedFrame(); return build && frame ? { build, frame } : null; },
      fieldLeads: ops.fieldLeads
    }, [
      { ready: hour => wind.session.canShow(hour), show: hour => wind.session.showHour(hour) },
      { ready: () => true, show: () => ops.syncSky() },
      { ready: () => true, show: () => sites?.refit() },
      // Over a shown Field, lines follow its committed picture (`onState`); over a hidden one, the hour.
      { ready: () => true, show: hour => { if (!fieldDrawn()) convergence.follow(hour); } }
    ]);
    ctx.lifecycle.signal.addEventListener('abort', () => clock.cancel(), { once: true });
    const reportFallback = (build: PinnedBuild, layer: LayerId, scope: FallbackScope) => { if (!offlineFixture) reportLiftFallback(apiBaseUrl, build, layer, scope); };
    const overlay = live.overlay = new LiftRouter({
      onState: next => {
        if (view.notices.peek().gpuLost) return;
        if (next.displayed) revealTerrain();
        if (fieldDrawn()) convergence.follow(next.displayed);
        cloudLines.follow();
        // The picture under a still pointer may have changed.
        refreshReadouts();
        if (!overlayUiChanged(view.overlay.value, next)) return;
        const displayedChanged = !sameSelection(view.overlay.value.displayed, next.displayed);
        writer.overlay(next);
        if (displayedChanged) {
          clock.fieldShown(next.displayed);
          // A Field cleared with nothing requested (page hide, forecast cleared) must not restart sky.
          if (next.requested) ops.syncSky();
        }
        wind.session.reconcile();
        ops.updatePreparation();
        if (!state.selectingOverlay) live.point?.feature.syncSelection();
      },
      beforeReveal: selection => clock.revealing(selection),
      onSelectedPending: pending => { state.rasterPending = pending; ops.syncSelectedAdmission(); },
      onFallback: reportFallback,
      onDeviceUnavailable: () => dropFields(null, () => { markNumericUnavailable(); return true; })
    }, ({ onState, beforeReveal, onSelectedPending }) => new LiftMapOverlay(map, [liftKind(new LiftMapSource(liftSource)), fieldKind(new FieldMapSource(mapFieldSource))], onState, {
      budget: preparationBudget, theme: ctx.intent().theme, opacity: ctx.intent().opacity, beforeReveal, onSelectedPending, onPreviewsChanged,
      relieveExternal: bytes => live.sky?.relievePressure(bytes) ?? false,
      // The other row Fields as the row would draw them on this build, so a switch draws from cache.
      otherLayers: () => otherRowLayers(fieldOf(ctx.intent().customLayer), ctx.intent().terrainWave).flatMap(layer => validatedCustomLayer(ctx.build(), layer) ?? []),
      protectedBytes: wind.protectedBytes,
      // The GPU failed the numeric map shader: counted as a `device` fallback, then coloured on the CPU.
      cpuHost: () => {
        const build = ctx.build(), layer = ctx.layer();
        if (build && layer) reportFallback(build, layer, 'device');
        return import('../features/lift-map/cpu-lift-host').then(module => module.cpuLiftHost(map));
      }
    }));
    fieldScene = () => overlay.scene();
    const cur = ctx.intent();
    live.sky = new SkyComposite(map, services.api, {
      theme: cur.theme, cloudsVisible: cur.cloudsVisible, rainVisible: cur.rainVisible, isobarsVisible: cur.isobarsVisible,
      budget: preparationBudget,
      // Rain and clouds are channels, not Fields: a rainless hour is no missing Field.
      fields: new FieldMapSource({ ...fieldSource, onFieldMissing: undefined }),
      onStatus: skyStatus => {
        writer.notices({ skyStatus });
        // Rain can bring a storm to a stationary pointer after the Field paints.
        refreshReadouts();
      }
    });
    // The value under a hovering pointer comes from the mosaic on screen, so it costs no request.
    // A hatched star cell's hazards are the one reading that asks, once the pointer rests on it.
    // The last model's picture, held while the next one loads, reads nothing: its coverage is not the model shown.
    // The rain's storm level joins the reading, from the rain drawn under the point.
    let ridgeDisplay: RidgeDisplay | null = null;
    let xcDisplay: XcDisplay | null = null;
    const onRidgeDisplay = (display: RidgeDisplay | null) => { ridgeDisplay = display; refreshReadouts(); };
    const onXcDisplay = (display: XcDisplay | null) => { xcDisplay = display; refreshReadouts(); };
    const pending = computed(() => view.forecast.value.pendingModel);
    ctx.lifecycle.signal.addEventListener('abort', pending.subscribe(refreshReadouts), { once: true });
    ctx.lifecycle.signal.addEventListener('abort', view.ridgeMps.subscribe(refreshReadouts), { once: true });
    const readField = (lat: number, lon: number) => {
      if (ctx.intent().xcDistance) {
        if (!xcDisplay || pending.peek() || ctx.forecast().expired || xcDisplay.build !== ctx.build()
          || xcDisplay.frame !== ctx.selectedFrame() || xcDisplay.build.expiresAtMs <= Date.now()) return null;
        return xcDisplay.read(lat, lon);
      }
      if (!ctx.intent().ridge) return overlay.readAt(lat, lon);
      if (!ridgeDisplay || pending.peek() || ctx.forecast().expired || ridgeDisplay.build.expiresAtMs <= Date.now()
        || ridgeDisplay.frame !== ctx.selectedFrame() || map.getZoom() < RIDGE_VISIBLE_ZOOM) return null;
      return readRidge(ridgeDisplay, lat, lon, ridgePin.peek(), view.ridgeMps.peek());
    };
    const readShown = (lat: number, lon: number) => {
      const reading = readField(lat, lon);
      if (reading?.build !== ctx.build()) return null;
      const storm = live.sky?.stormAt(reading.build, reading.frame, lat, lon);
      return storm ? { ...reading, storm } : reading;
    };
    const hazards = offlineFixture ? undefined : lazyHazardLookup(services.api, refreshReadouts, ctx.lifecycle.signal);
    /** The wind drawn on the map at the wind column's height, or null while it is hidden or not ready for the shown hour. */
    const windAt = (lat: number, lon: number) => ctx.intent().windVisible ? wind.pointWind()?.sample(lat, lon) ?? null : null;
    readout = installMapReadout(map, {
      // As the reticle: nothing while the next model loads or the run has expired, so no wind of the last one reads here.
      read: readShown, enabled: () => !ctx.mapFailed() && !packsOpen.peek() && !ctx.intent().peeking && ctx.forecast().pendingModel === null && !ctx.forecast().expired && ctx.build() !== null,
      html: (reading, lat, lon) => hoverHtml(reticleParts(reading, windAt(lat, lon), ctx.intent().windHeight, ctx.intent().units, hazards, ctx.intent().reference), ctx.intent().units, { map, lat, lon })
    });
    const catalog = live.sites = offlineFixture ? null : new SiteCatalog(url => fetch(url, {
      signal: AbortSignal.any([ctx.lifecycle.signal, AbortSignal.timeout(8_000)]),
      priority: 'low'
    }).then(response => {
      // Pages answers a missing path with the app shell.
      if (!response.ok || !response.headers.get('content-type')?.includes('json')) throw new Error(`${response.status}`);
      return response.json();
    }));
    /** A saved own point the catalog now knows as a launch becomes that launch: its name, its wing, no terrain sectors. */
    const promoteSavedLaunches = (): boolean => {
      if (!catalog) return false;
      let promoted = false;
      for (const place of ctx.savedPlaces.list.peek()) {
        if (!place.own) continue;
        const launch = catalog.launchAt(place);
        if (!launch?.name) continue;
        ctx.savedPlaces.adoptLaunch(place, launch.name);
        promoted = true;
      }
      return promoted;
    };
    // A point opened before its site's tile arrived takes the site's name once it does.
    sites = live.sitesLayer = catalog && new SitesChannel(map, ctx.intent(), catalog, window.matchMedia?.(COARSE_MEDIA).matches ? 36 : 24, () => { promoteSavedLaunches(); live.point?.relabel(ctx.intent().units); }, () => wind.launchWind(), offlineFixture ? undefined : { api: services.api, current: () => {
      const displayed = live.clock?.displayed;
      return !ctx.forecast().pendingModel && !ctx.forecast().expired && displayed?.build === ctx.build() ? displayed : null;
    }, gust: () => import('../features/sites/launch-gust').then(({ launchGust }) => launchGust({ ...services.mapSource, cache: services.gustCache })), selected: () => live.point?.site() ?? live.point?.at() ?? null });
    // Keep Ridge lazy until the first field selection or point forecast.
    let loading = false;
    const ridgePin = computed(() => {
      const point = view.point.value;
      return RIDGE_BUILD && point.open && !point.expanded && point.card && online.value && !view.forecast.value.build?.fromDevice
        ? point.at ?? null : null;
    });
    const ridgeChannel = {
      update() {
        if (live.ridge) live.ridge.update();
        else if (!loading && (ctx.intent().ridge || ridgePin.peek())) {
          loading = true;
          void import('../features/ridge/ridge-install').then(({ installRidge }) => {
            if (loading && !state.destroyed) live.ridge ??= installRidge(ctx, ridgePin, ops.updatePreparation, markForecastVisible, onRidgeDisplay);
          }, () => {
            if (loading && !state.destroyed) writer.notices({ ridgeFailed: ctx.intent().ridge });
            loading = false;
          });
        }
      },
      clear() { loading = false; live.ridge?.clear(); },
      destroy() { live.ridge?.destroy(); }
    } satisfies MapChannel;
    ctx.lifecycle.signal.addEventListener('abort', effect(() => {
      if (ridgePin.value && !live.ridge) untracked(ridgeChannel.update);
    }), { once: true });
    let xcLoading = false;
    const xcChannel = {
      update() {
        if (live.xc) live.xc.update();
        else if (!xcLoading && ctx.intent().xcDistance) {
          xcLoading = true;
          void import('../features/xc/xc-install').then(({ installXcDistance }) => {
            if (xcLoading && !state.destroyed) live.xc ??= installXcDistance(ctx, markForecastVisible, onXcDisplay);
          }, () => {
            if (xcLoading && !state.destroyed) writer.notices({ xcFailed: ctx.intent().xcDistance ? 'failed' : false });
            xcLoading = false;
          });
        }
      },
      clear() { xcLoading = false; live.xc?.clear(); },
      destroy() { live.xc?.destroy(); }
    } satisfies MapChannel;
    const airspaceChannel = AIRSPACE_TAG ? new AirspaceChannel(map, airspaceFailed => writer.notices({ airspaceFailed })) : null;
    const shownValidTime = () => ctx.build()?.manifest.frames.find(f => f.id === ctx.selectedFrame())?.validTime ?? ctx.intent().requestedTime;
    // Units, reference and theme changes repaint both readings: the reticle can rest on screen with the map still.
    const readings: MapChannel = { update: view => { readout?.update(view); reticle?.refresh(); }, clear: () => readout?.clear(), destroy: () => readout?.destroy() };
    live.channels = [new BasemapChannel(map, ctx.intent().theme, { online: () => online.peek(), validTime: shownValidTime }), overlay, convergence, cloudLines, ridgeChannel, xcChannel, live.sky, wind.overlay, readings, ...(sites ? [sites] : []), ...(airspaceChannel ? [airspaceChannel] : [])];
    ops.syncChannels();
    ctx.lifecycle.signal.addEventListener('abort', effect(() => {
      const next = satelliteActive(view.intent.value, online.value);
      untracked(() => {
        if (next === view.intent.peek().satelliteActive) return;
        writer.intent({ satelliteActive: next });
        if (!next && view.notices.peek().satelliteFailed) writer.notices({ satelliteFailed: false });
        ops.syncChannels();
      });
    }), { once: true });

    let preferredIndices: readonly number[] = [];
    const applyPreferred = (indices: readonly number[]) => {
      preferredIndices = indices;
      const current = ctx.build(), selected = ctx.selectedFrame();
      if (!current || !selected) return;
      const frames = drawableFrames(current).map(frame => frame.id);
      const constrained = constrainedNetwork(), bounded = offWifi();
      const intent = frameIntent(frames, selected, state.scrubDirection, indices.flatMap(index => frames[index] ?? []), constrained, bounded);
      state.targetFrames = constrained || bounded ? intent.frames.slice(0, intent.near) : intent.frames;
      overlay.preferPreviewFrames(intent.frames, intent.near);
      live.wind?.session.preferFrames(intent.frames, intent.near);
      live.sky?.preferFrames(state.targetFrames);
      convergence.preferFrames(intent.frames);
      live.ridge?.preferFrames();
      ops.updatePreparation();
    };
    const outlookFailed = () => { if (!ctx.aborted()) commands.hint("Couldn't load outlook. Try again"); };
    live.timeline = createClock(root.querySelector<HTMLElement>('#clock')!, {
      timeZone: ctx.forecast().timeZone,
      ...(camera.followsPlace() && Number.isFinite(camera.home.lat) && Number.isFinite(camera.home.lng) ? { latitude: camera.home.lat, longitude: camera.home.lng } : {}),
      onSelect: (index, mode = 'replace') => {
        ops.selectIndex(index, mode === 'none' ? 'none' : 'replace', true);
        // An open card already reads its point's wind.
        if (!store.view.point.value.open) reticle?.hold();
      },
      onIntent: index => {
        ctx.forecastSession.cancelAuto('clock');
        live.glide?.previewHour(index);
        ops.prepareFrameIndex(index);
      },
      // A marked chip opens where the Clock read its mark, so its Windgram shows the same change.
      onOutlookDay: (day, marked) => { void import('../features/lazy').then(({ openDay }) => openDay(ctx, commands, day, marked ? clockStars.sampled() : undefined)).catch(outlookFailed); },
      onLinkDay: (day, link) => { void import('../features/lazy').then(lazy => (link.outlook ? lazy.openLinkDay : lazy.openNextDay)(ctx, commands, day)).catch(outlookFailed); },
      // The hours the Clock shows, so their pictures are prepared first.
      preview: {
        prefer(indices) { applyPreferred(indices); }
      }
    });
    // The frames to prepare follow the view once it settles.
    map.on('moveend', () => live.timeline?.rewarm());
    // The Clock's link chip shows only online.
    ctx.lifecycle.signal.addEventListener('abort', online.subscribe(() => ops.updateTimeUi()), { once: true });
    ctx.lifecycle.signal.addEventListener('abort', onNetworkChange(() => applyPreferred(preferredIndices)), { once: true });

    const selectFrameById = (id: string) => ops.selectFrameById(id);
    const triedFacing = new Set<string>(), facingAgain = new Set<string>();
    const ensureFacing = (place: SavedPlace, session: number): void => {
      if (offlineFixture || !place.own || place.wind !== undefined) return;
      const attempt = `${session}:${spotKey(place)}`;
      // A label while the tiles are in flight asks for one more try if that try comes back empty.
      if (triedFacing.has(attempt)) { facingAgain.add(attempt); return; }
      triedFacing.add(attempt);
      void import('../features/sites/site-facing')
        .then(({ estimateFacing }) => estimateFacing(place, ctx.lifecycle.signal))
        .then(wind => {
          if (ctx.aborted()) return;
          if (wind === null) {
            triedFacing.delete(attempt);
            if (facingAgain.delete(attempt)) ensureFacing(place, session);
            return;
          }
          facingAgain.delete(attempt);
          // Unstarred while the tiles were loading: the next save of this spot takes the sectors.
          if (ctx.savedPlaces.at(place)) ctx.savedPlaces.setWind(place, wind);
          else ctx.savedPlaces.holdWind(place, wind);
        })
        .catch(() => {
          triedFacing.delete(attempt);
          if (!ctx.aborted() && facingAgain.delete(attempt)) ensureFacing(place, session);
        });
    };
    const panelRequests = createPanelRequests(ctx.lifecycle.signal);
    live.cancelPanel = panelRequests.cancel;
    // A pending search or link must not claim the point panel when its forecast finally arrives.
    const requestPlanner = (panel: 'route' | 'packs') => {
      state.pending = null;
      return panelRequests.request(panel);
    };
    const point = live.point = createPointWiring({
      requestPanel: () => panelRequests.request('point'),
      root, map, store, series: services.pointSeries, build: ctx.build, selectedFrame: ctx.selectedFrame,
      mapOffsetMinutes: () => {
        const frame = ctx.build()?.manifest.frames.find(item => item.id === ctx.selectedFrame());
        return timeZoneOffsetMinutesAt(frame ? Date.parse(frame.validTime) : Date.now(), ctx.forecast().timeZone);
      },
      displayedFrame: () => {
        const displayed = clock.displayed;
        return displayed && displayed.build === ctx.build() ? displayed.frame : null;
      },
      wind: () => wind.pointWind(),
      ensureLive: () => ctx.forecastSession.ensureLive(),
      timeline: () => live.timeline,
      selectFrameById,
      setViewMode: mode => commands.setPointViewMode?.(mode),
      setHorizon: horizon => commands.setPointHorizon(horizon),
      api: offlineFixture ? undefined : services.api, selectModel: model => { void commands.selectModel(model); },
      onPointIntent: action => state.outlook?.exit?.(action),
      hint: commands.hint,
      previous: () => clockStars.previous(),
      siteAt: (at, session) => {
        const launch = catalog?.launchAt(at) ?? null;
        const saved = ctx.savedPlaces.at(at);
        if (launch?.name) {
          startup.preferences.rememberSite(session, launch);
          return { site: launch, saved: saved !== null };
        }
        if (saved) {
          ensureFacing(saved, session);
          // A catalog row with an empty name must not replace the saved title.
          const site: Site = {
            name: saved.name, lat: saved.lat, lon: saved.lon,
            ...(saved.wind ? { wind: saved.wind, windEstimated: true as const } : {}),
            ...(saved.own ? { own: true as const } : {})
          };
          return { site, saved: true };
        }
        return { site: null, saved: false };
      },
      siteChanged: () => {
        ops.writeUrl('replace');
        sites?.refit();
      },
      viewChanged: mode => ops.writeUrl(mode),
      pointMoved: at => ops.syncTimeZone(at ?? undefined),
      destroyed: () => state.destroyed
    });

    live.locationController = createLocationController({
      map,
      publish: {
        message: message => writer.location({ message }),
        detail: detail => writer.location({ detail }),
        busy: busy => writer.location({ busy })
      },
      isAborted: ctx.aborted,
      isMapFailed: ctx.mapFailed,
      fixes: startup.fixes,
      onJump: commands.autoAfterJump
    });
    live.locationController.prime(!startup.firstVisit);

    const signal = ctx.lifecycle.signal;
    /** Steps the selection with `pick` (shared with the Clock's own keys); false when there is nothing to step. */
    const stepWith = (pick: (frames: ReturnType<typeof renderedFrames>, index: number, step: number) => number, step: number) => {
      const current = ctx.build();
      if (!current || !ctx.forecastSession.ensureLive()) return false;
      const frames = drawableFrames(current), next = pick(frames, frames.findIndex(frame => frame.id === ctx.selectedFrame()), step);
      if (next < 0) return false;
      ops.selectIndex(next, 'replace');
      return true;
    };
    const syncLayerDepth = layerDepth(ctx.history);
    const popovers = createDismissStack(document, signal, () => syncLayerDepth(popovers.depth + (snowglobeOpen.peek() ? 1 : 0)));
    let snowglobeHistoryScheduled = false;
    let pendingUrlFlush: (() => void) | null = null;
    const scheduleSnowglobeHistorySync = (flush: () => void = flushSnowglobeBrowserUrl) => {
      pendingUrlFlush = flush;
      if (snowglobeHistoryScheduled) return;
      snowglobeHistoryScheduled = true;
      queueMicrotask(() => {
        snowglobeHistoryScheduled = false;
        const runFlush = pendingUrlFlush ?? flushSnowglobeBrowserUrl;
        pendingUrlFlush = null;
        if (!signal.aborted) {
          syncLayerDepth(popovers.depth + (snowglobeOpen.peek() ? 1 : 0));
          runFlush();
        }
      });
    };
    setSnowglobeUrlFlushHook(scheduleSnowglobeHistorySync);
    signal.addEventListener('abort', () => setSnowglobeUrlFlushHook(null), { once: true });
    let wasSnowglobe = snowglobeOpen.peek();
    signal.addEventListener('abort', effect(() => {
      const open = snowglobeOpen.value;
      if (open === wasSnowglobe) return;
      wasSnowglobe = open;
      untracked(() => ops.syncChannels());
      scheduleSnowglobeHistorySync();
    }), { once: true });
    publishClearances(root, signal);
    installShortcuts({
      root, signal, store, commands, shell, popovers,
      point: { isOpen: point.isOpen, back: commands.backPoint, isFull: () => view.point.value.full ?? false },
      zoom: { in: commands.zoomIn, out: commands.zoomOut, owns: target => map.getCanvasContainer().contains(target) },
      stepFrame: step => stepWith(stepFrameIndex, step),
      stepDay: step => stepWith((frames, index, by) => stepDayIndex(frames, index, by, ctx.forecast().timeZone), step),
      hint: commands.hint,
      singleKeys: singleKeysEnabled,
      route: { escape: () => panelRequests.escape() || live.glide?.escape() || (live.packs?.escape() ?? false) || (live.route?.escape() ?? false), key: event => live.route?.key(event) ?? false },
      downloading: () => packsOpen.peek()
    });

    // Full screen ends where its button is hidden (point-card.css), such as a window narrowed to phone width.
    window.addEventListener('resize', () => {
      if (view.point.value.full && root.querySelector<HTMLElement>('#point-card-full')?.checkVisibility() === false) writer.point({ full: false });
    }, { signal });
    // The Windgram refits once the card's new layout is on the page: entering or leaving full screen, or the dock it sits on resizing.
    const refit = () => requestAnimationFrame(() => point.feature.syncViewMode?.());
    let wasFull = false;
    signal.addEventListener('abort', effect(() => {
      const full = view.point.value.full ?? false;
      if (full !== wasFull) { wasFull = full; refit(); }
    }), { once: true });
    // The Clock, not the stack that holds the card itself: the card's own height must not refit it.
    const dock = root.querySelector('#clock-foot');
    if (dock && typeof ResizeObserver === 'function') {
      const dockWatch = new ResizeObserver(() => { if (view.point.value.full) refit(); });
      dockWatch.observe(dock);
      signal.addEventListener('abort', () => dockWatch.disconnect(), { once: true });
    }
    const snap = (at: GeoPoint, zoom: number) => sites?.snap(at, zoom) ?? null;
    let glideLaunch: GeoPoint | null = null;
    const openGlide = async (at: GeoPoint & { readonly name?: string }, destination?: GeoPoint, glideOptions?: GlideOpenOptions) => {
      const accept = panelRequests.request('glide');
      if (!live.glide) {
        const session = point.openSession(), shown = point.shownAs(), route = live.route?.encoded();
        const module = await import('./glide-wiring').catch(() => null);
        if (!accept() || session !== point.openSession() || shown !== point.shownAs()
          || route !== live.route?.encoded() || packsOpen.peek()) return;
        if (!module) { commands.hint('Glide unavailable'); return; }
        const glide = live.glide = module.createGlideWiring(ctx, root, map, at, () => { ops.syncChannels(); ops.updatePreparation(); }, mode => ops.writeUrl(mode), () => ops.shareView?.());
        // Fitting both pins can move the map centre kilometres away from Glide's launch and hazard hours.
        signal.addEventListener('abort', effect(() => {
          glideLaunch = glide.active.value ? glide.launch.value : null;
          untracked(clockStars.settled);
        }), { once: true });
      } else if (!accept()) return;
      // An opened glide takes the place of a pending glide and of what a model switch set aside.
      if (!state.pending?.site) state.pending = null;
      commands.setPeeking(false);
      live.glide.open(at, destination, glideOptions);
    };
    live.openGlide = openGlide;
    commands.glideFromHere = () => {
      const at = point.at();
      if (at && point.shownAs() === 'card') void openGlide(at);
    };
    // A native turn applies its first delta before movestart. Hold the last settled sample through turns.
    let anchor: { point: GeoPoint; lat: number; lng: number; zoom: number } | null = null;
    const held = () => {
      if (!anchor) return false;
      const { lat, lng } = map.getCenter();
      if (Math.abs(anchor.lat - lat) + Math.abs(anchor.lng - lng) + Math.abs(anchor.zoom - map.getZoom()) > 1e-7) anchor = null;
      return !!anchor;
    };
    installMapWiring(ctx, ops, map, point, page.showMapFailure, {
      snap, held, collapse: commands.collapsePoint, reticlePick: at => reticle?.pick(at) ?? null
    });
    if (options.routePlanner) {
      const route = live.route = createRouteWiring(ctx, ops, {
        requestPanel: () => requestPlanner('route'),
        root, hint: commands.hint, snap, launch: (at, radiusM) => sites?.launch(at, radiusM) ?? null, load: options.routePlanner,
        selectFrame: selectFrameById, openGlide, openPoint: at => {
          ctx.history.cancelRestore();
          state.pending = null;
          point.open(at).catch(() => undefined);
        },
        closePoint: () => { if (store.view.point.value.open) point.close(); },
        routeOffline: awake => live.packs?.route(awake),
        retryPacks: () => live.packs?.retry(),
        jumped: commands.autoAfterJump,
        shareUrl: () => ops.shareUrl?.({ routeFit: true }) ?? window.location.href,
        share: summary => ops.shareView?.({ routeFit: true, routeSummary: summary })
      });
      signal.addEventListener('abort', () => route.restore(null, false), { once: true });
      if (startup.query.route) route.restore(startup.query.route, startup.query.fitRoute, startup.query);
    }
    const activeModel = computed(() => store.view.forecast.value.build?.manifest.model ?? null);
    // Imported here so the page does not preload the chunk: Vite preloads what the entry imports.
    if (packsSupported()) live.packs = createPackWiring({ root, map,
      requestPanel: () => requestPlanner('packs'),
      pin: () => live.point?.at() ?? null,
      instant: () => ctx.build()?.manifest.frames.find(frame => frame.id === ctx.selectedFrame())?.validTime ?? null,
      zone: at => live.camera?.zoneAt(at.lat, at.lon)?.timeZone,
      foreground: forecastScheduler.foregroundBusy,
      model: activeModel, hint: commands.hint, launch: (at, radiusM) => catalog?.nearest(at, radiusM) ?? null,
      launches: () => ({ saved: ctx.savedPlaces.list.peek(), recent: startup.preferences.recentSites() }), load: () => import('../features/packs/pack-panel').then(({ createPackSession }) => ({ createPackSession })), signal, whenReady: whenFirstForecast,
      onOpenChange: open => ops.writeUrl(open ? 'push' : 'replace') });
    let savedReady = false, packKey = '', packNames = '';
    window.addEventListener('storage', event => {
      ctx.savedPlaces.reload(event);
      if (event.key === null || event.key === WIPE_KEY) {
        page.disposePermanently();
        window.location.replace(window.location.pathname);
      }
    }, { signal });
    signal.addEventListener('abort', effect(() => {
      const places = ctx.savedPlaces.list.value;
      untracked(() => {
        // Adopting a launch writes the list again, and this effect runs with that list.
        if (promoteSavedLaunches()) return;
        // An own point may be a launch whose tile has not arrived: the tile names it, and its arrival adopts it.
        if (catalog) for (const place of places) if (place.own && !catalog.launchAt(place)) sites?.want(place);
        catalog?.setSaved(places);
        sites?.setSaved(places);
        if (savedReady) {
          writer.notices({ places: ctx.savedPlaces.sessionOnly ? UNSAVED_PLACES : '' });
          live.point?.relabel(view.intent.peek().units);
          // Which spots are saved restarts the download. A new name only retitles the pack.
          const nextKey = places.map(place => `${place.lat},${place.lon}`).join('|');
          const nextNames = places.map(place => place.name).join('|');
          if (nextKey !== packKey) live.packs?.saved();
          else if (nextNames !== packNames) live.packs?.retitle();
          packKey = nextKey;
          packNames = nextNames;
        } else {
          savedReady = true;
          packKey = places.map(place => `${place.lat},${place.lon}`).join('|');
          packNames = places.map(place => place.name).join('|');
        }
      });
    }), { once: true });
    const panels = installExclusivePanels(
      store,
      { close: () => state.pending?.site ? commands.closePoint() : point.close() },
      live.route,
      live.packs && { close: () => void live.packs?.escape() },
      signal,
      { close: () => live.glide?.dismiss() }
    );
    live.clearAside = panels.clearAside;
    // A point card or the route takes the corner the credits cover.
    const stopCredits = effect(() => { if (store.view.point.value.open || routeOpen.value) closeCredits(map); });
    signal.addEventListener('abort', stopCredits, { once: true });
    const updateCredits = () => {
      const cur = view.intent.peek();
      if (!cur.satelliteActive) {
        setModelCredit(map, activeModel.peek(), false);
        return;
      }
      ensureSatelliteMeta(updateCredits);
      const b = map.getBounds?.();
      const box = b ? [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] as const : null;
      const mode = resolveSatelliteMode(cur.satelliteSeason, shownValidTime());
      setModelCredit(map, activeModel.peek(), satelliteCreditsForView(box, map.getZoom?.() ?? 10, mode));
    };
    const stopModelCredit = effect(() => {
      void activeModel.value;
      void view.intent.value.satelliteActive;
      void view.intent.value.satelliteSeason;
      void view.forecast.value.selectedFrame;
      untracked(updateCredits);
    });
    map.on('moveend', updateCredits);
    signal.addEventListener('abort', () => { stopModelCredit(); map.off('moveend', updateCredits); }, { once: true });
    const visible = createVisibleBounds(map.getContainer(), root, () => reticle?.refresh()), visibleBounds = visible.read;
    signal.addEventListener('abort', visible.destroy, { once: true });
    const centre = () => anchor?.point ?? visibleCentre(map, visibleBounds());
    const holdCentre = () => {
      if (anchor) return;
      const { lat, lng } = map.getCenter();
      anchor = { point: centre(), lat, lng, zoom: map.getZoom() };
    };
    const terrain = root.querySelector<HTMLButtonElement>('#terrain-toggle'), orbit = root.querySelector<HTMLButtonElement>('#terrain-orbit');
    const flat = terrain && orbit && !offlineFixture ? installTerrainView(map, terrain, orbit, signal, commands.hint, holdCentre,
      request => overlay.prepareTerrain(request), () => live.glide?.terrainOffset()) : undefined;
    if (flat) signal.addEventListener('abort', effect(() => {
      if (packsOpen.value || routeOpen.value) flat();
    }), { once: true });
    const compass = root.querySelector<HTMLElement>('#north-compass');
    if (compass) installNorthCompass(map, compass, signal, flat && (() => flat(true)));
    reticle = installMapReticle(map, {
      anchor: () => anchor?.point ?? null,
      read: readShown, hazards,
      wind: windAt,
      height: () => ctx.intent().windHeight,
      reference: () => ctx.intent().reference,
      units: () => ctx.intent().units,
      enabled: () => !ctx.mapFailed() && !packsOpen.peek() && !ctx.intent().peeking && ctx.forecast().pendingModel === null && !ctx.forecast().expired && ctx.build() !== null,
      stays: () => !store.view.point.value.open && !routeOpen.peek() && !glideOpen.peek(),
      bounds: visibleBounds
    });
    // A point, route or glide reads its own place: the resting reticle gives way to it, and comes back at the centre when it closes.
    const reading = computed(() => store.view.point.value.open || routeOpen.value || glideOpen.value);
    let wasReading = reading.peek();
    signal.addEventListener('abort', reading.subscribe(open => {
      if (open === wasReading) return;
      wasReading = open;
      // A handoff (a point closing for a glide or route) closes and opens in one task: rest only if nothing took over.
      if (open) reticle?.hide();
      else queueMicrotask(() => { if (!reading.peek()) reticle?.hold(); });
    }), { once: true });
    live.reticleTarget = () => {
      const at = reticle?.at;
      return at ? snap(at, map.getZoom()) ?? at : null;
    };
    commands.showReticle = () => { if (!store.view.point.value.open) reticle?.hold(); };
    signal.addEventListener('abort', () => reticle?.destroy(), { once: true });
    const clockStars = createClockStars({
      api: offlineFixture ? undefined : services.api, forecast: ctx.forecast, signal,
      centre: () => glideLaunch ?? centre(), point: () => live.point?.feature.current?.point,
      pointHours: () => view.point.value.open ? (live.point?.feature.current?.build.manifest.buildId === ctx.build()?.manifest.buildId ? view.point.value.hours ?? [] : []) : null,
      pointFailed: () => Boolean(view.point.value.failed),
      palette: () => bandSwatches(ctx.intent().theme),
      apply: paint => live.timeline?.setStars(paint)
    });
    signal.addEventListener('abort', followClockStars(view, clockStars), { once: true });
    // MapLibre fires move once per rendered frame.
    map.on('move', () => { if (!held() && !glideLaunch) clockStars.moved(); });
    map.on('moveend', () => {
      if (map.getTerrain?.()) holdCentre();
      if (!glideLaunch) clockStars.settled();
    });
    // A load that could not reach the server tries again once the network is back or the page is shown again.
    const retryDelays = [10_000, 30_000];
    const SESSION_RETRY_KEY = 'session', SESSION_POLL_MS = 60_000;
    let retryTimer: ReturnType<typeof setTimeout> | null = null, failedKey: string | null = null, backoffIndex = 0, apiRetried = false, sessionRetrying = false;
    let windRetriedKey: string | null = null, prevWindStatus = view.wind.peek().status;
    const clearRetryTimer = (): void => { if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; } };
    const resetRetry = (): void => { clearRetryTimer(); failedKey = null; backoffIndex = 0; apiRetried = false; };
    const canRetry = (): boolean => !signal.aborted && document.visibilityState === 'visible' && navigator.onLine !== false;
    const canRetryNow = (): boolean => canRetry() && overlay.retryable;
    const retryOverlay = (scope?: { buildId: string; frame: string }): void => {
      if (scope) services.mapCache.clearFailuresFor(scope.buildId, scope.frame);
      else services.mapCache.clearFailures();
      overlay.retry();
      live.sky?.retry();
    };
    const runSessionRetry = (): void => {
      const attempt = ctx.forecastSession.retry();
      if (!attempt) return;
      sessionRetrying = true;
      void attempt.finally(() => {
        sessionRetrying = false;
        if (!signal.aborted && ctx.forecastSession.retryable && failedKey === SESSION_RETRY_KEY) scheduleSessionRetry();
      });
    };
    const scheduleSessionRetry = (): void => {
      if (retryTimer !== null || sessionRetrying || !canRetry() || !ctx.forecastSession.retryable) return;
      const delay = backoffIndex < retryDelays.length
        ? retryDelays[backoffIndex]!
        : Math.round(SESSION_POLL_MS * (0.85 + Math.random() * 0.3));
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (!canRetry() || !ctx.forecastSession.retryable) return;
        backoffIndex++;
        runSessionRetry();
      }, delay);
    };
    // A stalled load never fires `online`; back off while the hour stays on screen or while no build has loaded, and retry once on the next live API response.
    signal.addEventListener('abort', effect(() => {
      const next = view.overlay.value, req = next.requested;
      const forecast = view.forecast.value;
      void view.notices.value.error;
      const key = req ? `${req.build.manifest.buildId}|${req.layer}|${req.frame}` : null;
      if (next.replacementFailed && req && key && overlay.retryable) {
        if (key !== failedKey) { resetRetry(); failedKey = key; }
        if (retryTimer === null && backoffIndex < retryDelays.length) {
          const scope = { buildId: req.build.manifest.buildId, frame: req.frame };
          retryTimer = setTimeout(() => {
            retryTimer = null;
            if (!canRetryNow()) return;
            backoffIndex++;
            retryOverlay(scope);
          }, retryDelays[backoffIndex]!);
        }
      } else if (!forecast.build && !forecast.resolving && forecast.pendingModel === null && ctx.forecastSession.retryable) {
        if (failedKey !== SESSION_RETRY_KEY) { resetRetry(); failedKey = SESSION_RETRY_KEY; }
        scheduleSessionRetry();
      } else {
        clearRetryTimer();
        if (!key || key !== failedKey || (sameSelection(next.displayed, req) && next.quality === 'detail')) resetRetry();
      }
    }), { once: true });
    signal.addEventListener('abort', effect(() => {
      const buildId = ctx.build()?.manifest.buildId, frame = ctx.selectedFrame(), windStatus = view.wind.value.status;
      const key = buildId && frame ? `${buildId}|${frame}` : null;
      if (windRetriedKey && (key !== windRetriedKey || (windStatus === 'ready' && prevWindStatus !== 'ready'))) windRetriedKey = null;
      prevWindStatus = windStatus;
    }), { once: true });
    const stopApiRetry = services.onApiSuccess(() => {
      if (!canRetry()) return;
      if (!apiRetried && overlay.retryable) {
        apiRetried = true;
        clearRetryTimer();
        retryOverlay();
      }
      const buildId = ctx.build()?.manifest.buildId, frame = ctx.selectedFrame();
      const windKey = buildId && frame ? `${buildId}|${frame}` : null;
      if (windKey && windKey !== windRetriedKey && wind.session.retryable) {
        const wasReady = view.wind.peek().status === 'ready';
        services.windCache.clearFailures();
        windRetriedKey = windKey;
        if (!wind.session.retry() || (!wasReady && view.wind.peek().status === 'ready')) windRetriedKey = null;
      }
      clockStars.retry(true);
      sites?.retry(true);
      convergence.retry(true);
    });
    signal.addEventListener('abort', () => { clearRetryTimer(); stopApiRetry(); }, { once: true });
    const retry = (): void => {
      if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
      resetRetry();
      windRetriedKey = null;
      services.mapCache.clearFailures();
      services.windCache.clearFailures();
      if (ctx.forecastSession.retryable) {
        failedKey = SESSION_RETRY_KEY;
        runSessionRetry();
      }
      if (state.pending?.site && !ctx.forecast().resolving) void ops.openPendingSite();
      // The hour on the map, airspace over the open point, map tiles in view, launches, convergence lines and XC reach, that failed to load (no-ops otherwise).
      overlay.retry();
      wind.session.retry();
      live.point?.syncAirspace();
      airspaceChannel?.retry();
      live.sky?.retry();
      sites?.retry();
      convergence.retry();
      live.xc?.retry();
      if (view.intent.peek().satelliteActive) {
        ensureSatelliteMeta(updateCredits);
        if (view.notices.peek().satelliteFailed && map.getSource?.(SATELLITE_SOURCE_ID)) map.refreshTiles?.(SATELLITE_SOURCE_ID);
      }
      // The Clock's stars that failed to load, and the previous run's, which are read at a paint.
      clockStars.retry();
    };
    document.addEventListener('visibilitychange', () => { ops.updateFreshness(); retry(); }, { signal });
    window.addEventListener('online', retry, { signal });
    window.addEventListener('focus', () => ops.updateFreshness(), { signal });
    window.addEventListener('pagehide', page.pageHide, { signal });
    window.addEventListener('pageshow', page.pageShow, { signal });
    const layerStack = {
      get depth() { return popovers.depth + (snowglobeOpen.peek() ? 1 : 0); },
      closeTop(target?: EventTarget | null) {
        if (popovers.closeTop(target)) return true;
        if (snowglobeOpen.peek()) { if (!closeSnowglobeMenu()) closeSnowglobe(true); return true; }
        return false;
      }
    };
    window.addEventListener('popstate', layerPop(ctx.history, layerStack, ops), { signal });

    wind.syncSupport(); ops.syncLayers(); ops.updateScale();
    // A site link opens that site's forecast once the first build is in, and names it from the site's tile.
    const site = startup.query.site ?? (
      snowglobeOpen.peek() && !startup.query.glide && !startup.query.route && startup.camera
        ? { lat: startup.camera.center[1], lon: startup.camera.center[0] }
        : null
    );
    if (site) {
      state.pending = {
        site,
        view: {
          mode: startup.query.view ? 'expanded' : 'card',
          ...(startup.query.view ? { chart: startup.query.view } : {}),
          ...(startup.query.full ? { full: true } : {}),
          ...(startup.query.span ? { span: startup.query.span } : {}),
          ...(startup.query.ribbon ? { windOpen: true } : {})
        },
        arriving: false
      };
      sites?.want(site);
    }
    void ctx.forecastSession.load(ctx.intent().model).finally(() => { if (!ctx.build() && !ctx.forecast().pendingModel && !ctx.forecast().resolving) revealTerrain(); });
  }

  const snowglobeServices = { api: services.api, mapSource: services.mapSource, pointSeries: services.pointSeries, sites: () => live.sites };
  return {
    store,
    commands,
    services: snowglobeServices,
    Example: startup.Example,
    start,
    dispose: () => { page.disposePermanently(); resetSnowglobeState(); }
  };
}
