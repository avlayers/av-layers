import type { Map as MapLibreMap } from 'maplibre-gl';
import type { ApiClient, PinnedBuild, PointHorizon, PointSeriesController, UnitSystem } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import type { ModelComparison } from '../features/point/model-compare';
import { easePointIntoClearView } from '../features/point/point-camera';
import { createPointFeature, type PointFeature, type PointWind } from '../features/point/point-feature';
import { createPointMarker, type PointMarker } from '../features/point/point-marker';
import type { PointViewMode } from '@av/windgram';
import type { PreviewStore } from '../stores/app-store';

type Coords = { lat: number; lon: number };
type Elevation = { metres: number | null; reference: 'terrain' | 'model' | null };

const coordsLabel = (coords: Coords): string => `${coords.lat.toFixed(3)}°, ${coords.lon.toFixed(3)}°`;

function detailLabel(coords: Coords, elev: Elevation, units: UnitSystem): string {
  const base = coordsLabel(coords);
  if (elev.metres === null || !Number.isFinite(elev.metres)) return base;
  const converted = units === 'imperial' ? Math.round(elev.metres / 0.3048) : Math.round(elev.metres);
  const unit = units === 'imperial' ? 'ft' : 'm';
  return `${base} · ${elev.reference === 'model' ? 'model ' : ''}${converted.toLocaleString('en-US')} ${unit} MSL`;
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
  readonly api: Pick<ApiClient, 'catalog' | 'latest' | 'sample'>;
  readonly timeZone: () => string;
  readonly selectModel: (model: ModelId) => void;
}

/** The point card, its map marker and the camera ease that keeps the point clear of the card. */
export interface PointWiring {
  readonly feature: PointFeature;
  readonly marker: PointMarker;
  readonly isOpen: () => boolean;
  close(): void;
  /** Re-renders the location labels in `units`. */
  relabel(units: UnitSystem): void;
  syncBarReserve(): void;
  /** Stops a pending ease when the user moves the map. */
  cancelEase(): void;
  /** Opens or closes the model comparison for the open point; nothing loads until it opens. */
  compare(open: boolean): void;
  /** Reopens the point a comparison row switched models from, once the new build is in; null (the load failed) drops the request. */
  buildChanged(build: PinnedBuild | null): void;
}

export function createPointWiring(options: PointWiringOptions): PointWiring {
  const { root, map, store: { writer, view } } = options;
  let ease: { point: Coords; settled: boolean } | null = null;
  let coords: Coords | null = null;
  let elevation: Elevation = { metres: null, reference: null };

  const syncBarReserve = (): void => {
    const card = root.querySelector<HTMLElement>('#point-card');
    const trigger = root.querySelector<HTMLElement>('#point-info-trigger');
    if (!card || !trigger || !('offsetWidth' in trigger)) return;
    const width = trigger.offsetWidth;
    if (width > 0) card.style?.setProperty?.('--av-bar-reserve-right', `${Math.ceil(width + 8)}px`);
  };
  const relabel = (units: UnitSystem): void => {
    comparison?.refresh();
    if (coords && view.point.value.open) writer.point({ location: coordsLabel(coords), detailLocation: detailLabel(coords, elevation, units) });
  };
  const easeAfterLayout = (token: { point: Coords; settled: boolean }): void => {
    const schedule = root.ownerDocument?.defaultView?.requestAnimationFrame ?? ((cb: FrameRequestCallback) => { cb(0); return 0; });
    schedule(() => {
      syncBarReserve();
      if (!options.destroyed() && ease === token && view.point.value.open) easePointIntoClearView(map, root, token.point);
    });
  };
  let comparison: ModelComparison | null = null, comparing = false, reopenAt: { point: Coords; model: ModelId } | null = null;
  const stopComparing = (): void => {
    comparing = false;
    comparison?.close();
    const details = root.querySelector<HTMLDetailsElement>('#point-compare');
    if (details) details.open = false;
  };
  const forget = (): void => {
    stopComparing();
    ease = null; coords = null; elevation = { metres: null, reference: null };
    options.timeline()?.setHighlightedDays?.(null);
    marker.clear();
  };

  const marker = createPointMarker(map, root.ownerDocument ?? document);
  const feature = createPointFeature({
    root: () => root,
    series: options.series,
    isOpen: () => view.point.value.open,
    getBuild: options.build,
    getSelectedFrame: options.selectedFrame,
    getUnits: () => view.intent.value.units,
    getHorizon: () => view.intent.value.pointHorizon,
    getViewMode: () => view.intent.value.pointViewMode,
    getMapOffset: options.mapOffsetMinutes,
    getDisplayedFrame: options.displayedFrame,
    getWind: options.wind,
    ensureLive: options.ensureLive,
    selectFrameById: options.selectFrameById,
    onViewModeChange: options.setViewMode,
    onRequestFullHorizon: () => { if (view.intent.value.pointHorizon !== 'forecast') options.setHorizon('forecast'); },
    onVisibleDaysChange: days => options.timeline()?.setHighlightedDays?.(days),
    publish: {
      open: point => {
        ease = { point, settled: false };
        coords = point;
        elevation = { metres: null, reference: null };
        marker.show(point);
        stopComparing(); reopenAt = null;
        writer.point({ open: true, location: coordsLabel(point), detailLocation: coordsLabel(point) });
        easeAfterLayout(ease);
      },
      close: () => { forget(); writer.point({ open: false, status: '', wind: '' }); },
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
      elevation: (metres, reference) => { elevation = { metres, reference }; relabel(view.intent.value.units); }
    }
  });

  return {
    feature, marker, relabel, syncBarReserve,
    isOpen: () => Boolean(view.point.value.open || feature.current || feature.pending),
    close() {
      ease = null;
      options.timeline()?.setHighlightedDays?.(null);
      marker.clear();
      feature.close();
    },
    cancelEase() { ease = null; },
    buildChanged(build) {
      // Only the build the comparison switched to reopens the point; any other build drops the request.
      const at = reopenAt;
      reopenAt = null;
      if (at && build && at.model === build.manifest.model && !options.destroyed()) void feature.open(at.point);
    },
    compare(open) {
      if (!open) { stopComparing(); return; }
      comparing = true;
      if (comparison) { comparison.open(); return; }
      void import('../features/lazy').then(({ createModelComparison }) => {
        comparison ??= createModelComparison({
          api: options.api,
          body: () => root.querySelector('#point-compare-body'),
          status: () => root.querySelector('#point-compare-status'),
          point: () => coords,
          validTimeMs: () => {
            const frame = options.build()?.manifest.frames.find(item => item.id === options.selectedFrame());
            return frame ? Date.parse(frame.validTime) : null;
          },
          builds: () => { const current = options.build(); return current ? [current] : []; },
          units: () => view.intent.value.units,
          timeZone: options.timeZone,
          currentModel: () => options.build()?.manifest.model ?? null,
          selectModel: model => {
            // The model on the map already shows this point; reloading it would only close the card.
            if (model === options.build()?.manifest.model) return;
            reopenAt = coords && { point: coords, model }; options.selectModel(model);
          }
        });
        if (comparing && !options.destroyed()) comparison.open();
      }, () => { /* A later open retries the lazy import. */ });
    }
  };
}
