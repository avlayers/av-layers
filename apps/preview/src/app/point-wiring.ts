import type { Map as MapLibreMap } from 'maplibre-gl';
import { formatAltitude, samePoint, type ApiClient, type DisplayUnits, type PinnedBuild, type PointHorizon, type PointSeriesController } from '@av/client';
import { withinGeographicBounds } from '@av/contracts/geometry';
import type { ModelId } from '@av/contracts/publication';
import { regionBounds } from '../features/controls/topbar-model';
import type { ModelComparison } from '../features/point/model-compare';
import { easePointIntoClearView } from '../features/point/point-camera';
import { onSpotCameraSettle, spotCameraTarget } from '../features/map/spot-camera';
import { createPointFeature, type PointFeature, type PointWind } from '../features/point/point-feature';
import type { PointSessionOptions } from '../features/point/point-session';
import { createPointMarker, type PointMarker } from '../features/point/point-marker';
import { createPointAnchor } from '../features/point/point-anchor';
import type { PointCompareView, PointViewMode } from '@av/windgram';
import { UNKNOWN_AIRSPACE, type ChartAirspace } from '@av/windgram/airspace';
import { AIRSPACE_TAG } from '../features/airspace/airspace-release';
import type { Site } from '../features/sites/site-catalog';
import type { PreviewStore } from '../stores/app-store';

type Coords = { lat: number; lon: number };
type Elevation = { metres: number | null; reference: 'terrain' | 'model' | null };

const coordsLabel = (coords: Coords): string => `${coords.lat.toFixed(3)}°, ${coords.lon.toFixed(3)}°`;

/** The point's name, coordinates and ground: the launch's catalog altitude when known, else the grid's. */
function detailLabel(coords: Coords, site: string | null, elev: Elevation, units: DisplayUnits, launchM?: number): string {
  const base = site ? `${site} · ${coordsLabel(coords)}` : coordsLabel(coords), metres = launchM ?? elev.metres;
  if (metres === null || !Number.isFinite(metres)) return base;
  return `${base} · ${launchM === undefined && elev.reference === 'model' ? 'model ' : ''}${formatAltitude(metres, units)} MSL`;
}

interface PointWiringOptions {
  readonly root: HTMLElement;
  readonly map: MapLibreMap;
  readonly store: PreviewStore;
  readonly series: PointSeriesController;
  readonly build: () => PinnedBuild | null;
  readonly selectedFrame: () => string | null;
  readonly mapOffsetMinutes: () => number;
  readonly displayedFrame: () => string | null;
  readonly wind: () => PointWind | null;
  readonly ensureLive: () => boolean;
  readonly timeline: () => { setHighlightedDays(days: readonly string[] | null): void } | null;
  readonly selectFrameById: (id: string) => void;
  readonly setViewMode: (mode: PointViewMode) => void;
  readonly setHorizon: (horizon: PointHorizon) => Promise<void> | void;
  readonly destroyed: () => boolean;
  /** Reads other models for the Models view; without it the point card has no Models view. */
  readonly api?: Pick<ApiClient, 'catalog' | 'latest' | 'sample' | 'rollbacks'>;
  readonly selectModel: (model: ModelId) => void;
  /** The launch or saved place at this point, with whether it is saved. */
  readonly siteAt: (point: Coords, session: number) => { readonly site: Site | null; readonly saved: boolean };
  /** Loads the search index, which holds launch elevations the map's site tiles leave out. */
  readonly loadSites?: () => Promise<void>;
  /** The open point became, or stopped being, a linked launch or saved place. */
  readonly siteChanged: () => void;
  /** The open point's view changed (opened, expanded, collapsed, full-screen exited, or closed); returns whether a history entry was pushed. */
  readonly viewChanged?: (mode: 'push' | 'replace') => boolean | void;
  /** The open point moved, opened or closed (null): the map clock follows its zone. */
  readonly pointMoved: (at: Coords | null) => void;
  /** The previous run's stars the Clock reads (`createClockStars`), for the Windgram's outlook marks. */
  readonly previous?: PointSessionOptions['previous'];
  /** The Windgram collapsed to its card, or the point closed: a temporary GFS view ends here. */
  readonly onWindgramExit?: () => void;
  /** Transient status hint shown when the lazy point chunk fails to load. */
  readonly hint?: (text: string) => void;
}

/** The card waits this long for a launch's altitude before showing the grid's height above ground. */
const ALTITUDE_WAIT_MS = 1500;

/** How a point shows: the card, the Windgram over the card, or the Windgram alone (F), which Escape closes. */
type PointOpenView = 'card' | 'expanded' | 'windgram';
/** Which view the Windgram panel opens in. */
type PointPanelView = 'windgram' | 'models' | 'sounding' | 'meteogram';
/** The views the panel keeps in the chart's place. */
type ChartView = 'sounding' | 'meteogram';

/** The point card, its map marker and the camera ease that keeps the point clear of the card. */
export interface PointWiring {
  readonly feature: PointFeature;
  readonly marker: PointMarker;
  readonly isOpen: () => boolean;
  /** Keeps the marker and the desktop card on the point as the map moves. */
  syncPosition(): void;
  /** `opened` runs once the point identity is set, before its forecast finishes loading. */
  open(point: Coords, view?: PointOpenView, opened?: () => void, options?: { readonly push?: boolean }): Promise<void>;
  /** How the open point shows now, so a reopen can restore it. */
  shownAs(): PointOpenView;
  /** The active chart view while expanded (`windgram`, `sounding`, `meteogram`, or `models`). */
  activeView?(): PointPanelView;
  /** Shows the Windgram for the open point, in its Models, Sounding or Meteogram view when asked. */
  expand(show?: PointPanelView): void;
  /** Whether opening the current card pushed a history entry over a closed view. */
  cardPushed(): boolean;
  /** Whether expanding the current card to the Windgram pushed a history entry. */
  expandedPushed(): boolean;
  /** Whether entering full-screen Windgram pushed a history entry. */
  fullPushed(): boolean;
  /** Updates whether the current full-screen Windgram owns a pushed history entry. */
  setFullPushed(pushed: boolean): void;
  /** Back from the Windgram to the card. */
  collapse(): void;
  /** Opens or closes the day-wind ribbon for the active point, syncing anchor and camera clearance. */
  toggleWind?(open?: boolean): void;
  /** Disconnects the desktop card anchor observer on suspend or disposal. */
  clearAnchor?(): void;
  /** One level back: a full-screen Windgram to its card size, the Windgram to the card, day wind to the card, the card (or a Windgram opened directly) to closed. */
  back(): void;
  close(): void;
  /** The open point when it is a launch or saved place, or null. */
  site(): Coords | null;
  /** The point the map clock follows: the open point, launch or not. */
  clockPoint(): Coords | null;
  /** The open point, its name and launch altitude, or null. */
  at(): (Coords & { readonly name?: string; readonly altitude?: number }) | null;
  /** Monotonic id for the currently open point; increments on close or opening another point. */
  openSession(): number;
  /** Re-renders the location labels in `units`, naming a site whose tile has arrived since the point opened. */
  relabel(units: DisplayUnits): void;
  /** Follows the map's airspace switch: the Windgram draws the airspace over the point while it is on. */
  syncAirspace(): void;
  /** Stops a pending ease when the user moves the map. */
  cancelEase(): void;
  /** Leaves the Models view for the Windgram, if it is open. */
  closeModels(): void;
  /** Holds the open point across a switch to `model`, or an Update, when its region holds the point (null holds nothing). Until the load starts, the hold follows a point opened next; closing ends it. The returned call, once the load settles, drops a hold it left unused and closes a point still waiting. */
  hold(model: ModelId | null): () => void;
  /** `model` is loading: the point held for it waits in place, any other closes. */
  loading(model: ModelId): void;
  /** Reopens a held point as it shows now when `build` covers it, else closes it; null (the load failed) drops the hold. Settles once reopened. */
  buildChanged(build: PinnedBuild | null): Promise<void>;
  /** Settles once the last `buildChanged` reopen has. */
  settled(): Promise<void>;
}

export function createPointWiring(options: PointWiringOptions): PointWiring {
  const { root, map, store: { writer, view } } = options;
  let ease: { point: Coords; settled: boolean } | null = null;
  let cancelSpotWait: (() => void) | null = null;
  const dropSpotWait = (): void => { cancelSpotWait?.(); cancelSpotWait = null; };
  let coords: Coords | null = null;
  let site: string | null = null, linked: Coords | null = null, saved = false;
  let spot: Site | null = null, elevationAsked: Coords | null = null, session = 0, clockAt: Coords | null = null;
  let activeChart: PointPanelView = 'windgram';
  /** The point whose launch altitude is asked for and neither settled nor past `ALTITUDE_WAIT_MS`. */
  let asking: Coords | null = null;
  /** Once the store shows the point open (or closed), so the clock's repaint reads the point it follows. */
  const pinClock = (): void => { if (coords !== clockAt) { clockAt = coords; options.pointMoved(coords); } };
  /**
   * Reads the site at the open point and reports a change of the linked site. A launch opened from a link or the map
   * has no elevation until the search index loads; the Windgram then redraws with its launch tick.
   */
  const syncSite = (notify = true): void => {
    const resolved = coords ? options.siteAt(coords, session) : { site: null, saved: false };
    spot = resolved.site;
    saved = resolved.saved;
    site = spot?.name ?? null;
    const at = coords;
    if (at && spot && !spot.own && spot.altitude === undefined && options.loadSites && elevationAsked !== at) {
      elevationAsked = asking = at;
      const settled = (): void => {
        if (asking === at) asking = null;
        if (coords !== at || options.destroyed()) return;
        relabel(view.intent.value.units);
        if (spot?.altitude !== undefined) feature.syncViewMode?.();
      };
      // The grid's figure stands in once the wait is up; an altitude landing later still relabels.
      const timer = setTimeout(settled, ALTITUDE_WAIT_MS);
      void options.loadSites().then(settled, settled).finally(() => clearTimeout(timer));
    }
    const next = spot ? { lat: spot.lat, lon: spot.lon } : null;
    if (next === linked || samePoint(next, linked)) return;
    linked = next;
    if (notify) options.siteChanged();
  };
  const siteView = () => spot && { lat: spot.lat, lon: spot.lon, altitude: spot.altitude, wind: spot.wind, windEstimated: spot.windEstimated, ref: spot.ref, ...(spot.own ? { own: true as const } : {}), ...(asking && asking === coords ? { altitudePending: true as const } : {}) };
  let elevation: Elevation = { metres: null, reference: null };
  /** The Windgram was opened without a card under it, so going back closes the point. */
  let direct = false;
  /** Whether the next `publish.open` pushes a history entry (false for deep-link / reload). */
  let nextPush = true;
  /** Whether opening the card / expanding / full-screen Windgram pushed history entries this session owns. */
  let cardPushed = false, expandedPushed = false, fullPushed = false;
  /** The last reopen of a held point on a new build. */
  let reopening = Promise.resolve();

  /** Airspace over the open point while the switch is on; the Windgram redraws when it lands. A tile that failed gives
   *  `UNKNOWN_AIRSPACE` (the card and the cursor show `?`), read again when the network is back. */
  let airspace: { readonly at: Coords; readonly list: readonly ChartAirspace[] } | null = null, airspaceRead = 0;
  const syncAirspace = (): void => {
    const at = coords;
    if (!at || !AIRSPACE_TAG || !view.intent.value.airspaceVisible) {
      if (airspace || view.point.value.airspaceNearby) {
        airspace = null;
        writer.point({ airspaceNearby: false });
        feature.syncViewMode?.();
      }
      return;
    }
    if (airspace && samePoint(airspace.at, at) && !airspace.list[0]?.unknown && view.point.value.airspaceNearby !== 'unknown') return;
    const ticket = ++airspaceRead;
    const apply = (list: readonly ChartAirspace[], nearby: boolean | 'unknown'): void => {
      if (ticket !== airspaceRead || coords !== at || !view.intent.value.airspaceVisible || options.destroyed()) return;
      writer.point({ airspaceNearby: nearby });
      if (airspace && samePoint(airspace.at, at) && JSON.stringify(airspace.list) === JSON.stringify(list)) return;
      airspace = { at, list };
      feature.syncViewMode?.();
    };
    void import('../features/airspace/airspace-query').then(async module => {
      const list = await module.airspaceAt(at.lat, at.lon).catch(() => [UNKNOWN_AIRSPACE]);
      const hasOverhead = list.some(z => z.unknown || z.equipment || module.limitsFlight(z.kind, z.cls, !z.ceiling));
      let nearby: boolean | 'unknown' = false;
      if (!hasOverhead) {
        const dist = await module.nearbyAirspaceDistanceM(at.lat, at.lon, 5_000).catch(() => undefined);
        nearby = dist === undefined ? 'unknown' : dist !== null;
      }
      return { list, nearby };
    }).then(({ list, nearby }) => apply(list, nearby), () => apply([UNKNOWN_AIRSPACE], false));
  };
  const relabel = (units: DisplayUnits): void => {
    comparison?.refresh();
    syncSite();
    if (coords && view.point.value.open) writer.point({ location: site ?? coordsLabel(coords), detailLocation: detailLabel(coords, site, elevation, units, spot?.altitude), saved, site: siteView() });
  };
  const scheduleFrame = (run: () => void): void => {
    const schedule = root.ownerDocument?.defaultView?.requestAnimationFrame ?? ((cb: FrameRequestCallback) => { cb(0); return 0; });
    schedule(() => { run(); });
  };
  const afterSpot = (run: () => void): void => {
    if (!spotCameraTarget(map)) { run(); return; }
    dropSpotWait();
    cancelSpotWait = onSpotCameraSettle(map, () => { cancelSpotWait = null; run(); });
  };
  const easeAfterLayout = (token: { point: Coords; settled: boolean }): void => afterSpot(() => {
    scheduleFrame(() => {
      anchor.sync();
      const inSnowglobe = typeof root.hasAttribute === 'function' && root.hasAttribute('data-snowglobe');
      if (!options.destroyed() && ease === token && view.point.value.open && !inSnowglobe) {
        afterSpot(() => easePointIntoClearView(map, root, token.point));
      }
    });
  });
  // The Models view of the point card. Nothing loads until it is shown; it stays open across a
  // model switch that holds the point, and closes with the point or when another point opens.
  let comparison: ModelComparison | null = null, comparing = false;
  /** The Sounding or Meteogram asked for, until the Windgram can show it (showWantedView). */
  let wanted: ChartView | null = null;
  /** The next open restores a held point: the camera stays, and the Models view if it showed. */
  let reopen: { point: Coords; comparing: boolean } | null = null;
  let shown: { host: HTMLElement; days: readonly string[]; timeZone: string } | null = null;
  let held: { point: Coords; model: ModelId; comparing: boolean; waiting: boolean } | null = null;
  const stopComparing = (): void => {
    comparing = false; shown = null;
    comparison?.close();
  };
  const api = options.api;
  const compareView: PointCompareView | undefined = api && {
    isOpen: () => comparing,
    close: stopComparing,
    show(host, days, timeZone) {
      comparing = true; shown = { host, days, timeZone };
      if (comparison) { comparison.show(host, days, timeZone); return; }
      void import('../features/lazy').then(({ createModelComparison }) => {
        comparison ??= createModelComparison({
          api,
          point: () => coords,
          builds: () => { const current = options.build(); return current ? [current] : []; },
          units: () => view.intent.value.units,
          currentModel: () => options.build()?.manifest.model ?? null,
          selectedValidTime: () => {
            const build = options.build(), id = options.selectedFrame();
            return (build && id ? build.manifest.frames.find(frame => frame.id === id)?.validTime : null) ?? null;
          },
          selectModel: model => {
            // The model on the map already shows this point; reloading it would only close the card.
            if (model !== options.build()?.manifest.model) options.selectModel(model);
          }
        });
        if (comparing && shown && !options.destroyed()) comparison.show(shown.host, shown.days, shown.timeZone);
      }, () => { /* A later show retries the lazy import. */ });
    }
  };
  const pointBody = () => root.querySelector<HTMLElement>('#point-body');
  /** Keeps the Windgram's height while a held point waits for the next model, so the panel does not jump. */
  const keepHeight = (px: number | null): void => {
    const card = root.querySelector<HTMLElement>('#point-card');
    if (!card) return;
    card.style.setProperty('--point-wait', px ? `${px}px` : '');
    card.toggleAttribute('data-wait', Boolean(px));
  };
  const forget = (notify = true): void => {
    stopComparing(); wanted = null; held = null; keepHeight(null);
    writer.point({ parent: null });
    dropSpotWait();
    ease = null; coords = null; airspace = null; airspaceRead++; elevation = { metres: null, reference: null }; session++;
    syncSite(notify);
    options.timeline()?.setHighlightedDays(null);
    marker.clear(); anchor.clear();
  };

  const marker = createPointMarker(map, root.ownerDocument ?? document);
  const anchor = createPointAnchor(map, () => root.querySelector<HTMLElement>('#point-summary'), root);
  if (view.point.value.open && view.point.value.at) anchor.show(view.point.value.at);
  const feature = createPointFeature({
    root: () => root,
    series: options.series,
    getBuild: options.build,
    getSelectedFrame: options.selectedFrame,
    getUnits: () => view.intent.value.units,
    getTheme: () => view.intent.value.windgramTheme,
    getHorizon: () => view.intent.value.pointHorizon,
    getViewMode: () => view.intent.value.pointViewMode,
    getExpanded: () => view.point.value.expanded ?? false,
    getMapOffset: options.mapOffsetMinutes,
    getDisplayedFrame: options.displayedFrame,
    getLaunch: () => spot,
    getAirspace: () => airspace && samePoint(airspace.at, coords) ? airspace.list : undefined,
    getDemElevation: (point, signal) => map.getSource?.('terrain-dem')
      ? import('../features/route/route-ground').then(mod => mod.groundAlong([point], signal)).then(g => Number.isFinite(g[0]) ? g[0]! : null, () => null)
      : null,
    getWind: options.wind,
    ensureLive: options.ensureLive,
    selectFrameById: options.selectFrameById,
    onViewModeChange: options.setViewMode,
    onPanelViewChange: next => {
      if (activeChart === next) return;
      activeChart = next;
      if (view.point.value.expanded) options.viewChanged?.('replace');
    },
    onRequestFullHorizon: () => view.intent.value.pointHorizon !== 'forecast' ? options.setHorizon('forecast') : undefined,
    onVisibleDaysChange: days => options.timeline()?.setHighlightedDays(days),
    onLoadFailed: () => options.hint?.("Couldn't load: try again"),
    compare: compareView,
    previous: options.previous,
    publish: {
      open: point => {
        const again = reopen && samePoint(reopen.point, point) ? reopen : null;
        reopen = null;
        const push = !again && nextPush;
        nextPush = true;
        const hadCard = view.point.value.open;
        const changedPoint = !again && !samePoint(coords, point);
        if (changedPoint) {
          session++;
          if (airspace && !samePoint(airspace.at, point)) airspace = null;
        }
        ease = again ? null : { point, settled: false };
        coords = point;
        writer.point({ parent: api ? { api, point } : null });
        syncSite(false);
        elevation = { metres: null, reference: null };
        marker.show(point); anchor.show(point);
        if (again?.comparing) comparing = true; else stopComparing();
        if (!again) wanted = null;
        writer.point({ open: true, at: point, location: site ?? coordsLabel(point), detailLocation: detailLabel(point, site, elevation, view.intent.value.units, spot?.altitude), saved, site: siteView(), ...(changedPoint ? { elevationM: null, elevationModel: false, ...(!airspace ? { airspaceNearby: false } : {}) } : {}) });
        pinClock();
        const pushed = Boolean(options.viewChanged?.(push ? 'push' : 'replace'));
        if (!again) {
          cardPushed = !hadCard && pushed;
          expandedPushed = false;
          fullPushed = false;
        }
        if (ease) easeAfterLayout(ease);
        syncAirspace();
      },
      close: () => { forget(false); direct = false; cardPushed = false; expandedPushed = false; fullPushed = false; writer.point({ open: false, busy: false, at: null, expanded: false, full: false, windOpen: false, status: '', wind: '', saved: false, site: null, card: null, validMs: null, failed: false, outside: false, hours: [], airspace: null, airspaceNearby: false, levels: undefined, elevationM: null, elevationModel: false, series: null, seriesBuild: null }); pinClock(); options.viewChanged?.('replace'); },
      card: ({ values, validMs, failed, outside, hours, airspace, levels, series, seriesBuild }) => writer.point({ card: values, validMs, failed, outside: outside ?? false, hours, airspace, levels, series: series ?? null, seriesBuild: seriesBuild ?? null }),
      status: text => writer.point({ status: text }),
      busy: busy => {
        writer.point({ busy });
        if (!busy) keepHeight(null);
        showWantedView();
        if (ease && !ease.settled && root.querySelector('#point-body .av-point-series')) {
          ease.settled = true;
          easeAfterLayout(ease);
        }
      },
      wind: text => writer.point({ wind: text }),
      elevation: (metres, reference) => { elevation = { metres, reference }; writer.point({ elevationM: metres, elevationModel: reference === 'model' }); relabel(view.intent.value.units); }
    }
  });

  /** Whether focus sits in `selector`, so it should follow to the box shown next. */
  const focusIn = (selector: string): boolean => {
    const active = root.ownerDocument?.activeElement;
    return !!active && !!root.querySelector(selector)?.contains(active);
  };
  const viewButton = (id: 'models' | 'windgram' | ChartView) => root.querySelector<HTMLButtonElement>(`#windgram-bar [data-point-view="${id}"], #point-body [data-point-view="${id}"]`);
  /** Shows the view asked for once the Windgram can: its button waits for the panel's chart (and the Sounding's, an hour of the day with levels). */
  const showWantedView = (): void => {
    if (!wanted) return;
    const button = viewButton(wanted);
    if (!view.point.value.expanded) wanted = null;
    else if (button && !button.disabled && !button.closest<HTMLElement>('.av-windgram-bar')?.hidden) { wanted = null; if (button.ariaPressed !== 'true') button.click(); }
    // Loaded with no levels for the day: the Windgram stays. With no panel yet, the expand decides.
    else if (button && !view.point.value.busy) wanted = null;
  };
  /** With no view named, the panel keeps the view it shows (a day pick, F). */
  const expand = (show?: PointPanelView): void => {
    if (!view.point.value.open) return;
    const focusFollows = focusIn('#point-summary') || focusIn('#point-wind-ribbon');
    // A Windgram not drawn yet opens in the Models view; a drawn one switches to it.
    const drawn = !!viewButton('models');
    if (show === 'models' && !drawn && compareView) comparing = true;
    // The other actions leave the Models view, even if it was open last time.
    if (show !== undefined && show !== 'models' && comparing) { stopComparing(); feature.syncViewMode?.(); }
    // The Windgram action leaves the Sounding or Meteogram too, which the panel keeps.
    const windgram = viewButton('windgram');
    if (show === 'windgram' && windgram && windgram.ariaPressed !== 'true') windgram.click();
    if (show !== undefined) {
      wanted = show === 'sounding' || show === 'meteogram' ? show : null;
      activeChart = show;
    }
    const wasExpanded = view.point.value.expanded ?? false;
    writer.point({ expanded: true, windOpen: false });
    if (!wasExpanded) expandedPushed = Boolean(options.viewChanged?.('push'));
    else if (show !== undefined) options.viewChanged?.('replace');
    if (ease) ease.settled = false; else if (coords) ease = { point: coords, settled: false };
    void feature.expand().then(() => {
      if (show === 'models' && drawn && !comparing && view.point.value.expanded) viewButton('models')?.click();
      showWantedView();
      // Loaded and still no panel: the Windgram failed, so nothing waits for it.
      if (!viewButton('windgram') && !view.point.value.busy) wanted = null;
      if (focusFollows) setTimeout(() => { if (view.point.value.expanded) root.querySelector<HTMLElement>('#point-body')?.focus(); }, 0);
      if (ease) easeAfterLayout(ease);
    });
  };
  const collapse = (): void => {
    if (!view.point.value.expanded) return;
    direct = false; wanted = null; activeChart = 'windgram'; expandedPushed = false; fullPushed = false;
    // The Windgram's bar and day switch sit in the dock and hide with it.
    const focusFollows = focusIn('#point-card') || focusIn('#windgram-bar') || focusIn('.day-views');
    for (const open of root.querySelectorAll<HTMLDetailsElement>('#point-card details[open], #windgram-bar details[open]')) open.open = false;
    writer.point({ expanded: false, full: false });
    feature.collapse();
    options.viewChanged?.('replace');
    options.onWindgramExit?.();
    // The card shows once the store renders.
    if (focusFollows) setTimeout(() => root.querySelector<HTMLElement>('#point-summary')?.focus(), 0);
  };

  function shownAs(): PointOpenView {
    return !view.point.value.expanded ? 'card' : direct ? 'windgram' : 'expanded';
  }
  function open(point: Coords, mode: PointOpenView = 'card', opened?: () => void, openOptions?: { readonly push?: boolean }): Promise<void> {
    // A hold not waiting yet follows the point picked; picking another ends a waiting hold or a shared site's reservation.
    if (held && !held.waiting) held.point = point;
    else if (held || (!coords && view.point.value.open && view.point.value.at !== point)) wiring.close();
    const was = { direct, expanded: view.point.value.expanded ?? false };
    nextPush = openOptions?.push ?? true;
    direct = mode === 'windgram';
    writer.point(mode === 'card' ? { expanded: false, full: false } : { expanded: true, windOpen: false });
    // Show the target while the card loads. A committed card and its marker move together.
    if (!view.point.value.open && options.build()) marker.show(point);
    return feature.open(point, opened).finally(() => {
      if (feature.current || feature.pending) return;
      if (!view.point.value.open) marker.clear();
      nextPush = true; direct = was.direct;
      writer.point({ expanded: view.point.value.open && was.expanded });
    });
  }

  const toggleWind = (open?: boolean): void => {
    const cur = view.point.value;
    if (!cur.open) return;
    const next = open ?? !cur.windOpen;
    if (Boolean(cur.windOpen) === next) return;
    const focusFollows = !next && focusIn('#point-wind-ribbon');
    writer.point({ windOpen: next });
    options.viewChanged?.('replace');
    scheduleFrame(() => {
      anchor.sync();
      if (next && coords && !options.destroyed() && view.point.value.open && !view.point.value.expanded) {
        const at = coords;
        const easeWind = (): void => {
          if (!options.destroyed() && view.point.value.open && !view.point.value.expanded && coords === at) easePointIntoClearView(map, root, at);
        };
        if (spotCameraTarget(map)) afterSpot(() => scheduleFrame(() => { anchor.sync(); if (!spotCameraTarget(map)) easeWind(); }));
        else easeWind();
      }
      if (focusFollows) root.querySelector<HTMLElement>('.point-rose-btn')?.focus();
    });
  };

  const wiring: PointWiring = {
    feature, marker, relabel, syncAirspace, site: () => linked, clockPoint: () => clockAt, openSession: () => session, expand, collapse,
    toggleWind,
    clearAnchor() { anchor.clear(); },
    cardPushed: () => cardPushed,
    expandedPushed: () => expandedPushed,
    fullPushed: () => fullPushed,
    setFullPushed: pushed => { fullPushed = pushed; },
    at: () => coords && view.point.value.open ? { ...coords, ...(site ? { name: site } : {}), ...(spot?.altitude !== undefined ? { altitude: spot.altitude } : {}) } : null,
    syncPosition() { marker.sync(); anchor.sync(); },
    open, shownAs,
    activeView: () => comparing ? 'models' : (wanted ?? activeChart),
    back() {
      const pt = view.point.value;
      if (pt.full) { writer.point({ full: false }); options.viewChanged?.('replace'); }
      else if (pt.expanded && !direct) collapse();
      else if (!pt.expanded && pt.windOpen && !pt.failed && !pt.outside) toggleWind(false);
      else wiring.close();
    },
    isOpen: () => Boolean(view.point.value.open || feature.current || feature.pending),
    close() {
      const wasOpen = wiring.isOpen();
      dropSpotWait();
      ease = null; held = null; cardPushed = false; expandedPushed = false; fullPushed = false;
      options.timeline()?.setHighlightedDays(null);
      const doc = typeof document === 'undefined' ? null : document, active = doc?.activeElement;
      marker.clear(); anchor.clear();
      feature.close();
      // Focus inside the closed card would fall to the page; the map takes it, so keys keep working.
      if (wasOpen && doc && active && (active === doc.body || active.closest?.('#point-card, #point-summary, #point-wind-ribbon, #windgram-bar, .day-views'))) doc.querySelector<HTMLElement>('#map .maplibregl-canvas')?.focus({ preventScroll: true });
      options.onWindgramExit?.();
    },
    cancelEase() { dropSpotWait(); ease = null; },
    closeModels() { if (comparing) stopComparing(); },
    hold(model) {
      const bounds = model && regionBounds(model);
      const mine = held = model && coords && view.point.value.open && (!bounds || withinGeographicBounds(coords.lat, coords.lon, bounds)) ? { point: coords, model, comparing: false, waiting: false } : null;
      return () => {
        if (!mine || held !== mine) return;
        held = null;
        if (mine.waiting) wiring.close();
      };
    },
    loading(model) {
      if (held?.model !== model || !view.point.value.open) { wiring.close(); return; }
      // The panel and marker stay; the old model's Windgram goes.
      held.waiting = true; held.comparing = comparing;
      // The next model's Windgram opens on the Sounding or Meteogram again once it draws.
      wanted ??= (['sounding', 'meteogram'] as const).find(id => viewButton(id)?.ariaPressed === 'true') ?? null;
      keepHeight(pointBody()?.offsetHeight ?? null);
      // Focus on a control the suspend removes stays in the panel.
      const refocus = focusIn('#point-body');
      stopComparing(); feature.suspend();
      if (refocus) pointBody()?.focus();
      writer.point({ busy: true, status: 'Loading forecast…', wind: '', card: null, validMs: null, failed: false, outside: false, hours: [], airspace: null, levels: undefined, series: null, seriesBuild: null });
    },
    buildChanged(build) {
      const at = held;
      held = null;
      // A build that leaves the point in place (Auto settling on the one shown) drops the hold; a failed load closes the point.
      if (!at?.waiting || !build || options.destroyed()) return reopening;
      if (!withinGeographicBounds(at.point.lat, at.point.lon, build.manifest.descriptors.bounds)) { wiring.close(); return reopening; }
      reopen = { point: at.point, comparing: at.comparing };
      // An open that never reaches the card must not carry the reopen to the next point.
      return reopening = open(at.point, shownAs()).catch(() => {}).finally(() => {
        const bailed = reopen && !feature.current && !feature.pending;
        reopen = null;
        if (bailed) wiring.close();
      });
    },
    settled: () => reopening
  };
  return wiring;
}
