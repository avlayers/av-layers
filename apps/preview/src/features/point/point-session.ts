import {
  pointCardValues, sameDisplayUnits, type CautionId, type DisplayUnits, type GeoPoint, type PointFrame, type PointHourStars, type PointCardValues, type PointSeriesController, type PinnedBuild, type PointHorizon, type PointSeries, type PointSeriesContext
} from '@av/client';
import { formatSitePlaceTime, resolveSiteTimeZone } from '@av/client/timezone';
import { renderedFrames } from '@av/contracts/publication';
import type { ChartLaunch, PointCompareView, PointViewMode, WindgramTheme } from '@av/windgram';
import { cardAirspace, frameLimitHour, type CardAirspace, type ChartAirspace } from '@av/windgram/airspace';
import { renderBuildDetails } from './build-details';
import { pointHoursFor } from './day-strip';
import { crestWind, windGround } from './point-crest';
import type { PreviousStarsSource } from '../../app/previous-stars';
import { importWithStyles } from '../../platform/import-with-styles';

type PointWindgram = typeof import('@av/windgram');

/** What the point card shows; `validMs` is the selected hour, null while values load. */
interface PointCardState {
  readonly values: PointCardValues | null;
  readonly validMs: number | null;
  /** The series failed before any value arrived. */
  readonly failed: boolean;
  /** The point lies wholly outside the build's coverage domain. */
  readonly outside?: boolean;
  /** Every loaded hour's stars, for the Clock. */
  readonly hours: readonly PointHour[];
  /** The airspace over the point this hour, while the Airspace switch is on; null otherwise. */
  readonly airspace: CardAirspace | null;
  /** Pressure levels for the selected hour, for `flightLevelM` in the airspace inspector. */
  readonly levels?: readonly { readonly pressureHpa: number | null; readonly heightM: number | null }[];
  /** Loaded point series and its pinned build, for the day-wind ribbon and ambient curve. */
  readonly series?: PointSeries | null;
  readonly seriesBuild?: PinnedBuild | null;
}
/** `storm`: a rated hour the card marks with a storm (storm risk, a bolt or a storm nearby), which the Clock marks too. */
export interface PointHour { readonly id: string; readonly validMs: number; readonly stars: PointHourStars; readonly stepMs?: number; readonly unchecked?: boolean; readonly warning?: boolean; readonly caution?: CautionId; readonly storm?: boolean }
/** Largest gap (m) between fine-grid `siteTerrain` and the map DEM at which the card measures AGL from `siteTerrain`. */
const SITE_TERRAIN_AGREES_M = 50;
const NO_CARD: PointCardState = { values: null, validMs: null, failed: false, outside: false, hours: [], airspace: null, series: null, seriesBuild: null };

function isOutsideDomain(payload: PointSeries | undefined): boolean {
  return !!payload?.frames.length && payload.frames.every(frame => {
    const layers = Object.values(frame.layers);
    return layers.length > 0 && layers.every(layer => layer.status === 'outside-domain');
  });
}

export interface PointSessionOptions {
  readonly series: PointSeriesController;
  readonly body: () => HTMLElement | null;
  /** Where the Windgram's bar (Models, views, key) goes: the dock's header. */
  readonly barHost?: () => HTMLElement | null;
  readonly getBuild: () => PinnedBuild | null;
  readonly getSelectedFrame: () => string | null;
  readonly getUnits: () => DisplayUnits;
  readonly getTheme?: () => WindgramTheme;
  readonly getHorizon: () => PointHorizon;
  readonly getViewMode?: () => PointViewMode;
  /** Whether the Windgram is shown; when not, it renders at idle so expanding only reveals it. */
  readonly getExpanded?: () => boolean;
  /** Runs `task` when the page is idle; returns a cancel. */
  readonly idle?: (task: () => void) => () => void;
  readonly getMapOffset: () => number;
  readonly getDisplayedFrame: () => string | null;
  /** The open launch; none for any other point. Its elevation is that of the catalog, m MSL. */
  readonly getLaunch?: () => ChartLaunch | null;
  /** Airspace over the point, while the map's switch is on. */
  readonly getAirspace?: () => readonly ChartAirspace[] | undefined;
  /** 4-donor bilinear 750 m AGL wind for the card when the map's wind layer holds this build and frame. */
  readonly getAloft?: (build: PinnedBuild, frameId: string, point: GeoPoint) => { mps: number; fromDeg: number } | null | undefined;
  /** Map DEM ground height (m MSL) at `point`, or null when unavailable. */
  readonly getDemElevation?: (point: GeoPoint, signal: AbortSignal) => Promise<number | null> | null;
  readonly ensureLive: () => boolean;
  readonly selectFrameById: (id: string) => void;
  readonly onViewModeChange?: (mode: PointViewMode) => void;
  readonly onPanelViewChange?: (view: 'windgram' | 'sounding' | 'meteogram' | 'models') => void;
  /** Loads the 'forecast' horizon; resolves once it has loaded. */
  readonly onRequestFullHorizon?: () => Promise<void> | void;
  readonly onVisibleDaysChange?: (days: readonly string[] | null) => void;
  /** Adds the Models view to the windgram. */
  readonly compare?: PointCompareView;
  /** The previous run's stars the Clock reads, loaded only for a GFS build with outlook days: the Windgram marks with them. */
  readonly previous?: () => Promise<PreviousStarsSource | undefined> | undefined;
  readonly publish: {
    open(point: GeoPoint): void;
    close(): void;
    status(text: string): void;
    busy(busy: boolean): void;
    wind(text: string): void;
    elevation?(elevationM: number | null, reference: 'terrain' | 'model' | null): void;
    /** The point card: the selected hour's values and time, or that the series failed before any arrived. */
    card?(card: PointCardState): void;
    changed(): void;
  };
}

/** `requestIdleCallback`, or a 300 ms timer where the browser lacks it (Safari). */
function whenIdle(task: () => void): () => void {
  if (typeof requestIdleCallback === 'function') { const id = requestIdleCallback(() => task(), { timeout: 2000 }); return () => cancelIdleCallback(id); }
  const id = setTimeout(task, 300);
  return () => clearTimeout(id);
}

export interface PointSession {
  open(point: GeoPoint): Promise<void>;
  close(): void;
  suspend(): void;
  loadRange(): Promise<void>;
  /** Renders the Windgram now, loading it first if the idle preload has not. */
  expand(): Promise<void>;
  /** Back to the card: the timeline stops highlighting the Windgram's days. */
  collapse(): void;
  syncViewMode?(): void;
  /** Re-publishes the card if the map's 750 m wind changed. */
  syncAloft?(): void;
  updateSelection(): void;
  followMapFrame(frameId: string | null): void;
  /** Moves the open point to frame `id`, an outlook frame included, loading the 'forecast' horizon first if needed; the map keeps its hour. */
  showFrame(id: string): Promise<void>;
  formatWindTime(validMs: number): string;
  renderBuildDetails(container: HTMLElement, build: PinnedBuild): void;
  readonly current: PointSeriesContext | null;
  readonly pending: boolean;
  readonly frameId: string | null;
  /** The series read lies wholly outside the build's coverage mask (GFS in a country it leaves out). */
  readonly outside: boolean;
  dispose(): void;
}

/** Point-series ownership, progressive loading and the lazy Windgram adapter. */
export function createPointSession(options: PointSessionOptions): PointSession {
  const series = options.series;
  let windgram: PointWindgram | null = null;
  let updatePointSeries: ReturnType<PointWindgram['renderPointWindgram']> | null = null;
  let lastRendered: { context: PointSeriesContext; payload: PointSeries; totalFrames: number; loading: boolean } | null = null;
  let selection: { update: ReturnType<PointWindgram['renderPointWindgram']>; frame: string | null; units: DisplayUnits; mapFrame: string | null; mapOffset: number; theme: WindgramTheme } | null = null;
  let activeTimeZone: string | undefined;
  /** The latest series progress, kept whether or not the Windgram has drawn it. */
  let progress: { context: PointSeriesContext; payload: PointSeries; totalFrames: number; loading: boolean } | null = null;
  let cancelPreload: (() => void) | null = null, loadingWindgram: Promise<void> | null = null;
  /** Days the rendered Windgram shows; the timeline highlights them only while it is expanded. */
  let visibleDays: readonly string[] | null = null;
  const expanded = (): boolean => options.getExpanded?.() ?? true;
  /** The previous run's stars the Windgram last drew with; a read for the open point redraws it (`options.previous`). */
  let shownPrevious: ReturnType<PreviousStarsSource['at']> = null, previous: PreviousStarsSource | undefined;
  let watching: Promise<void> | undefined, stopPrevious: (() => void) | undefined, disposed = false;
  const previousAt = (context: PointSeriesContext) => previous?.at(context.build, context.point) ?? null;
  const redrawPrevious = (): void => {
    const context = lastRendered?.context;
    if (context && lastRendered === progress && previousAt(context) !== shownPrevious) renderWindgram();
  };
  /** Listens once the Clock has loaded them: asked at each draw, so a later switch to GFS still finds them. */
  const watchPrevious = (): void => {
    watching ??= options.previous?.()?.then(found => {
      if (disposed || !found) return;
      previous = found;
      stopPrevious = found.subscribe(redrawPrevious);
      redrawPrevious();
    });
  };

  const body = (): HTMLElement | null => options.body();
  const setStatus = (message = ''): void => options.publish.status(message);

  /** Map DEM height for the open point. */
  let demElevation: { readonly point: GeoPoint; readonly metres: number } | null = null;
  let demTerrain: { readonly demM: number; readonly base: PointSeries['siteTerrain']; readonly value: NonNullable<PointSeries['siteTerrain']> } | null = null;
  let demAskedFor: GeoPoint | null = null;
  let demAbort: AbortController | null = null;
  const resetDem = (): void => { demAbort?.abort(); demAbort = null; demElevation = null; demTerrain = null; demAskedFor = null; };
  const skipDem = (payload: PointSeries): boolean => payload.siteTerrain?.status === 'outside-domain' || isOutsideDomain(payload);
  function activeDemM(context: PointSeriesContext, payload: PointSeries): number | null {
    return !skipDem(payload) && demElevation?.point === context.point ? demElevation.metres : null;
  }
  function maybeLoadDem(context: PointSeriesContext, payload: PointSeries): void {
    if (!options.getDemElevation || demAskedFor === context.point || skipDem(payload)) return;
    demAskedFor = context.point;
    demAbort?.abort();
    const controller = demAbort = new AbortController();
    const result = options.getDemElevation(context.point, controller.signal);
    if (!result) return;
    void result.then(metres => {
      if (disposed || controller.signal.aborted || progress?.context !== context) return;
      if (metres === null || !Number.isFinite(metres) || skipDem(progress.payload)) return;
      const prevTerrain = shownSiteTerrain(progress.context, progress.payload);
      demElevation = { point: context.point, metres };
      publishSiteElevation(progress.context, progress.payload);
      if (shownSiteTerrain(progress.context, progress.payload) !== prevTerrain) {
        publishCard();
        if (windgram && (expanded() || lastRendered?.context === progress.context)) renderWindgram();
        else options.publish.changed();
      } else {
        options.publish.changed();
      }
    }, () => {});
  }

  /** Resolves the card's shown ground: fine-grid `siteTerrain` stands only where the map DEM agrees within `SITE_TERRAIN_AGREES_M`. */
  function resolveGround(context: PointSeriesContext, payload: PointSeries): {
    readonly elevationM: number | null;
    readonly reference: 'terrain' | 'model' | null;
    readonly siteTerrain: PointSeries['siteTerrain'];
  } {
    if (payload.siteTerrain?.status === 'outside-domain' || isOutsideDomain(payload)) {
      return { elevationM: null, reference: null, siteTerrain: payload.siteTerrain };
    }
    const siteM = payload.siteTerrain?.status === 'valid' && Number.isFinite(payload.siteTerrain.elevationM) ? payload.siteTerrain.elevationM : null;
    const demM = activeDemM(context, payload);
    if (demM !== null) {
      if (siteM !== null && Math.abs(demM - siteM) <= SITE_TERRAIN_AGREES_M) {
        return { elevationM: siteM, reference: 'terrain', siteTerrain: payload.siteTerrain };
      }
      if (demTerrain?.demM !== demM || demTerrain.base !== payload.siteTerrain) {
        demTerrain = {
          demM,
          base: payload.siteTerrain,
          value: { status: 'valid', elevationM: demM, interpolated: false, surfaceId: 'map-dem', surface: null, verticalDatum: null },
        };
      }
      return { elevationM: demM, reference: 'terrain', siteTerrain: demTerrain.value };
    }
    if (siteM !== null) {
      return { elevationM: siteM, reference: 'model', siteTerrain: payload.siteTerrain };
    }
    for (const frame of payload.frames) {
      const modelM = frame.profile?.modelTerrainM ?? null;
      if (modelM !== null && Number.isFinite(modelM)) {
        return { elevationM: modelM, reference: 'model', siteTerrain: payload.siteTerrain };
      }
    }
    return { elevationM: null, reference: null, siteTerrain: payload.siteTerrain };
  }

  /** Effective `siteTerrain` for crest wind, Windgram, and airspace limits: uses the map DEM when it differs from fine `siteTerrain` by more than `SITE_TERRAIN_AGREES_M`. */
  function shownSiteTerrain(context: PointSeriesContext, payload: PointSeries): PointSeries['siteTerrain'] {
    if (demElevation?.point !== context.point) return payload.siteTerrain;
    return resolveGround(context, payload).siteTerrain;
  }

  function publishSiteElevation(context: PointSeriesContext, payload: PointSeries): void {
    if (!options.publish.elevation) return;
    const { elevationM, reference } = resolveGround(context, payload);
    options.publish.elevation(elevationM, reference);
  }

  /** The hours of the last payload read, kept while selection changes leave it the same. */
  let hours: { payload: PointSeries; list: readonly PointHour[] } | null = null;
  let lastAloft: { mps: number; fromDeg: number } | null | undefined;
  const readAloft = (frame: PointFrame | undefined, groundM: number | null, payload: PointSeries) => {
    if (!frame || !progress) return undefined;
    if (groundM !== null && Number.isFinite(groundM) && frame.profile?.status === 'valid' && frame.profile.levels.length > 0) {
      const baseM = windGround(payload, progress.context.build);
      if (baseM === null || !Number.isFinite(baseM) || Math.abs(groundM - baseM) > SITE_TERRAIN_AGREES_M) return undefined;
    }
    return options.getAloft?.(progress.context.build, frame.id, progress.context.point);
  };
  const sameAloft = (a: typeof lastAloft, b: typeof lastAloft) => a === b || Boolean(a && b && a.mps === b.mps && a.fromDeg === b.fromDeg);
  function publishCard(): void {
    if (!options.publish.card) return;
    const frame = progress?.payload.frames.find(candidate => candidate.id === series.frameId);
    const validMs = frame ? Date.parse(frame.validTime) : NaN;
    // Before any value arrives the card keeps what the series said: loading, or failed.
    if (!progress) return;
    const { payload } = progress;
    if (hours?.payload !== payload) {
      hours = { payload, list: pointHoursFor(payload, progress.context.build) };
    }
    const terrain = shownSiteTerrain(progress.context, payload);
    const groundM = windGround(payload, progress.context.build, options.getLaunch?.()?.altitude, terrain);
    const aloft = readAloft(frame, groundM, payload);
    lastAloft = aloft;
    const values = frame ? pointCardValues(frame, progress.context.build, {
      aloft: aloft !== undefined ? aloft : crestWind(frame, groundM)
    }) : null;
    const list = options.getAirspace?.();
    const airspace = frame && list?.length ? cardAirspace(list, frameLimitHour(frame, terrain), options.getLaunch?.()?.altitude) : null;
    const levels = frame?.profile?.status === 'valid' ? frame.profile.levels : undefined;
    options.publish.card({ values, validMs: Number.isFinite(validMs) ? validMs : null, failed: false, outside: isOutsideDomain(payload), hours: hours.list, airspace, levels, series: payload, seriesBuild: progress.context.build });
  }
  function syncAloft(): void {
    if (!progress) return;
    const frame = progress.payload.frames.find(candidate => candidate.id === series.frameId);
    const terrain = shownSiteTerrain(progress.context, progress.payload);
    const groundM = windGround(progress.payload, progress.context.build, options.getLaunch?.()?.altitude, terrain);
    if (!sameAloft(lastAloft, readAloft(frame, groundM, progress.payload))) publishCard();
  }

  /** Loads the Windgram chunk and its key's look (ui/key.css) once; a failed import lets a later call retry. */
  function loadWindgram(): Promise<void> {
    if (windgram) return Promise.resolve();
    loadingWindgram ??= (async () => {
      const [mod, css] = await Promise.allSettled([
        importWithStyles(() => import('@av/windgram'), 'windgram', ['guide', 'route-section']),
        importWithStyles(() => import('../../ui/key.css'), 'key-css')
      ]);
      if (mod.status === 'rejected') throw mod.reason;
      if (css.status === 'rejected') throw css.reason;
      windgram = mod.value;
    })().finally(() => { loadingWindgram = null; });
    return loadingWindgram;
  }

  /** Draws the latest progress into the Windgram once the chunk is in; the card's values never wait for it. */
  function renderWindgram(): void {
    if (!progress || progress.context !== series.current || !windgram) return;
    const { context, payload, totalFrames, loading } = progress;
    const host = body();
    if (!host) return;
    lastRendered = progress;
    watchPrevious();
    shownPrevious = previousAt(context);
    const siteTerrain = shownSiteTerrain(context, payload);
    const windgramInput = siteTerrain === payload.siteTerrain ? payload : { ...payload, siteTerrain };
    const frame = series.frameId, mapFrame = options.getDisplayedFrame(), mapOffset = options.getMapOffset();
    const currentUnits = options.getUnits(), theme = options.getTheme?.() ?? 'paper';
    updatePointSeries = windgram.renderPointWindgram(host, windgramInput, context.build, {
      point: context.point,
      frameId: frame,
      mapFrameId: mapFrame,
      mapOffsetMinutes: mapOffset,
      unitSystem: currentUnits,
      theme: options.getTheme?.(),
      timeZone: activeTimeZone,
      launch: options.getLaunch?.(),
      groundAlong: (points, signal, maxTiles) => import('../route/route-ground').then(ground => ground.groundAlong(points, signal, maxTiles)),
      airspace: options.getAirspace?.(),
      totalFrames,
      previous: shownPrevious,
      loading,
      viewMode: options.getViewMode?.(),
      onViewModeChange: options.onViewModeChange,
      onPanelViewChange: options.onPanelViewChange,
      onRequestFullHorizon: options.onRequestFullHorizon,
      onVisibleDaysChange: days => { visibleDays = days; if (expanded()) options.onVisibleDaysChange?.(days); },
      compare: options.compare,
      barHost: options.barHost?.() ?? undefined,
      importModule: importWithStyles,
      onFrame(id) {
        if (options.getBuild() !== context.build || !options.ensureLive() || !series.selectFrame(context, id)) return;
        options.selectFrameById(id);
        updateSelection();
        options.publish.changed();
      }
    });
    selection = { update: updatePointSeries, frame, units: currentUnits, mapFrame, mapOffset, theme };
    host.tabIndex = 0;
    options.publish.changed();
  }

  /** Renders the Windgram at idle, one render at a time; a newer point replaces a queued one. */
  function preload(): void {
    if (cancelPreload || windgram && lastRendered === progress) return;
    cancelPreload = (options.idle ?? whenIdle)(() => {
      cancelPreload = null;
      void loadWindgram().then(renderWindgram, () => { /* Expanding retries the import. */ });
    });
  }

  function showPoint(context: PointSeriesContext, payload: PointSeries, totalFrames: number, loading: boolean): void {
    progress = { context, payload, totalFrames, loading };
    if (!loading) maybeLoadDem(context, payload);
    publishSiteElevation(context, payload);
    publishCard();
    if (windgram && expanded()) renderWindgram();
    // Each chunk would redraw a hidden Windgram; the idle render waits for the whole series.
    else if (!loading) preload();
    options.publish.busy(loading);
    if (!loading) setStatus();
    options.publish.changed();
  }

  async function expand(): Promise<void> {
    cancelPreload?.(); cancelPreload = null;
    options.onVisibleDaysChange?.(visibleDays);
    try { await loadWindgram(); } catch { setStatus('Windgram unavailable: try again'); return; }
    if (lastRendered !== progress) renderWindgram();
    else updateSelection();
  }

  function collapse(): void {
    // The card never shows an outlook hour: it returns to the map's hour.
    const context = series.current, frame = series.frameId;
    if (context && frame && !renderedFrames(context.build.manifest).some(({ id }) => id === frame)) { series.followMapFrame(options.getSelectedFrame()); updateSelection(); }
    options.onVisibleDaysChange?.(null);
  }

  function suspend(): void {
    series.close();
    resetDem();
    if (body()) windgram?.disposePointWindgram(body()!);
    body()?.replaceChildren();
    options.onVisibleDaysChange?.(null);
    activeTimeZone = undefined;
    cancelPreload?.(); cancelPreload = null;
    updatePointSeries = selection = lastRendered = progress = visibleDays = null;
  }

  function close(): void {
    suspend();
    options.publish.busy(false);
    setStatus('');
    options.publish.wind('');
    options.publish.card?.(NO_CARD);
    options.publish.close();
  }

  async function loadRange(): Promise<void> {
    const context = series.current;
    if (!context || options.getBuild() !== context.build || !options.ensureLive()) return;
    await series.load(options.getHorizon(), options.getSelectedFrame(), {
      canRender: () => options.getBuild() === context.build && options.ensureLive(),
      prepare: windgram || !expanded() ? undefined : loadWindgram,
      onLoading() { options.publish.busy(true); setStatus('Loading forecast…'); options.publish.changed(); },
      onProgress(payload, totalFrames, loading) { showPoint(context, payload, totalFrames, loading); },
      onError(detail) {
        if (progress) progress = { ...progress, loading: false };
        if (expanded()) updatePointSeries?.(series.frameId, options.getUnits(), options.getDisplayedFrame(), false);
        else lastRendered = null;
        options.publish.busy(false);
        setStatus(progress ? detail : `Forecast unavailable. ${detail}`);
        if (!progress) options.publish.card?.({ ...NO_CARD, failed: true });
      }
    });
  }

  async function open(point: GeoPoint): Promise<void> {
    const build = options.getBuild();
    if (!build || !options.ensureLive()) return;
    resetDem();
    activeTimeZone = resolveSiteTimeZone(point.lat, point.lon).timeZone;
    series.open(build, point);
    options.publish.open(point);
    setStatus('');
    if (body()) { windgram?.disposePointWindgram(body()!); body()!.replaceChildren(); }
    cancelPreload?.(); cancelPreload = null;
    updatePointSeries = selection = lastRendered = progress = visibleDays = null;
    options.onVisibleDaysChange?.(null);
    options.publish.card?.(NO_CARD);
    await loadRange();
  }

  /** Redraws the card and the Windgram after a view input (airspace, launch height, comparison) changed. */
  function syncViewMode(): void {
    publishCard();
    if (!lastRendered || !series.current || lastRendered.context !== series.current) return;
    if (!expanded()) { lastRendered = null; return; }
    renderWindgram();
  }

  function updateSelection(): void {
    publishCard();
    if (!updatePointSeries || !expanded()) return;
    const frame = series.frameId, mapFrame = options.getDisplayedFrame();
    const theme = options.getTheme?.() ?? 'paper';
    const currentUnits = options.getUnits();
    if (selection?.update === updatePointSeries && selection.frame === frame && sameDisplayUnits(selection.units, currentUnits) && selection.mapFrame === mapFrame && selection.mapOffset === options.getMapOffset() && selection.theme === theme) return;
    selection = { update: updatePointSeries, frame, units: currentUnits, mapFrame, mapOffset: options.getMapOffset(), theme };
    updatePointSeries(frame, currentUnits, mapFrame, undefined, options.getMapOffset(), theme);
  }

  return {
    open, close, suspend, loadRange, expand, collapse, syncViewMode, syncAloft, updateSelection,
    followMapFrame(frameId) { series.followMapFrame(frameId); updateSelection(); },
    async showFrame(id) {
      if (!series.current) return;
      series.focus(id);
      if (options.getHorizon() !== 'forecast') await options.onRequestFullHorizon?.();
      updateSelection();
      options.publish.changed();
    },
    formatWindTime(validMs) { return series.current ? formatSitePlaceTime(validMs, series.current.point, 'stamp', activeTimeZone) : '—'; },
    renderBuildDetails(container, build) { renderBuildDetails(container, build, series.current?.point, activeTimeZone); },
    get current() { return series.current; },
    get pending() { return series.pending; },
    get frameId() { return series.frameId; },
    get outside() {
      return isOutsideDomain(progress?.payload);
    },
    dispose() {
      disposed = true;
      resetDem();
      stopPrevious?.();
      series.close();
      if (body()) windgram?.disposePointWindgram(body()!);
      options.onVisibleDaysChange?.(null);
      activeTimeZone = undefined;
      cancelPreload?.(); cancelPreload = null;
      updatePointSeries = selection = lastRendered = progress = visibleDays = null;
    }
  };
}
