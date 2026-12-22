import {
  outsideCoverageLabel, baseUnitSystem, type DisplayUnits, type GeoPoint, type PinnedBuild, type PointHorizon, type PointSeriesContext, type PointSeriesController
} from '@av/client';
import type { PointCompareView, PointViewMode, WindgramTheme } from '@av/windgram';
import type { ChartAirspace } from '@av/windgram/airspace';
import { displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { windStopLabel } from '../wind/wind-model';
import type { PointCardState, PointSession, PointSessionOptions } from './point-session';

export interface PointWind {
  readonly build: PinnedBuild;
  readonly frame: string;
  readonly height?: 'surface' | number | 'lift';
  readonly reference?: 'agl' | 'msl';
  readonly overview?: boolean;
  /** `surface` marks surface wind read at top of lift where there is no lift. */
  sample(lat: number, lon: number): { u: number | null; v: number | null; status: string; surface?: true };
  aloft?(lat: number, lon: number): { mps: number; fromDeg: number } | null;
}

interface PointFeatureOptions {
  readonly root: () => HTMLElement | null;
  readonly series: PointSeriesController;
  readonly getBuild: () => PinnedBuild | null;
  readonly getSelectedFrame: () => string | null;
  readonly getUnits: () => DisplayUnits;
  readonly getTheme?: () => WindgramTheme;
  readonly getHorizon: () => PointHorizon;
  readonly getViewMode?: () => PointViewMode;
  readonly getExpanded?: () => boolean;
  readonly getMapOffset: () => number;
  readonly getDisplayedFrame: () => string | null;
  readonly getLaunchM?: () => number | undefined;
  readonly getAirspace?: () => readonly ChartAirspace[] | undefined;
  readonly getDemElevation?: PointSessionOptions['getDemElevation'];
  readonly getWind: () => PointWind | null;
  readonly ensureLive: () => boolean;
  readonly selectFrameById: (id: string) => void;
  readonly onViewModeChange?: (mode: PointViewMode) => void;
  readonly onPanelViewChange?: (view: 'windgram' | 'sounding' | 'meteogram' | 'models') => void;
  readonly onRequestFullHorizon?: () => Promise<void> | void;
  readonly onVisibleDaysChange?: (days: readonly string[] | null) => void;
  /** Adds the Models view to the windgram. */
  readonly compare?: PointCompareView;
  readonly previous?: PointSessionOptions['previous'];
  readonly publish: {
    open(point: GeoPoint): void;
    close(): void;
    status(text: string): void;
    busy(busy: boolean): void;
    wind(text: string): void;
    elevation?(elevationM: number | null, reference: 'terrain' | 'model' | null): void;
    card?(card: PointCardState): void;
  };
}

export interface PointFeature {
  /** `opened` runs once the point identity is set, before its forecast finishes loading. */
  open(point: GeoPoint, opened?: () => void): Promise<void>;
  close(): void;
  syncSelection(): void;
  syncViewMode?(): void;
  /** Shows the Windgram, loading it now if the idle preload has not. */
  expand(): Promise<void>;
  collapse(): void;
  followMapFrame(frameId: string | null): void;
  /** See `PointSession.showFrame`. */
  showFrame(id: string): Promise<void>;
  syncWind(): void;
  loadRange(): Promise<void>;
  suspend(): void;
  dispose(): void;
  readonly pending: boolean;
  readonly current: PointSeriesContext | null;
  readonly frameId: string | null;
  /** See `PointSession.outside`. */
  readonly outside: boolean;
  refreshDiagnostics(): void;
}

/** Point presentation, lazy Windgram lifetime and dependent map-wind readout. */
export function createPointFeature(options: PointFeatureOptions): PointFeature {
  let session: PointSession | null = null, creating: Promise<void> | null = null;
  let disposed = false, openIntent: object | null = null;
  const body = (): HTMLElement | null => options.root()?.querySelector('#point-body') ?? null;
  const meta = (): HTMLElement | null => options.root()?.querySelector('#meta') ?? null;
  const status = (text = ''): void => options.publish.status(text);

  async function ensure(): Promise<void> {
    if (session || disposed) return;
    creating ??= (async () => {
      const { createPointSession } = await import('../lazy');
      if (disposed) return;
      session = createPointSession({
        series: options.series,
        body,
        barHost: () => options.root()?.querySelector<HTMLElement>('#windgram-bar') ?? null,
        getBuild: options.getBuild,
        getSelectedFrame: options.getSelectedFrame,
        getUnits: options.getUnits,
        getTheme: options.getTheme,
        getHorizon: options.getHorizon,
        getViewMode: options.getViewMode,
        getExpanded: options.getExpanded,
        getMapOffset: options.getMapOffset,
        getDisplayedFrame: options.getDisplayedFrame,
        getLaunchM: options.getLaunchM,
        getAirspace: options.getAirspace,
        getDemElevation: options.getDemElevation,
        getAloft: (build, frameId, point) => {
          const wind = options.getWind();
          return !wind?.overview && wind?.aloft && wind.build === build && wind.frame === frameId ? wind.aloft(point.lat, point.lon) : undefined;
        },
        ensureLive: options.ensureLive,
        selectFrameById: options.selectFrameById,
        onViewModeChange: options.onViewModeChange,
        onPanelViewChange: options.onPanelViewChange,
        onRequestFullHorizon: options.onRequestFullHorizon,
        onVisibleDaysChange: options.onVisibleDaysChange,
        compare: options.compare,
        previous: options.previous,
        publish: {
          open: point => { meta()?.replaceChildren(); options.publish.open(point); },
          close: () => { options.publish.close(); },
          status,
          busy: options.publish.busy,
          wind: options.publish.wind,
          elevation: options.publish.elevation,
          card: options.publish.card,
          changed: () => syncWind()
        }
      });
    })();
    const pending = creating;
    try { await pending; } catch { /* A later open can retry the lazy import. */ }
    finally { if (creating === pending) creating = null; }
  }

  function syncWind(): void {
    if (disposed) return;
    session?.syncAloft?.();
    const wind = options.getWind(), activeSession = session, context = activeSession?.current;
    if (!wind || !activeSession || !context || context.build !== wind.build || activeSession.frameId !== wind.frame) { options.publish.wind(''); return; }
    const validTime = wind.build.manifest.frames.find(frame => frame.id === wind.frame)?.validTime;
    if (!validTime) { options.publish.wind(''); return; }
    const sample = wind.sample(context.point.lat, context.point.lon), units = options.getUnits();
    const speed = sample.status === 'valid' && sample.u !== null && sample.v !== null ? displayedWindSpeed(Math.hypot(sample.u, sample.v), units) : null;
    const noLiftLabel = typeof wind.height === 'number' ? 'Below terrain' : 'No lift';
    const value = speed !== null ? `${speed} ${windSpeedUnitLabel(units)}`
      : sample.status === 'outside' ? outsideCoverageLabel(wind.build.manifest.model) : sample.status === 'no-lift' ? noLiftLabel : 'Wind unavailable';
    const heightLabel = wind.height === 'surface' ? 'surface'
      : wind.height === 'lift' ? (sample.surface ? 'TOL→surface' : 'TOL')
      : typeof wind.height === 'number'
        ? `${windStopLabel(wind.height, units)} ${baseUnitSystem(units) === 'imperial' ? 'ft' : 'm'}${wind.reference ? ` ${wind.reference.toUpperCase()}` : ''}`
        : '';
    const base = wind.overview ? 'Map wind overview' : 'Map wind';
    const label = heightLabel ? `${base} (${heightLabel})` : base;
    options.publish.wind(`${label} · ${activeSession.formatWindTime(Date.parse(validTime))} · ${value}`);
  }

  return {
    async open(point, opened) {
      if (disposed) return;
      const intent = {}; openIntent = intent;
      try {
        await ensure();
        if (disposed || openIntent !== intent) return;
        const loading = session?.open(point);
        if (session?.current) opened?.();
        await loading;
      } finally { if (openIntent === intent) openIntent = null; }
    },
    close() {
      if (disposed) return;
      openIntent = null;
      if (session) session.close();
      else { options.onVisibleDaysChange?.(null); options.publish.close(); }
      meta()?.replaceChildren();
      for (const id of ['#point-settings', '#point-build-details']) { const node = options.root()?.querySelector<HTMLDetailsElement>(id); if (node) node.open = false; }
    },
    syncSelection() { session?.updateSelection(); syncWind(); },
    syncViewMode() { session?.syncViewMode?.(); },
    async expand() { await ensure(); await session?.expand(); },
    collapse() { session?.collapse(); },
    followMapFrame(frameId) { session?.followMapFrame(frameId); session?.updateSelection(); syncWind(); },
    async showFrame(id) { await session?.showFrame(id); },
    syncWind,
    async loadRange() { await session?.loadRange(); },
    suspend() { openIntent = null; session?.suspend(); },
    dispose() {
      if (disposed) return;
      disposed = true; openIntent = null;
      const previous = session; session = null;
      previous?.dispose();
    },
    get pending() { return !disposed && Boolean(openIntent || session?.pending); },
    get current() { return session?.current ?? null; },
    get frameId() { return session?.frameId ?? null; },
    get outside() { return !!session?.outside; },
    refreshDiagnostics() {
      const container = meta(), build = options.getBuild();
      if (container && build && session?.current && !container.children.length) session.renderBuildDetails(container, build);
    }
  };
}
