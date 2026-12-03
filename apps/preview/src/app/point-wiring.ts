import type { Map as MapLibreMap } from 'maplibre-gl';
import { formatAltitude, type ApiClient, type PinnedBuild, type PointHorizon, type PointSeriesController, type UnitSystem } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import type { ModelComparison } from '../features/point/model-compare';
import { easePointIntoClearView } from '../features/point/point-camera';
import { createPointFeature, type PointFeature, type PointWind } from '../features/point/point-feature';
import { createPointMarker, type PointMarker } from '../features/point/point-marker';
import { createPointAnchor } from '../features/point/point-anchor';
import type { PointCompareView, PointViewMode } from '@av/windgram';
import type { Site } from '../features/sites/site-catalog';
import type { PreviewStore } from '../stores/app-store';

type Coords = { lat: number; lon: number };
type Elevation = { metres: number | null; reference: 'terrain' | 'model' | null };

const coordsLabel = (coords: Coords): string => `${coords.lat.toFixed(3)}°, ${coords.lon.toFixed(3)}°`;

function detailLabel(coords: Coords, site: string | null, elev: Elevation, units: UnitSystem): string {
  const base = site ? `${site} · ${coordsLabel(coords)}` : coordsLabel(coords);
  if (elev.metres === null || !Number.isFinite(elev.metres)) return base;
  return `${base} · ${elev.reference === 'model' ? 'model ' : ''}${formatAltitude(elev.metres, units)} MSL`;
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
  readonly timeline: () => { setHighlightedDays?(days: readonly string[] | null): void } | null;
  readonly selectFrameById: (id: string) => void;
  readonly setViewMode: (mode: PointViewMode) => void;
  readonly setHorizon: (horizon: PointHorizon) => void;
  readonly destroyed: () => boolean;
  /** Reads other models for the Models view; without it the point card has no Models view. */
  readonly api?: Pick<ApiClient, 'catalog' | 'latest' | 'sample'>;
  readonly selectModel: (model: ModelId) => void;
  /** The named flying site at exactly this point, which then labels the card, with whether the user saved it. */
  readonly siteAt: (point: Coords) => (Site & { readonly favorite: boolean }) | null;
  /** The open point became, or stopped being, a named flying site. */
  readonly siteChanged: () => void;
}

/** How a point shows: the card, the Windgram over the card, or the Windgram alone (F), which Escape closes. */
type PointOpenView = 'card' | 'expanded' | 'windgram';

/** The point card, its map marker and the camera ease that keeps the point clear of the card. */
export interface PointWiring {
  readonly feature: PointFeature;
  readonly marker: PointMarker;
  readonly isOpen: () => boolean;
  /** Keeps the marker and the desktop card on the point as the map moves. */
  syncPosition(): void;
  open(point: Coords, view?: PointOpenView): Promise<void>;
  /** How the open point shows now, so a reopen can restore it. */
  shownAs(): PointOpenView;
  /** Shows the Windgram for the open point; `models` opens its Models view. */
  expand(models?: boolean): void;
  /** Back from the Windgram to the card. */
  collapse(): void;
  /** One level back: the Windgram to the card, the card (or a Windgram opened directly) to closed. */
  back(): void;
  close(): void;
  /** The open point when it is a named flying site, or null. */
  site(): Coords | null;
  /** The open point and its launch name, or null. */
  at(): (Coords & { readonly name?: string }) | null;
  /** Re-renders the location labels in `units`, naming a site whose tile has arrived since the point opened. */
  relabel(units: UnitSystem): void;
  syncBarReserve(): void;
  /** Stops a pending ease when the user moves the map. */
  cancelEase(): void;
  /** Leaves the Models view of the point card, if it is open. */
  closeModels(): void;
  /** Reopens the point a comparison row switched models from, in the Models view, once the new build is in; null (the load failed) drops the request. */
  buildChanged(build: PinnedBuild | null): void;
}

export function createPointWiring(options: PointWiringOptions): PointWiring {
  const { root, map, store: { writer, view } } = options;
  let ease: { point: Coords; settled: boolean } | null = null;
  let coords: Coords | null = null;
  let site: string | null = null, linked: Coords | null = null;
  let spot: ReturnType<PointWiringOptions['siteAt']> = null;
  /** Reads the site at the open point and reports a change of the linked site. */
  const syncSite = (): void => {
    spot = coords && options.siteAt(coords);
    site = spot?.name ?? null;
    const next = site ? coords : null;
    if (next === linked) return;
    linked = next;
    options.siteChanged();
  };
  const siteView = () => spot && { wind: spot.wind, windEstimated: spot.windEstimated, ref: spot.ref, favorite: spot.favorite };
  let elevation: Elevation = { metres: null, reference: null };
  /** The Windgram was opened without a card under it, so going back closes the point. */
  let direct = false;

  const syncBarReserve = (): void => {
    const card = root.querySelector<HTMLElement>('#point-card');
    const trigger = root.querySelector<HTMLElement>('#point-info-trigger');
    if (!card || !trigger || !('offsetWidth' in trigger)) return;
    const width = trigger.offsetWidth;
    if (width > 0) card.style?.setProperty?.('--av-wg-bar-reserve-right', `${Math.ceil(width + 8)}px`);
  };
  const relabel = (units: UnitSystem): void => {
    comparison?.refresh();
    syncSite();
    if (coords && view.point.value.open) writer.point({ location: site ?? coordsLabel(coords), detailLocation: detailLabel(coords, site, elevation, units), site: siteView() });
  };
  const easeAfterLayout = (token: { point: Coords; settled: boolean }): void => {
    const schedule = root.ownerDocument?.defaultView?.requestAnimationFrame ?? ((cb: FrameRequestCallback) => { cb(0); return 0; });
    schedule(() => {
      syncBarReserve(); anchor.sync();
      if (!options.destroyed() && ease === token && view.point.value.open) easePointIntoClearView(map, root, token.point);
    });
  };
  // The Models view of the point card. Nothing loads until it is shown; it stays open across the
  // model switch one of its rows asks for, and closes with the point or when another point opens.
  let comparison: ModelComparison | null = null, comparing = false, keepComparing = false;
  let shown: { host: HTMLElement; days: readonly string[]; timeZone: string } | null = null;
  let reopenAt: { point: Coords; model: ModelId; comparing: boolean; view: PointOpenView } | null = null;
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
          selectModel: model => {
            // The model on the map already shows this point; reloading it would only close the card.
            if (model === options.build()?.manifest.model) return;
            reopenAt = coords && { point: coords, model, comparing, view: shownAs() }; options.selectModel(model);
          }
        });
        if (comparing && shown && !options.destroyed()) comparison.show(shown.host, shown.days, shown.timeZone);
      }, () => { /* A later show retries the lazy import. */ });
    }
  };
  const forget = (): void => {
    stopComparing();
    ease = null; coords = null; elevation = { metres: null, reference: null };
    syncSite();
    options.timeline()?.setHighlightedDays?.(null);
    marker.clear(); anchor.clear();
  };

  const marker = createPointMarker(map, root.ownerDocument ?? document);
  const anchor = createPointAnchor(map, () => root.querySelector<HTMLElement>('#point-summary'), root);
  const feature = createPointFeature({
    root: () => root,
    series: options.series,
    getBuild: options.build,
    getSelectedFrame: options.selectedFrame,
    getUnits: () => view.intent.value.units,
    getHorizon: () => view.intent.value.pointHorizon,
    getViewMode: () => view.intent.value.pointViewMode,
    getExpanded: () => view.point.value.expanded ?? false,
    getMapOffset: options.mapOffsetMinutes,
    getDisplayedFrame: options.displayedFrame,
    getWind: options.wind,
    ensureLive: options.ensureLive,
    selectFrameById: options.selectFrameById,
    onViewModeChange: options.setViewMode,
    onRequestFullHorizon: () => { if (view.intent.value.pointHorizon !== 'forecast') options.setHorizon('forecast'); },
    onVisibleDaysChange: days => options.timeline()?.setHighlightedDays?.(days),
    compare: compareView,
    publish: {
      open: point => {
        ease = { point, settled: false };
        coords = point;
        syncSite();
        elevation = { metres: null, reference: null };
        marker.show(point); anchor.show(point);
        // Switching models closes the point first, so a reopen for the switch restores the view.
        if (keepComparing) comparing = true; else stopComparing();
        keepComparing = false; reopenAt = null;
        writer.point({ open: true, location: site ?? coordsLabel(point), detailLocation: detailLabel(point, site, elevation, view.intent.value.units), site: siteView() });
        easeAfterLayout(ease);
      },
      close: () => { forget(); direct = false; writer.point({ open: false, expanded: false, status: '', wind: '', site: null, card: null, validMs: null, failed: false, elevationM: null }); },
      card: ({ values, validMs, failed }) => writer.point({ card: values, validMs, failed }),
      status: text => writer.point({ status: text }),
      busy: busy => {
        writer.point({ busy });
        syncBarReserve();
        if (ease && !ease.settled && root.querySelector('#point-body .av-point-series')) {
          ease.settled = true;
          easeAfterLayout(ease);
        }
      },
      horizon: (selectable, label) => writer.point({ horizonSelectable: selectable, horizonLabel: label }),
      wind: text => writer.point({ wind: text }),
      elevation: (metres, reference) => { elevation = { metres, reference }; writer.point({ elevationM: metres }); relabel(view.intent.value.units); }
    }
  });

  /** Whether focus sits in `selector`, so it should follow to the box shown next. */
  const focusIn = (selector: string): boolean => {
    const active = root.ownerDocument?.activeElement;
    return !!active && !!root.querySelector(selector)?.contains(active);
  };
  const modelsButton = () => root.querySelector<HTMLElement>('#point-body [data-point-view="models"]');
  const expand = (models = false): void => {
    if (!view.point.value.open) return;
    const focusFollows = focusIn('#point-summary');
    // A Windgram not drawn yet opens in the Models view; a drawn one switches to it.
    const drawn = !!modelsButton();
    if (models && !drawn && compareView) comparing = true;
    // The Windgram action shows the Windgram, even if the Models view was open last time.
    if (!models && comparing) { stopComparing(); feature.syncViewMode?.(); }
    writer.point({ expanded: true });
    if (ease) ease.settled = false; else if (coords) ease = { point: coords, settled: false };
    void feature.expand().then(() => {
      if (models && drawn && !comparing && view.point.value.expanded) modelsButton()?.click();
      if (focusFollows) setTimeout(() => { if (view.point.value.expanded) root.querySelector<HTMLElement>('#point-body')?.focus(); }, 0);
      if (ease) easeAfterLayout(ease);
    });
  };
  const collapse = (): void => {
    if (!view.point.value.expanded) return;
    direct = false;
    const focusFollows = focusIn('#point-card');
    for (const open of root.querySelectorAll<HTMLDetailsElement>('#point-card details[open]')) open.open = false;
    writer.point({ expanded: false });
    feature.collapse();
    // The card shows once the store renders.
    if (focusFollows) setTimeout(() => root.querySelector<HTMLElement>('#point-summary')?.focus(), 0);
  };

  function shownAs(): PointOpenView {
    return !view.point.value.expanded ? 'card' : direct ? 'windgram' : 'expanded';
  }
  function open(point: Coords, mode: PointOpenView = 'card'): Promise<void> {
    const was = { direct, expanded: view.point.value.expanded ?? false };
    direct = mode === 'windgram';
    writer.point({ expanded: mode !== 'card' });
    // An open that bails (no live build, a failed import) leaves the view as it was.
    const restore = () => { if (!feature.current && !feature.pending) { direct = was.direct; writer.point({ expanded: view.point.value.open && was.expanded }); } };
    return feature.open(point).then(restore, error => { restore(); throw error; });
  }

  return {
    feature, marker, relabel, syncBarReserve, site: () => linked, expand, collapse,
    at: () => coords && view.point.value.open ? { ...coords, ...(site ? { name: site } : {}) } : null,
    syncPosition() { marker.sync(); anchor.sync(); },
    open, shownAs,
    back() {
      if (view.point.value.expanded && !direct) collapse();
      else this.close();
    },
    isOpen: () => Boolean(view.point.value.open || feature.current || feature.pending),
    close() {
      ease = null;
      options.timeline()?.setHighlightedDays?.(null);
      const doc = typeof document === 'undefined' ? null : document, active = doc?.activeElement;
      marker.clear(); anchor.clear();
      feature.close();
      // Focus inside the closed card would fall to the page; the map takes it, so keys keep working.
      if (doc && active && (active === doc.body || active.closest?.('#point-card, #point-summary'))) doc.querySelector<HTMLElement>('#map .maplibregl-canvas')?.focus({ preventScroll: true });
    },
    cancelEase() { ease = null; },
    closeModels() { if (comparing) stopComparing(); },
    buildChanged(build) {
      // Only the build the comparison switched to reopens the point; any other build drops the request.
      const at = reopenAt;
      reopenAt = null;
      if (!at || !build || at.model !== build.manifest.model || options.destroyed()) return;
      keepComparing = at.comparing;
      // An open that never reaches the card must not carry the view to the next point.
      void open(at.point, at.view).finally(() => { keepComparing = false; });
    }
  };
}
