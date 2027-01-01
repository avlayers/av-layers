// Point popup controller: frame selection, 1-day / 3-day views, day stepping, and the mounted chart lifecycle.

import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames } from '@av/contracts/publication';
import {
  formatMapLiftCell,
  formatPlaceTime,
  outsideCoverageLabel,
  pointMapLift,
  samePoint,
  type GeoPoint,
  type PinnedBuild,
  type PointFrame,
  unitsKey,
  type DisplayUnits,
} from '@av/client';
import { timeZoneOffsetMinutesAt } from '@av/client/timezone';
import { localDateKey } from './internal-meteo.ts';
import { pickRepresentativeFrameInDay, type DayHour } from './point-calendar.ts';
import { nextBoundaryFrame, preparePointData, type PointWindgramInput, type PreviousRunStars } from './point-data.ts';
import { buildPointPanel } from './point-panel-dom.ts';
import {
  DEFAULT_MULTI_DAY_SPAN,
  DEFAULT_POINT_VIEW_MODE,
  resolveInitialWindowStartKey,
  resolveStitchedDayWindow,
  type PointViewMode,
} from './point-view-mode.ts';
import type { WindgramTheme } from './windgram-theme.ts';
import { soundingKeyMarkup, windgramKeyMarkup } from './windgram-key.ts';
import { daylightForDate, windgramClock } from './windgram-time-axis.ts';
import { createPointCharts, windgramHeight, type PointGround } from './point-charts.ts';
import type { Meteogram } from './meteogram.ts';

/** Point and map valid-time label shown when the chart hour differs from the map hour. */
function formatSplitClocks(
  model: string,
  isUtcFallback: boolean,
  pointValidTime: string | null,
  pointOffsetMinutes: number,
  mapValidTime: string | null,
  mapOffsetMinutes: number,
): string {
  if (!pointValidTime) return 'Point time unavailable';
  const stamp = (iso: string, offset: number) => formatPlaceTime(Date.parse(iso), offset, 'local') + (isUtcFallback && offset === 0 ? ' UTC' : '');
  const point = stamp(pointValidTime, pointOffsetMinutes);
  if (pointValidTime === mapValidTime && pointOffsetMinutes === mapOffsetMinutes) return point;
  return `${model}Point ${point} · Map ${mapValidTime ? stamp(mapValidTime, mapOffsetMinutes) : '—'}`;
}

/** The Models view: the host page fills `host` with a comparison of the given local days at the point. */
export interface PointCompareView {
  /** Whether the view was left open; a new panel for the point opens on it. */
  isOpen(): boolean;
  /** Shows the comparison of `days` (YYYY-MM-DD in `timeZone`) in `host`; called again whenever they or the host change. */
  show(host: HTMLElement, days: readonly string[], timeZone: string): void;
  /** The pilot picked another view. */
  close(): void;
}

export type PointPanelView = 'windgram' | 'sounding' | 'meteogram' | 'models';

interface PointWindgramOptions extends PointGround {
  readonly point: GeoPoint;
  readonly frameId: string | null;
  readonly mapFrameId?: string | null;
  readonly unitSystem: DisplayUnits;
  readonly theme?: WindgramTheme;
  readonly timeZone?: string;
  readonly totalFrames?: number;
  /** The previous run's stars at the point: outlook banners show what changed. */
  readonly previous?: PreviousRunStars | null;
  readonly loading?: boolean;
  readonly mapOffsetMinutes?: number;
  readonly viewMode?: PointViewMode;
  readonly onViewModeChange?: (mode: PointViewMode) => void;
  readonly onPanelViewChange?: (view: PointPanelView) => void;
  readonly onRequestFullHorizon?: () => void;
  readonly onVisibleDaysChange?: (days: readonly string[] | null) => void;
  /** Adds the Models view to the bar. */
  readonly compare?: PointCompareView;
  /** Holds the bar (Models, views, key) in place of the card; read when the panel mounts, emptied when it goes. */
  readonly barHost?: HTMLElement;
  /** Optional lazy-import wrapper so host stylesheet retry covers the Meteogram's chunk. */
  readonly importModule?: <T>(load: () => Promise<T>, scope: string) => Promise<T>;
  onFrame(id: string): void;
}

type Update = (frameId: string | null, units?: DisplayUnits, mapFrameId?: string | null, loading?: boolean, mapOffsetMinutes?: number, theme?: WindgramTheme) => void;

interface PointWindgramState {
  readonly section: HTMLElement;
  readonly build: PinnedBuild;
  readonly point: GeoPoint;
  readonly update: Update;
  showPanel(view: PointPanelView): boolean;
  refresh(input: PointWindgramInput, options: PointWindgramOptions): void;
  dispose(): void;
}

const states = new WeakMap<HTMLElement, PointWindgramState>();
let nextPanelId = 0;

function createPointWindgram(
  container: HTMLElement,
  input: PointWindgramInput,
  build: PinnedBuild,
  options: PointWindgramOptions,
): PointWindgramState {
  const owner = container.ownerDocument;
  const browser = owner.defaultView;
  const model = MODEL_OPTIONS.find(item => item.modelId === build.manifest.model)?.label;
  const { site, manifestCalendar, daylightKeys, supportsMultiDay, mapFrames, liftLayers, isSettled, selection, derive } =
    preparePointData(build, input, options);
  let data = derive(input, options);

  const idPrefix = `av-point-windgram-${++nextPanelId}`;
  const {
    section, time, liftSummary, profileStatus, incomplete, chartHost, compareHost, srReadout, bar,
    compareBtn, keyPop, keySummary, keyCard, windgramBtn, sounding: soundingDom, meteogram: meteogramDom,
  } = buildPointPanel(owner, container, idPrefix, supportsMultiDay, options.compare !== undefined, options.barHost);
  const barHost = options.barHost;

  const resolvePointOffsetMinutes = (validIso?: string | null): number => {
    const ms = validIso ? Date.parse(validIso) : NaN;
    return Number.isFinite(ms) ? timeZoneOffsetMinutesAt(ms, site.timeZone) : 0;
  };

  let units: DisplayUnits = options.unitSystem;
  let theme: WindgramTheme = options.theme ?? 'paper';
  let explicitMapOffset = options.mapOffsetMinutes;
  let loading = options.loading ?? false;
  let selectedFrameId = options.frameId;
  let mapFrameId = options.mapFrameId === undefined ? options.frameId : options.mapFrameId;
  const todayLocalKey = localDateKey(new Date().toISOString(), site.timeZone);
  const initialWindowStartKey = resolveInitialWindowStartKey(manifestCalendar.dayKeys, todayLocalKey);
  let viewMode: PointViewMode = supportsMultiDay ? (options.viewMode ?? DEFAULT_POINT_VIEW_MODE) : '1d';
  // The day view last handed in, so a new one picked elsewhere leaves the Models view.
  let passedMode = options.viewMode;
  // Models shows the 3-day window whatever day view is kept underneath it.
  const activeMode = (): PointViewMode => panelView === 'models' && supportsMultiDay ? '3d' : viewMode;
  let windowAnchorKey: string | null = initialWindowStartKey;
  // The window opens on today, unless the hour handed in is an outlook hour (a day picked past the map on the Clock).
  let keepWindowAnchor = options.frameId === null || renderedFrames(build.manifest).some(frame => frame.id === options.frameId);
  let onFrame = options.onFrame;
  let onViewModeChange = options.onViewModeChange;
  let onRequestFullHorizon = options.onRequestFullHorizon;
  let onVisibleDaysChange = options.onVisibleDaysChange;
  let compare = options.compare;
  let ground: PointGround = options;
  // The Models view stands in for the chart over the same days the 3-Day view would show.
  let panelView: PointPanelView = compare?.isOpen() ? 'models' : 'windgram';
  let lastPanelView: PointPanelView | null = null;
  let canSound = false;
  let meteogramModule: Promise<Pick<typeof import('./meteogram.ts'), 'renderMeteogram' | 'meteogramKeyMarkup'>> | null = null;
  let meteogramHeight = 0;
  let meteogram: { drawn: Meteogram; key: string; hours: readonly DayHour[]; frames: readonly (PointFrame | undefined)[] } | null = null, meteogramWidth = 0;
  let soundingWidth = 0;
  let chartHeightPx = 0;
  let lastPublishedDaysKey = '';
  let keySignature = '';
  let activeWidth = 0, activeFit = false;
  let activeHeight = 0, activeRoom: number | undefined;
  let isChartDrawn = false;
  let renderEpoch = 0;
  let disposed = false;

  const publishVisibleDays = (days: readonly string[] | null) => {
    const key = days ? days.join(',') : '';
    if (key === lastPublishedDaysKey) return;
    lastPublishedDaysKey = key;
    onVisibleDaysChange?.(days);
  };

  const pixels = (cap: string | undefined) => {
    const px = cap?.endsWith('px') ? Number(cap.slice(0, -2)) : NaN;
    return Number.isFinite(px) ? Math.floor(px) : undefined;
  };
  const chartHeight = () => pixels(browser?.getComputedStyle(chartHost).maxHeight);
  /** The width the chart may take: a fitted host's cap, else its own width. */
  const chartWidth = (fit: boolean) =>
    (fit ? pixels(browser?.getComputedStyle(chartHost).maxWidth) : undefined) ?? (chartHost.clientWidth > 0 ? chartHost.clientWidth : 420);

  const currentPointValidTime = () => selection.frame(data, selectedFrameId)?.validTime ?? null;
  const selectDay = (dayKey: string) => {
    if (disposed) return;
    const { partial, hours } = selection.dayHours(data, dayKey);
    if (!hours?.length) return;
    if (partial) onRequestFullHorizon?.();
    if (disposed) return;
    const id = pickRepresentativeFrameInDay(hours, currentPointValidTime(), site.timeZone);
    if (id && id !== selectedFrameId) onFrame(id);
  };

  const step = (delta: -1 | 1) => {
    if (disposed || !data.frames.length) return;
    const id = selection.step(data, selectedFrameId, delta);
    if (id && id !== selectedFrameId) onFrame(id);
  };

  const switchMode = (nextMode: PointViewMode, focusDayKey?: string) => {
    if (disposed || !supportsMultiDay) return;
    const modeChanged = viewMode !== nextMode;
    viewMode = nextMode;
    keepWindowAnchor = false;
    const epochBefore = renderEpoch;
    if (focusDayKey) selectDay(focusDayKey);
    if (!modeChanged && !focusDayKey) return;
    if (modeChanged) {
      if (nextMode === '3d' && data.dayKeys.length < manifestCalendar.dayKeys.length && !onViewModeChange) {
        onRequestFullHorizon?.();
      }
      onViewModeChange?.(nextMode);
    }
    if (renderEpoch === epochBefore) {
      update(selectedFrameId, units, mapFrameId, loading, explicitMapOffset);
    }
  };

  const showPanel = (view: PointPanelView): boolean => {
    if (disposed || (view === 'models' && !compare)) return false;
    if ((view === 'sounding' && !canSound) || (view === 'meteogram' && !lastPanelView)) return false;
    if (panelView === view) return true;
    const previous = panelView;
    panelView = view;
    if (previous === 'models') compare?.close();
    // Models reads the 3-day window without changing the day view the pilot keeps.
    if (view === 'models' && supportsMultiDay && data.dayKeys.length < manifestCalendar.dayKeys.length) onRequestFullHorizon?.();
    update(selectedFrameId, units, mapFrameId, loading, explicitMapOffset);
    return true;
  };
  windgramBtn.addEventListener('click', () => showPanel('windgram'));
  soundingDom.button.addEventListener('click', () => showPanel('sounding'));
  meteogramDom.button.addEventListener('click', () => showPanel('meteogram'));
  soundingDom.prev.addEventListener('click', () => step(-1));
  soundingDom.next.addEventListener('click', () => step(1));
  compareBtn.addEventListener('click', () => showPanel(panelView === 'models' ? 'windgram' : 'models'));

  const charts = createPointCharts(
    { windgram: chartHost, sounding: soundingDom.chart, status: srReadout }, build, options.point, site.timeZone, isSettled,
    {
      onFrame: id => { if (id !== selectedFrameId) onFrame(id); },
      step,
      openDay: dateKey => switchMode('1d', dateKey),
      showDays: () => switchMode('3d'),
    },
  );

  const update: Update = (frameId, nextUnits = units, nextMapFrameId = mapFrameId, nextLoading = loading, nextMapOffset = explicitMapOffset, nextTheme = theme) => {
    if (disposed) return;
    renderEpoch += 1;
    const timeZone = data.forecast.site.timeZone;
    units = nextUnits;
    theme = nextTheme;
    if (typeof nextMapOffset === 'number') explicitMapOffset = nextMapOffset;
    loading = nextLoading;
    if (selectedFrameId !== null && frameId !== selectedFrameId) keepWindowAnchor = false;
    selectedFrameId = frameId;
    mapFrameId = nextMapFrameId;
    incomplete.hidden = !data.partial || loading;

    const loadedFrame = frameId === null ? undefined : data.loaded.get(frameId);
    const pointFrame = selection.frame(data, frameId);
    const mapFrame = mapFrameId === null ? undefined : selection.byId.get(mapFrameId);
    const pointOffset = resolvePointOffsetMinutes(pointFrame?.validTime);
    const resolvedMapOffset = explicitMapOffset ?? resolvePointOffsetMinutes(mapFrame?.validTime);
    time.textContent = formatSplitClocks(
      model ? `${model} · ` : '',
      Boolean(site.isUtcFallback),
      pointFrame?.validTime ?? null,
      pointOffset,
      mapFrame?.validTime ?? null,
      resolvedMapOffset,
    );
    time.hidden = !pointFrame || pointFrame.id === mapFrameId;
    time.toggleAttribute('data-split-time', !!pointFrame && !!mapFrame && pointFrame.id !== mapFrameId);

    const outside = loadedFrame !== undefined && Object.values(loadedFrame.layers).length > 0 && Object.values(loadedFrame.layers).every(layer => layer.status === 'outside-domain');
    const pendingLift = loading && frameId !== null && mapFrames.has(frameId) && liftLayers.some(layer => !loadedFrame?.layers[layer]);
    const lift = pointMapLift(loadedFrame, build);
    liftSummary.textContent = outside ? outsideCoverageLabel(build.manifest.model)
      : pendingLift ? 'Loading map lift…'
      : `MSL ${formatMapLiftCell(lift.msl, units)} · AGL ${formatMapLiftCell(lift.agl, units)}`;
    const hasProfile = loadedFrame?.profile?.status === 'valid' && loadedFrame.profile.levels.length > 0;
    profileStatus.hidden = hasProfile || outside;
    profileStatus.textContent = loading && !loadedFrame?.profile ? 'Loading profile…' : 'No profile';

    const selectedValidAt = pointFrame?.validTime ?? null;
    const selectedDay = selectedValidAt ? localDateKey(selectedValidAt, timeZone) : undefined;
    // A day picked on the map that the loaded series lacks (or only holds partially across the map cutoff): load the rest.
    if (!loading && selection.needsHorizon(data, frameId, selectedDay)) {
      // After this update returns, so the host's own end-of-load status doesn't overwrite the new load's.
      queueMicrotask(() => { if (!disposed) onRequestFullHorizon?.(); });
    }
    const targetDayKey = selectedDay && data.days.has(selectedDay) ? selectedDay : data.days.keys().next().value;
    const dayHours = targetDayKey === undefined ? undefined : data.days.get(targetDayKey);
    const showChart = dayHours !== undefined && (data.hasSounding || (!loading && data.hasValues));
    const showCompare = showChart && panelView === 'models';
    const showSounding = showChart && panelView === 'sounding';
    const showMeteogram = showChart && panelView === 'meteogram';
    // A fitted chart stays under the Models view (windgram-panel.css), so its shape still sizes the card.
    const wasFit = activeFit, fit = activeFit = chartHost.closest('[data-wg-fit]') !== null;
    // Keep the card chart's height so the card does not jump between views; a fitted or just-unfitted chart is another size.
    if ((showCompare || showSounding || showMeteogram) && !chartHost.hidden && !fit && !wasFit) {
      const h = chartHost.offsetHeight;
      if (h > 0) chartHeightPx = h;
    }
    bar.hidden = !showChart;
    chartHost.hidden = !showChart || ((showCompare || showSounding || showMeteogram) && !fit);
    chartHost.inert = showCompare || showSounding || showMeteogram;
    compareHost.hidden = !showCompare;
    keyPop.hidden = showCompare;
    if (showCompare) keyPop.open = false;
    soundingDom.host.hidden = !showSounding;
    meteogramDom.host.hidden = !showMeteogram;
    liftSummary.hidden = showChart || (!outside && liftLayers.length === 0);
    if (!showChart || targetDayKey === undefined) {
      lastPanelView = null;
      canSound = false;
      publishVisibleDays(null);
      return;
    }

    const southernHemisphere = options.point.lat < 0;
    const nextKeySig = `${unitsKey(units)}|${theme}|${southernHemisphere ? 'S' : 'N'}|${showSounding ? 'sounding' : showMeteogram ? 'meteogram' : 'windgram'}`;
    windgramBtn.ariaPressed = String(!showSounding && !showMeteogram && !showCompare);
    soundingDom.button.ariaPressed = String(showSounding);
    meteogramDom.button.ariaPressed = String(showMeteogram);
    canSound = showSounding || hasLevels(dayHours);
    soundingDom.button.disabled = !canSound;

    const effectiveMode: PointViewMode = supportsMultiDay && activeMode() === '3d' && data.daylightDayCount > 1 ? '3d' : '1d';
    compareBtn.ariaPressed = String(showCompare);
    if (panelView !== lastPanelView) {
      lastPanelView = panelView;
      options.onPanelViewChange?.(panelView);
    }
    const showComparison = (days: readonly string[]) => {
      profileStatus.hidden = true;
      // A panel that opened on Models has no drawn height yet: the cap stands in.
      const keptPx = fit ? 0 : chartHeightPx || chartHeight() || 0;
      if (compareHost.style) compareHost.style.minHeight = keptPx > 0 ? `${keptPx}px` : '';
      compare!.show(compareHost, days, timeZone);
    };

    let days: readonly string[] = [targetDayKey];
    if (effectiveMode === '3d') {
      // The window spans forecast days (daylightDayKeys): a run's night or early-morning tail adds no near-empty panel.
      // The Meteogram shows the same days, so it leaves that tail out too, matching the timeline's highlight.
      // An anchor on a dropped day moves to the next day kept.
      const lit = new Set(daylightKeys(data)), keys = data.dayKeys.filter(key => lit.has(key) || key === targetDayKey);
      days = resolveStitchedDayWindow(keys, {
        focusDayKey: targetDayKey,
        anchorStartKey: windowAnchorKey === null ? null : keys.find(key => key >= windowAnchorKey!) ?? windowAnchorKey,
        keepAnchor: keepWindowAnchor,
      }).windowDays;
      if (!keepWindowAnchor || (windowAnchorKey !== null && data.dayKeys.includes(windowAnchorKey))) windowAnchorKey = days[0] ?? null;
    }
    publishVisibleDays(days);
    charts.update({ ...ground, data, loading, units, theme, days, selected: selectedValidAt });

    const room = chartHeight(), width = chartWidth(fit);
    const height = fit && room !== undefined ? room : windgramHeight(width, room);
    if (showCompare) showComparison(days);
    else if (showMeteogram) {
      profileStatus.hidden = true;
      const keptPx = fit ? 0 : chartHeightPx || room || 0;
      meteogramDom.host.style.minHeight = keptPx > 0 ? `${keptPx}px` : '';
      drawMeteogram(days, selectedValidAt, fit ? undefined : keptPx, southernHemisphere, nextKeySig);
    } else if (showSounding) {
      const keptPx = fit ? 0 : chartHeightPx || room || 0;
      soundingDom.host.style.minHeight = keptPx > 0 ? `${keptPx}px` : '';
      drawSounding(selectedValidAt, keptPx);
    } else time.hidden = !pointFrame || (pointFrame.id === mapFrameId && charts.isSelectedDrawn());
    // Under another view a fitted chart only has to keep sizing the card.
    const isKept = chartHost.inert && (!fit || (wasFit && isChartDrawn && width === activeWidth && height === activeHeight));
    activeWidth = width;
    activeHeight = height;
    activeRoom = room;
    if (!isKept) { charts.windgram(width, height); isChartDrawn = true; }
    if (!showCompare && !showMeteogram && keySignature !== nextKeySig) {
      keyCard.innerHTML = showSounding ? soundingKeyMarkup(units, theme) : windgramKeyMarkup(units, theme, southernHemisphere);
      keySummary.ariaLabel = `${showSounding ? 'Sounding' : 'Windgram'} key`;
      keySignature = nextKeySig;
    }
  };

  const hasLevels = (hours: readonly DayHour[]) => hours.some(({ id }) => (data.loaded.get(id)?.profile?.levels.length ?? 0) > 0);

  const loadModule = <T,>(load: () => Promise<T>, scope: string): Promise<T> =>
    options.importModule ? options.importModule(load, scope) : load();

  /** Draws the Sounding of the selected hour below its row of buttons. */
  const drawSounding = (selectedValidAt: string | null, keptPx: number) => {
    soundingDom.hour.textContent = selectedValidAt ? windgramClock(site.timeZone).weekdayTime(selectedValidAt) : '';
    soundingWidth = soundingDom.host.clientWidth;
    const height = (keptPx || soundingDom.host.clientHeight || 320) - soundingDom.head.offsetHeight - 4;
    charts.sounding(Math.max(240, Math.floor(soundingWidth || chartWidth(false))), Math.max(200, Math.floor(height)));
  };

  /** Draws the Meteogram over the day view's days once its module has loaded; the cursor rests on the selected hour. */
  const drawMeteogram = (dayKeys: readonly string[], selectedValidAt: string | null, keptPx: number | undefined, southernHemisphere: boolean, keySig: string) => {
    const epoch = renderEpoch;
    meteogramModule ??= loadModule(() => import('./meteogram.ts'), 'meteogram').then(({ renderMeteogram, meteogramKeyMarkup }) => ({ renderMeteogram, meteogramKeyMarkup }));
    meteogramModule.then(module => {
      if (disposed || epoch !== renderEpoch || panelView !== 'meteogram') return;
      const timeZone = data.forecast.site.timeZone;
      const width = Math.floor(meteogramDom.host.clientWidth || chartWidth(false));
      const height = Math.max(180, Math.floor(keptPx || meteogramDom.host.clientHeight || 320));
      const span = dayKeys.map(key => ({ key, hours: manifestCalendar.days.get(key) ?? data.days.get(key) ?? [] })), hours = span.flatMap(day => day.hours);
      const frames = hours.map(hour => data.loaded.get(hour.id));
      const pending = loading && frames.includes(undefined);
      const cachedFrames = [...frames, nextBoundaryFrame(data, dayKeys)];
      const key = `${span.map(day => day.key).join(',')}|${hours.length}|${width}|${height}|${unitsKey(units)}|${theme}|${data.siteTerrainKey}|${pending}|${ground.launch?.altitude}`;
      if (meteogram?.key !== key || meteogram.frames.length !== cachedFrames.length || meteogram.frames.some((frame, i) => frame !== cachedFrames[i])) {
        const drawn = module.renderMeteogram({
          hours: data.forecast.hours,
          loading: pending,
          axis: hours.map(hour => hour.validAt),
          days: span.map(day => ({ key: day.key, daylight: daylightForDate(data.forecast, day.key, timeZone) })),
          timeZone, width, height, system: units, theme, southernHemisphere,
          frame: validAt => data.loaded.get(data.frameIdByValidTime.get(validAt) ?? ''), build,
          idPrefix,
          capeFactor: data.forecast.semantics.capeFactor,
          siteM: ground.launch?.altitude ?? null,
        });
        meteogramDom.host.innerHTML = drawn.svg;
        const drawnHours = new Set(drawn.hours);
        meteogram = { drawn, key, hours: hours.filter(hour => drawnHours.has(hour.validAt)), frames: cachedFrames };
      }
      meteogramWidth = meteogramDom.host.clientWidth;
      meteogramHeight = meteogramDom.host.clientHeight;
      showMeteogramCursor(selectedValidAt);
      if (selectedValidAt) srReadout.textContent = meteogram.drawn.readout(selectedValidAt);
      if (keySignature !== keySig) {
        keyCard.innerHTML = module.meteogramKeyMarkup(data.forecast.semantics, units, southernHemisphere, theme);
        keySummary.ariaLabel = 'Meteogram key';
        keySignature = keySig;
      }
    }, () => {
      meteogramModule = null;
      if (panelView === 'meteogram') showPanel('windgram');
    });
  };
  /** Draws the cursor at the hour; an hour without a map frame draws it hollow. */
  const showMeteogramCursor = (validAt: string | null) => {
    const layer = meteogramDom.host.querySelector('[data-mg-cursor]');
    if (!layer || !meteogram) return;
    const id = validAt === null ? undefined : data.frameIdByValidTime.get(validAt);
    layer.innerHTML = meteogram.drawn.cursor(validAt, id !== undefined && !mapFrames.has(id));
  };
  // The pointer moves the cursor; a click or tap picks the hour; a mouse leaving returns to the selected hour.
  const meteogramHourAt = (event: PointerEvent) => {
    const svg = meteogramDom.host.firstElementChild;
    if (!(svg instanceof SVGSVGElement) || !meteogram) return null;
    const box = svg.getBoundingClientRect(), scale = box.width > 0 ? svg.viewBox.baseVal.width / box.width : 1;
    return meteogram.drawn.hourAt((event.clientX - box.left) * scale);
  };
  meteogramDom.host.addEventListener('pointermove', event => { const at = meteogramHourAt(event); if (at) showMeteogramCursor(at); });
  // A finger lifting off returns the cursor too: a drag picks nothing.
  const restMeteogramCursor = () => showMeteogramCursor(currentPointValidTime());
  meteogramDom.host.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') restMeteogramCursor(); });
  meteogramDom.host.addEventListener('pointerup', event => { if (event.pointerType !== 'mouse') setTimeout(restMeteogramCursor, 0); });
  meteogramDom.host.addEventListener('pointercancel', restMeteogramCursor);
  meteogramDom.host.addEventListener('click', event => {
    const at = meteogramHourAt(event as PointerEvent), id = at === null ? undefined : meteogram?.hours.find(hour => hour.validAt === at)?.id;
    if (id && id !== selectedFrameId) onFrame(id);
  });
  // Arrows, Home and End step through every drawn hour, night included.
  meteogramDom.host.addEventListener('keydown', event => {
    const hours = meteogram?.hours;
    if (disposed || !hours?.length || event.altKey || event.ctrlKey || event.metaKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const id = selection.meteogram(data, selectedFrameId, hours, event.key);
    if (id && id !== selectedFrameId) onFrame(id);
  });

  const refresh = (nextInput: PointWindgramInput, nextOptions: PointWindgramOptions) => {
    data = derive(nextInput, nextOptions);
    onFrame = nextOptions.onFrame;
    onViewModeChange = nextOptions.onViewModeChange;
    onRequestFullHorizon = nextOptions.onRequestFullHorizon;
    onVisibleDaysChange = nextOptions.onVisibleDaysChange;
    compare = nextOptions.compare;
    ground = nextOptions;
    // The host closed the view, for example for a day view picked elsewhere.
    if (panelView === 'models' && !compare?.isOpen()) panelView = 'windgram';
    if (nextOptions.viewMode !== undefined && supportsMultiDay) {
      // Picking a day view elsewhere, such as with a keyboard shortcut, leaves the Models view.
      if (nextOptions.viewMode !== passedMode && panelView !== 'meteogram') {
        if (panelView === 'models') compare?.close();
        panelView = 'windgram';
      }
      viewMode = passedMode = nextOptions.viewMode;
    }
    if (typeof nextOptions.mapOffsetMinutes === 'number') explicitMapOffset = nextOptions.mapOffsetMinutes;
    if (nextOptions.theme) theme = nextOptions.theme;
    update(nextOptions.frameId, nextOptions.unitSystem, nextOptions.mapFrameId, nextOptions.loading, explicitMapOffset, theme);
  };

  if (activeMode() === '3d' && data.dayKeys.length < Math.min(DEFAULT_MULTI_DAY_SPAN, manifestCalendar.dayKeys.length)) {
    onRequestFullHorizon?.();
  }
  update(selectedFrameId, units, mapFrameId, loading);

  const resize = () => {
    if (disposed || container.children[0] !== section) return;
    const fit = chartHost.closest('[data-wg-fit]') !== null;
    if (panelView === 'sounding' && !soundingDom.host.hidden && soundingDom.host.clientWidth > 0 && soundingDom.host.clientWidth !== soundingWidth) { update(selectedFrameId, units, mapFrameId, loading); return; }
    if (panelView === 'meteogram' && !meteogramDom.host.hidden && meteogramDom.host.clientWidth > 0
      && (meteogramDom.host.clientWidth !== meteogramWidth || (fit && meteogramDom.host.clientHeight !== meteogramHeight))) { update(selectedFrameId, units, mapFrameId, loading); return; }
    if (fit !== activeFit || (!chartHost.hidden && chartHost.clientWidth > 0 && (chartWidth(fit) !== activeWidth || chartHeight() !== activeRoom))) update(selectedFrameId, units, mapFrameId, loading);
  };
  browser?.addEventListener('resize', resize);
  const observer = browser?.ResizeObserver ? new browser.ResizeObserver(resize) : null;
  observer?.observe(chartHost);
  observer?.observe(soundingDom.host);
  observer?.observe(meteogramDom.host);

  const state: PointWindgramState = {
    section,
    build,
    point: options.point,
    update,
    showPanel,
    refresh,
    dispose() {
      if (disposed) return;
      disposed = true;
      meteogram = null;
      publishVisibleDays(null);
      keyPop.open = false;
      if (barHost && bar.parentNode === barHost) bar.remove();
      browser?.removeEventListener('resize', resize);
      observer?.disconnect();
      charts.dispose();
    },
  };
  return state;
}

export function renderPointWindgram(
  container: HTMLElement,
  input: PointWindgramInput,
  build: PinnedBuild,
  options: PointWindgramOptions,
): Update {
  const existing = states.get(container);
  if (existing && existing.build === build && samePoint(existing.point, options.point) && container.children[0] === existing.section) {
    existing.refresh(input, options);
    return existing.update;
  }
  disposePointWindgram(container);
  const state = createPointWindgram(container, input, build, options);
  states.set(container, state);
  return state.update;
}

/** Selects the view. Returns false for an unavailable view and undefined before the panel mounts. */
export function showPointPanel(container: HTMLElement, view: PointPanelView): boolean | undefined {
  return states.get(container)?.showPanel(view);
}

export function disposePointWindgram(container: HTMLElement): void {
  states.get(container)?.dispose();
  states.delete(container);
}
