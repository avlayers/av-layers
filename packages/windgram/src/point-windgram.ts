// Point popup controller: frame selection, 1-day / 3-day views, day stepping, and the mounted chart lifecycle.

import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames } from '@av/contracts/publication';
import {
  formatMapLiftCell,
  formatPlaceTime,
  hasNativeProfiles,
  outsideCoverageLabel,
  pointLiftExpectation,
  pointMapLift,
  samePoint,
  type GeoPoint,
  type PinnedBuild,
  type PointFrame,
  unitsKey,
  type DisplayUnits,
} from '@av/client';
import { timeZoneOffsetMinutesAt } from '@av/client/timezone';
import { createPointForecast } from './from-av-profile.ts';
import { localDateKey } from './internal-meteo.ts';
import './styles/windgram-panel.css';
import {
  daylightDayKeys,
  groupFrames,
  navigableDayHours,
  pickRepresentativeFrameInDay,
  type Calendar,
  type DayHour,
} from './point-calendar.ts';
import { createPointDataSource, type PointWindgramInput, type PreviousRunStars } from './point-data.ts';
import { buildPointPanel } from './point-panel-dom.ts';
import {
  DEFAULT_MULTI_DAY_SPAN,
  DEFAULT_POINT_VIEW_MODE,
  resolveInitialWindowStartKey,
  resolveStitchedDayWindow,
  type PointViewMode,
} from './point-view-mode.ts';
import { renderPointSeries } from './scalar-point.ts';
import { findVisibleChartHourIndex, mountWindgram, type WindgramMount } from './windgram-dom.ts';
import type { WindgramTheme } from './windgram-theme.ts';
import { renderWindgramKey, windgramKeyMarks } from './windgram-key.ts';
import { formatHourReadout } from './windgram-readout.ts';
import { buildStitchedWindgramView } from './windgram-stitched.ts';
import { naturalWidthForHeight } from './windgram-presentation.ts';
import { buildWindgramView, type WindgramView } from './windgram-view.ts';
import { daylightForDate, formatWindgramClock } from './windgram-time-axis.ts';
import type { PublishedForecastHour } from './internal-meteo.ts';
import { elementFactory, heightSwitch } from './panel-dom.ts';
import type { Meteogram } from './meteogram.ts';
import type { SoundingReading } from './sounding.ts';
import type { ChartAirspace } from './airspace-limit.ts';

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

const soundingFormatters = new Map<string, { readonly weekday: Intl.DateTimeFormat; readonly clock: Intl.DateTimeFormat }>();

/** The Sounding's hour, such as `Sat 14:00`, in the site's time zone. */
function soundingHourLabel(validAt: string, timeZone: string): string {
  let fmt = soundingFormatters.get(timeZone);
  if (!fmt) {
    fmt = {
      weekday: new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }),
      clock: new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hourCycle: 'h23' }),
    };
    if (soundingFormatters.size >= 64) soundingFormatters.clear();
    soundingFormatters.set(timeZone, fmt);
  }
  return `${fmt.weekday.format(new Date(validAt))} ${formatWindgramClock(validAt, fmt.clock)}`;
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

interface PointWindgramOptions {
  readonly point: GeoPoint;
  readonly frameId: string | null;
  readonly mapFrameId?: string | null;
  readonly unitSystem: DisplayUnits;
  readonly theme?: WindgramTheme;
  readonly timeZone?: string;
  /** The launch's catalog elevation, m MSL, when the point is a launch. */
  readonly launchM?: number | null;
  /** Airspace over the point: floor and ceiling lines with tags. */
  readonly airspace?: readonly ChartAirspace[];
  readonly totalFrames?: number;
  /** The previous run's stars at the point: outlook banners show what changed. */
  readonly previous?: PreviousRunStars | null;
  readonly loading?: boolean;
  readonly mapOffsetMinutes?: number;
  readonly viewMode?: PointViewMode;
  readonly onViewModeChange?: (mode: PointViewMode) => void;
  readonly onPanelViewChange?: (view: 'windgram' | 'sounding' | 'meteogram' | 'models') => void;
  readonly onRequestFullHorizon?: () => void;
  readonly onVisibleDaysChange?: (days: readonly string[] | null) => void;
  /** Adds the Models view to the bar. */
  readonly compare?: PointCompareView;
  /** Holds the bar (Models, back to Top of Lift, key) in place of the card; read when the panel mounts, emptied when it goes. */
  readonly barHost?: HTMLElement;
  onFrame(id: string): void;
}

type Update = (frameId: string | null, units?: DisplayUnits, mapFrameId?: string | null, loading?: boolean, mapOffsetMinutes?: number, theme?: WindgramTheme) => void;

interface PointWindgramState {
  readonly section: HTMLElement;
  readonly build: PinnedBuild;
  readonly point: GeoPoint;
  readonly update: Update;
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
  const lift = pointLiftExpectation(build);
  const model = MODEL_OPTIONS.find(item => item.modelId === build.manifest.model)?.label;
  const { layers: liftLayers, frames: mapFrames } = lift;
  const manifestFrameById = new Map(build.manifest.frames.map(frame => [frame.id, frame]));
  const usesDsm = build.manifest.surfaces.some(surface => surface.kind === 'fine' && surface.terrain?.surface === 'DSM');
  const storms = build.manifest.layers.includes('storm-level');
  const toForecast = createPointForecast(build, options.point, {
    timeZone: options.timeZone,
    siteTerrain: input.siteTerrain,
  });

  // Full manifest calendar lets us know immediately whether 2+ daylight forecast days exist in this model run.
  const initialProbeForecast = toForecast([], new Map(), input.siteTerrain);
  const initialProbeSite = initialProbeForecast.site;
  const manifestCalendar = groupFrames(build.manifest.frames, initialProbeSite.timeZone);
  const daylightKeys = (cal: Calendar) => daylightDayKeys(cal, initialProbeForecast, initialProbeSite.timeZone);
  const countDays = (cal: Calendar): number => daylightKeys(cal).length;
  const supportsMultiDay = countDays(manifestCalendar) > 1;

  const derive = createPointDataSource(build, toForecast, lift, countDays);
  let data = derive(input, options);

  const idPrefix = `av-point-windgram-${++nextPanelId}`;
  const {
    section, time, liftSummary, profileStatus, incomplete, chartHost, compareHost, srReadout, bar,
    compareBtn, snapTolBtn, keyPop, keySummary, keyCard, windgramBtn, sounding: soundingDom, meteogram: meteogramDom,
  } = buildPointPanel(owner, container, idPrefix, supportsMultiDay, options.compare !== undefined, options.barHost);
  const barHost = options.barHost;

  const resolvePointOffsetMinutes = (validIso?: string | null): number => {
    const ms = validIso ? Date.parse(validIso) : NaN;
    return Number.isFinite(ms) ? timeZoneOffsetMinutesAt(ms, initialProbeSite.timeZone) : 0;
  };

  let units: DisplayUnits = options.unitSystem;
  let theme: WindgramTheme = options.theme ?? 'paper';
  let explicitMapOffset = options.mapOffsetMinutes;
  let loading = options.loading ?? false;
  let selectedFrameId = options.frameId;
  let mapFrameId = options.mapFrameId === undefined ? options.frameId : options.mapFrameId;
  const todayLocalKey = localDateKey(new Date().toISOString(), initialProbeSite.timeZone);
  const initialWindowStartKey = resolveInitialWindowStartKey(manifestCalendar.dayKeys, todayLocalKey);
  let viewMode: PointViewMode = supportsMultiDay ? (options.viewMode ?? DEFAULT_POINT_VIEW_MODE) : '1d';
  // The day view last handed in, so a new one picked elsewhere leaves the Models view.
  let passedMode = options.viewMode;
  // Models shows the 3-day window whatever day view is kept underneath it.
  const activeMode = (): PointViewMode => comparing && supportsMultiDay ? '3d' : viewMode;
  let windowAnchorKey: string | null = initialWindowStartKey;
  // The window opens on today, unless the hour handed in is an outlook hour (a day picked past the map on the Clock).
  let keepWindowAnchor = options.frameId === null || renderedFrames(build.manifest).some(frame => frame.id === options.frameId);
  let onFrame = options.onFrame;
  let onViewModeChange = options.onViewModeChange;
  let onRequestFullHorizon = options.onRequestFullHorizon;
  let onVisibleDaysChange = options.onVisibleDaysChange;
  let compare = options.compare;
  let launchM = options.launchM;
  let airspace = options.airspace, airspaceKey = JSON.stringify(airspace ?? []);
  // The Models view stands in for the chart over the same days the 3-Day view would show.
  let comparing = compare?.isOpen() ?? false;
  // The Sounding or Meteogram stands in for the chart like Models; a new panel opens on the chart.
  let alt: 'sounding' | 'meteogram' | null = null;
  let lastPanelView: 'windgram' | 'sounding' | 'meteogram' | 'models' | null = null;
  let meteogramModule: Promise<Pick<typeof import('./meteogram.ts'), 'renderMeteogram' | 'meteogramKeyMarkup'>> | null = null;
  let meteogramHeight = 0;
  let meteogram: { drawn: Meteogram; key: string; hours: readonly DayHour[]; frames: readonly (PointFrame | undefined)[] } | null = null, meteogramWidth = 0;
  let soundingModule: Promise<Pick<typeof import('./sounding.ts'), 'renderSounding' | 'soundingKeyMarkup'>> | null = null;
  let soundingRead: ((y: number) => SoundingReading | null) | null = null, soundingRest: number | null = null, soundingWidth = 0;
  let chartHeightPx = 0;
  let lastPublishedDaysKey = '';
  let keySignature = '';
  let activeWidth = 0, activeFit = false;
  let activeHeight: number | undefined;
  let singleDayCache: { key: string; frames: readonly (PointFrame | undefined)[]; daylight: WindgramView; full: () => WindgramView } | null = null;
  let stitchedCache: { key: string; frames: readonly (PointFrame | undefined)[]; view: WindgramView } | null = null;
  let mountedView: WindgramView | null = null;
  let mountedTheme: WindgramTheme | null = null;
  let mounted: WindgramMount | null = null;
  let renderEpoch = 0;
  let disposed = false;

  const height = heightSwitch(chartHost, () => draw(true, selectedFrameId));
  soundingDom.button.before(height.button);
  snapTolBtn.addEventListener('click', () => mounted?.snapToTol());
  // The pinned axis fades over the chart only once something has scrolled under it.
  chartHost.addEventListener('scroll', () => { chartHost.toggleAttribute('data-wg-panned', chartHost.scrollLeft > 0); }, { passive: true });

  const publishVisibleDays = (days: readonly string[] | null) => {
    const key = days ? days.join(',') : '';
    if (key === lastPublishedDaysKey) return;
    lastPublishedDaysKey = key;
    onVisibleDaysChange?.(days);
  };

  const showSnapToTol = (canSnap: boolean) => {
    if (!disposed) snapTolBtn.hidden = !canSnap;
  };

  const pixels = (cap: string | undefined) => {
    const px = cap?.endsWith('px') ? Number(cap.slice(0, -2)) : NaN;
    return Number.isFinite(px) ? Math.floor(px) : undefined;
  };
  const chartHeight = () => pixels(browser?.getComputedStyle(chartHost).maxHeight);
  /** The width the chart may take: a fitted host's cap (none: any, the host scrolls), else its own width. */
  const chartWidth = (fit: boolean) => {
    const cap = fit ? browser?.getComputedStyle(chartHost).maxWidth : undefined;
    return cap === 'none' ? Infinity : pixels(cap) ?? (chartHost.clientWidth > 0 ? chartHost.clientWidth : 420);
  };

  const currentPointValidTime = (): string | null => {
    if (selectedFrameId === null) return null;
    return data.loaded.get(selectedFrameId)?.validTime
      ?? manifestFrameById.get(selectedFrameId)?.validTime
      ?? null;
  };

  const dayIncomplete = (dayKey: string) => (manifestCalendar.days.get(dayKey) ?? []).some(hour => !data.loaded.has(hour.id));

  const selectDay = (targetDayKey: string) => {
    const incomplete = dayIncomplete(targetDayKey);
    const dayHours = incomplete
      ? (manifestCalendar.days.get(targetDayKey) ?? data.days.get(targetDayKey))
      : (data.days.get(targetDayKey) ?? manifestCalendar.days.get(targetDayKey));
    if (!dayHours?.length) return;
    if (incomplete) {
      onRequestFullHorizon?.();
    }
    const targetFrameId = pickRepresentativeFrameInDay(dayHours, currentPointValidTime(), initialProbeSite.timeZone);
    if (targetFrameId && targetFrameId !== selectedFrameId) {
      onFrame(targetFrameId);
    }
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

  const showView = (view: typeof alt) => {
    if (disposed) return;
    alt = view;
    if (comparing) { comparing = false; compare?.close(); }
    update(selectedFrameId, units, mapFrameId, loading, explicitMapOffset);
  };
  windgramBtn.addEventListener('click', () => showView(null));
  soundingDom.button.addEventListener('click', () => showView('sounding'));
  meteogramDom.button.addEventListener('click', () => showView('meteogram'));
  soundingDom.prev.addEventListener('click', () => step(-1));
  soundingDom.next.addEventListener('click', () => step(1));
  /** Shows the values at `y` (SVG px) with the cursor line, or clears both. */
  const showSoundingReading = (y: number | null) => {
    const reading = y === null ? null : soundingRead?.(y) ?? null, node = elementFactory(owner);
    soundingDom.read.replaceChildren(...(reading ? [reading.height, node('span', 'wg-read-air', reading.air),
      ...(reading.dew ? [node('span', 'wg-read-dew', reading.dew)] : []), ...(reading.wind ? [reading.wind] : [])]
      .flatMap((part, i) => i ? [' · ', part] : [part]) : []));
    const cursor = soundingDom.chart.querySelector('[data-sounding-cursor]');
    cursor?.setAttribute('visibility', reading ? 'visible' : 'hidden');
    if (reading) cursor?.setAttribute('transform', `translate(0 ${y})`);
  };
  // A finger's last reading stays after it lifts; a mouse leaving returns to the top of lift.
  const onSoundingPointer = (event: PointerEvent) => {
    const svg = soundingDom.chart.firstElementChild;
    if (!(svg instanceof SVGSVGElement)) return;
    const box = svg.getBoundingClientRect(), scale = box.height > 0 ? svg.viewBox.baseVal.height / box.height : 1;
    showSoundingReading((event.clientY - box.top) * scale);
  };
  soundingDom.chart.addEventListener('pointerdown', onSoundingPointer);
  soundingDom.chart.addEventListener('pointermove', onSoundingPointer);
  soundingDom.chart.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') showSoundingReading(soundingRest); });

  compareBtn.addEventListener('click', () => {
    if (disposed || !compare) return;
    alt = null;
    if (comparing) {
      comparing = false;
      compare.close();
      update(selectedFrameId, units, mapFrameId, loading, explicitMapOffset);
      return;
    }
    comparing = true;
    // Models reads the 3-day window without changing the day view the pilot keeps.
    if (supportsMultiDay && data.dayKeys.length < manifestCalendar.dayKeys.length) onRequestFullHorizon?.();
    update(selectedFrameId, units, mapFrameId, loading, explicitMapOffset);
  });

  const dayViews = (dayKey: string, hours: readonly DayHour[], widthPx: number, heightPx: number | undefined) => {
    const frames = hours.map(hour => data.loaded.get(hour.id));
    const key = `${dayKey}|${unitsKey(units)}|${widthPx}|${heightPx}|${hours.length}|${data.siteTerrainKey}|${launchM}|${airspaceKey}|${height.range}`;
    if (singleDayCache?.key !== key || singleDayCache.frames.some((frame, i) => frame !== frames[i])) {
      const timeZone = data.forecast.site.timeZone;
      const options = { unitSystem: units, timeZone, widthPx, heightPx, heightRange: height.range, launchM, airspace } as const;
      const daylight = buildWindgramView(data.forecast, { ...options, hours: { timeZone, dateKey: dayKey } });
      let full: WindgramView | undefined;
      singleDayCache = { key, frames, daylight, full: () => full ??= buildWindgramView(data.forecast, { ...options, hours }) };
    }
    return singleDayCache;
  };

  const stitchedDayViews = (
    windowDays: readonly string[],
    selectedDayKey: string | undefined,
    bestDayKey: string | null,
    widthPx: number,
    heightPx: number | undefined,
  ): WindgramView => {
    const frames = windowDays.flatMap(d => (data.days.get(d) ?? []).map(h => data.loaded.get(h.id)));
    const key = `${windowDays.join(',')}|${bestDayKey ?? ''}|${windowDays.map(day => `${data.outlookDays.get(day) ?? '-'}${data.outlookChanges.get(day)?.was ?? ''}`).join(',')}|${unitsKey(units)}|${widthPx}|${heightPx}|${frames.length}|${data.siteTerrainKey}|${launchM}|${airspaceKey}|${height.range}`;
    if (stitchedCache?.key !== key || stitchedCache.frames.some((frame, i) => frame !== frames[i])) {
      const view = buildStitchedWindgramView(data.forecast, {
        unitSystem: units,
        timeZone: data.forecast.site.timeZone,
        widthPx,
        heightPx,
        heightRange: height.range,
        launchM,
        airspace,
        dateKeys: windowDays,
        selectedDateKey: selectedDayKey ?? null,
        bestDateKey: bestDayKey,
        outlookDays: data.outlookDays,
        outlookChanges: data.outlookChanges,
      });
      stitchedCache = { key, frames, view };
    }
    return stitchedCache.view;
  };

  const step = (delta: -1 | 1) => {
    if (disposed || !data.frames.length) return;
    const timeZone = data.forecast.site.timeZone;
    const list = navigableDayHours(data, data.forecast, timeZone);
    const curMs = Date.parse(currentPointValidTime() ?? '');
    const exactIndex = list.findIndex(frame => frame.id === selectedFrameId);
    let target: DayHour | undefined;
    if (exactIndex >= 0) {
      const nextIndex = exactIndex + delta;
      if (nextIndex >= 0 && nextIndex < list.length) target = list[nextIndex];
    } else if (Number.isFinite(curMs)) {
      target = delta > 0
        ? list.find(frame => Date.parse(frame.validAt) > curMs)
        : list.findLast(frame => Date.parse(frame.validAt) < curMs);
    }
    if (target && target.id !== selectedFrameId) onFrame(target.id);
  };

  const update: Update = (...args) => draw(false, ...args);
  const draw = (heightOnly: boolean, frameId: string | null, nextUnits = units, nextMapFrameId = mapFrameId, nextLoading = loading, nextMapOffset = explicitMapOffset, nextTheme = theme) => {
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
    const pointFrame = loadedFrame ?? (frameId === null ? undefined : manifestFrameById.get(frameId));
    const mapFrame = mapFrameId === null ? undefined : manifestFrameById.get(mapFrameId);
    const pointOffset = resolvePointOffsetMinutes(pointFrame?.validTime);
    const resolvedMapOffset = explicitMapOffset ?? resolvePointOffsetMinutes(mapFrame?.validTime);
    time.textContent = formatSplitClocks(
      model ? `${model} · ` : '',
      Boolean(initialProbeSite.isUtcFallback),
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
    const missingSelected = frameId !== null && !loadedFrame && manifestFrameById.has(frameId);
    // A day picked on the map that the loaded series lacks (or only holds partially across the map cutoff): load the rest.
    if (!heightOnly && !loading && (missingSelected || (selectedDay !== undefined && dayIncomplete(selectedDay)))) {
      // After this update returns, so the host's own end-of-load status doesn't overwrite the new load's.
      queueMicrotask(() => { if (!disposed) onRequestFullHorizon?.(); });
    }
    const targetDayKey = selectedDay && data.days.has(selectedDay) ? selectedDay : data.days.keys().next().value;
    const dayHours = targetDayKey === undefined ? undefined : data.days.get(targetDayKey);
    const showChart = dayHours !== undefined && (data.hasSounding || (!loading && data.hasValues));
    const showCompare = showChart && comparing && compare !== undefined;
    const showSounding = showChart && alt === 'sounding' && !showCompare;
    const showMeteogram = showChart && alt === 'meteogram' && !showCompare;
    // A fitted chart stays under the Models view (windgram-panel.css), so its shape still sizes the card.
    const wasFit = activeFit, fit = activeFit = chartHost.closest('[data-wg-fit]') !== null;
    // Keep the card chart's height so the card does not jump between views; a fitted or just-unfitted chart is another size.
    if ((showCompare || showSounding || showMeteogram) && !chartHost.hidden && !fit && !wasFit) {
      const h = chartHost.offsetHeight;
      if (h > 0) chartHeightPx = h;
    }
    bar.hidden = !showChart;
    chartHost.hidden = !showChart || ((showCompare || showSounding || showMeteogram) && !fit);
    const wasInert = chartHost.inert;
    chartHost.inert = showCompare || showSounding || showMeteogram;
    if (chartHost.inert) height.button.hidden = true;
    compareHost.hidden = !showCompare;
    keyPop.hidden = showCompare;
    if (showCompare) keyPop.open = false;
    soundingDom.host.hidden = !showSounding;
    meteogramDom.host.hidden = !showMeteogram;
    liftSummary.hidden = showChart || (!outside && liftLayers.length === 0);
    if (!showChart || targetDayKey === undefined) {
      publishVisibleDays(null);
      return;
    }

    const southernHemisphere = options.point.lat < 0;
    const nextKeySig = `${unitsKey(units)}|${theme}|${southernHemisphere ? 'S' : 'N'}|${showSounding ? 'sounding' : showMeteogram ? 'meteogram' : 'windgram'}`;
    const dayForecastHours = dayHours.map(hour => forecastHourAt(hour.validAt));
    windgramBtn.ariaPressed = String(!showSounding && !showMeteogram && !showCompare);
    soundingDom.button.ariaPressed = String(showSounding);
    meteogramDom.button.ariaPressed = String(showMeteogram);
    soundingDom.button.disabled = !showSounding && !dayForecastHours.some(hour => hour?.levels.length);

    const effectiveMode: PointViewMode = supportsMultiDay && activeMode() === '3d' && data.daylightDayCount > 1 ? '3d' : '1d';
    compareBtn.ariaPressed = String(showCompare);
    const currentPanelView: 'windgram' | 'sounding' | 'meteogram' | 'models' = showCompare ? 'models' : showSounding ? 'sounding' : showMeteogram ? 'meteogram' : 'windgram';
    if (currentPanelView !== lastPanelView) {
      lastPanelView = currentPanelView;
      options.onPanelViewChange?.(currentPanelView);
    }
    const showComparison = (days: readonly string[]) => {
      profileStatus.hidden = true;
      // A panel that opened on Models has no drawn height yet: the cap stands in.
      const keptPx = fit ? 0 : chartHeightPx || chartHeight() || 0;
      if (compareHost.style) compareHost.style.minHeight = keptPx > 0 ? `${keptPx}px` : '';
      compare!.show(compareHost, days, timeZone);
    };

    const hostWidth = chartWidth(fit);
    const heightPx = chartHeight();
    // Under the Models view a fitted chart only has to keep sizing the card.
    const keepChart = !fit || (wasFit && mounted !== null && hostWidth === activeWidth && heightPx === activeHeight);
    if (showSounding) {
      const keptPx = fit ? 0 : chartHeightPx || chartHeight() || 0;
      soundingDom.host.style.minHeight = keptPx > 0 ? `${keptPx}px` : '';
      drawSounding(targetDayKey, dayForecastHours, selectedValidAt, fit ? undefined : keptPx, southernHemisphere, nextKeySig);
    }
    const showMeteogramRun = (dayKeys: readonly string[]) => {
      profileStatus.hidden = true;
      const keptPx = fit ? 0 : chartHeightPx || chartHeight() || 0;
      meteogramDom.host.style.minHeight = keptPx > 0 ? `${keptPx}px` : '';
      drawMeteogram(dayKeys, selectedValidAt, fit ? undefined : keptPx, southernHemisphere, nextKeySig);
    };
    activeWidth = hostWidth;
    activeHeight = heightPx;
    // A host under `[data-wg-fit]` keeps the chart's natural shape: no wider than that shape at its height allows.
    const widthPx = heightPx !== undefined && fit ? Math.min(hostWidth, naturalWidthForHeight(heightPx)) : hostWidth;

    let view: WindgramView;
    if (effectiveMode === '3d') {
      // The window spans forecast days (daylightDayKeys): a run's night or early-morning tail adds no near-empty panel.
      // The Meteogram shows the same days, so it leaves that tail out too, matching the timeline's highlight.
      // An anchor on a dropped day moves to the next day kept.
      const lit = new Set(daylightKeys(data)), keys = data.dayKeys.filter(key => lit.has(key) || key === targetDayKey);
      const win = resolveStitchedDayWindow(keys, {
        focusDayKey: targetDayKey,
        anchorStartKey: windowAnchorKey === null ? null : keys.find(key => key >= windowAnchorKey!) ?? windowAnchorKey,
        keepAnchor: keepWindowAnchor,
      });
      if (!keepWindowAnchor || (windowAnchorKey !== null && data.dayKeys.includes(windowAnchorKey))) {
        windowAnchorKey = win.windowDays[0] ?? null;
      }
      publishVisibleDays(win.windowDays);
      if (showCompare) { showComparison(win.windowDays); if (keepChart) return; }
      if (showMeteogram) { showMeteogramRun(win.windowDays); if (keepChart) return; }
      if (showSounding && keepChart) return;
      view = stitchedDayViews(win.windowDays, targetDayKey, data.bestDayKey, widthPx, heightPx);
    } else {
      publishVisibleDays([targetDayKey]);
      if (showCompare) { showComparison([targetDayKey]); if (keepChart) return; }
      if (showMeteogram) { showMeteogramRun([targetDayKey]); if (keepChart) return; }
      if (showSounding && keepChart) return;

      // An outlook day carries its banner pill in the day view too.
      if (data.outlookDays.has(targetDayKey)) view = stitchedDayViews([targetDayKey], undefined, null, widthPx, heightPx);
      else {
        const views = dayViews(targetDayKey, dayHours, widthPx, heightPx);
        const daylightView = views.daylight;
        const visibleDayHours = daylightView.hours.filter(hour => hour.x >= daylightView.left && hour.x <= daylightView.left + daylightView.plotWidth);
        const useDaylightCrop = visibleDayHours.length >= Math.min(2, dayHours.length) && visibleDayHours.length > 0;
        view = useDaylightCrop ? daylightView : views.full();
      }
    }

    const selectedInVisibleChart = findVisibleChartHourIndex(view, selectedValidAt) >= 0;
    if (!showCompare && !showMeteogram && !showSounding) {
      time.hidden = !pointFrame || (pointFrame.id === mapFrameId && selectedInVisibleChart);
    }

    let offChartReadout: string | null = null;
    if (!selectedInVisibleChart && selectedValidAt !== null && dayHours) {
      const fullView = dayViews(targetDayKey, dayHours, widthPx, heightPx).full();
      const fullIdx = fullView.hours.findIndex(hour => hour.validAt === selectedValidAt);
      if (fullIdx >= 0) offChartReadout = formatHourReadout(fullView, fullIdx, units);
    }

    if (!mounted) {
      mounted = mountWindgram(chartHost, {
        view,
        idPrefix,
        readout: srReadout,
        selectedValidAt,
        offChartReadout,
        theme,
        onStepHour: step,
        onSelectDay: dateKey => switchMode('1d', dateKey),
        onZoomMode: (direction, dateKey) => {
          if (direction === 'in') switchMode('1d', dateKey);
          else switchMode('3d');
        },
        onCanSnapToTol: showSnapToTol,
        onSelectHour: validAt => {
          scrolledFor = validAt; // the hour under a finger stays put
          const id = data.frameIdByValidTime.get(validAt);
          if (id) onFrame(id);
        },
      });
    } else {
      if (mountedView !== view || mountedTheme !== theme) mounted.update(view, theme);
      mounted.select(selectedValidAt, offChartReadout);
    }
    if (mountedView !== view || wasInert) height.sync();
    mountedView = view;
    mountedTheme = theme;
    if (!chartHost.inert) {
      const marks = { usesDsm, southernHemisphere, storms, ...windgramKeyMarks(view) };
      const sig = `${nextKeySig}|${Object.values(marks).join()}`;
      if (keySignature !== sig) {
        keyCard.innerHTML = renderWindgramKey(units, marks, theme);
        keySummary.ariaLabel = 'Windgram key';
        keySignature = sig;
      }
    }
    // Fitted: as large as the host's box allows at the chart's shape, past its widest layout too.
    const svg = chartHost.querySelector<SVGSVGElement>('svg.windgram'), scale = fit && heightPx ? Math.min(hostWidth / view.width, heightPx / view.height) : 0;
    if (svg) {
      const nextW = scale ? `${Math.floor(view.width * scale)}px` : '';
      const nextH = scale ? `${Math.floor(view.height * scale)}px` : '';
      if (svg.style.width !== nextW) svg.style.width = nextW;
      if (svg.style.height !== nextH) svg.style.height = nextH;
      pinAxis(svg, view, hostWidth === Infinity ? scale : 0, selectedValidAt);
    }
  };

  const forecastHourAt = (validAt: string): PublishedForecastHour | undefined => data.forecast.hours.find(hour => hour.validAt === validAt);

  /** Draws the Sounding of the selected hour on the day's axes, once its module has loaded. */
  const drawSounding = (dayKey: string, hours: readonly (PublishedForecastHour | undefined)[], selectedValidAt: string | null, keptPx: number | undefined, southern: boolean, keySig: string) => {
    const epoch = renderEpoch;
    soundingModule ??= import('./sounding.ts').then(({ renderSounding, soundingKeyMarkup }) => ({ renderSounding, soundingKeyMarkup }));
    soundingModule.then(module => {
      if (disposed || epoch !== renderEpoch || alt !== 'sounding') return;
      const timeZone = data.forecast.site.timeZone;
      const present = hours.filter((hour): hour is PublishedForecastHour => hour !== undefined);
      const index = present.findIndex(hour => hour.validAt === selectedValidAt);
      const label = selectedValidAt ? soundingHourLabel(selectedValidAt, timeZone) : '';
      soundingDom.hour.textContent = label;
      const width = Math.max(240, Math.floor(soundingDom.host.clientWidth || chartWidth(false)));
      const rows = soundingDom.head.offsetHeight + soundingDom.read.offsetHeight;
      const height = Math.max(200, Math.floor((keptPx || soundingDom.host.clientHeight || 320) - rows - 4));
      const drawn = module.renderSounding({
        hours: present, index, width, height, system: units, southern, theme, label,
        daylight: daylightForDate(data.forecast, dayKey, timeZone),
        capeFactor: data.forecast.semantics.capeFactor,
        idPrefix: `${idPrefix}-sd`,
      });
      soundingDom.chart.innerHTML = drawn.svg;
      soundingRead = drawn.readAt;
      soundingRest = drawn.restY;
      soundingWidth = soundingDom.host.clientWidth;
      showSoundingReading(soundingRest);
      if (keySignature !== keySig) {
        keyCard.innerHTML = module.soundingKeyMarkup(theme, units, southern, storms);
        keySummary.ariaLabel = 'Sounding key';
        keySignature = keySig;
      }
    }, () => {
      // A chunk that failed to load (say, after a deploy) leaves the chart.
      soundingModule = null;
      if (disposed) return;
      alt = null;
      update(selectedFrameId, units, mapFrameId, loading, explicitMapOffset);
    });
  };

  /** Draws the Meteogram over the day view's days once its module has loaded; the cursor rests on the selected hour. */
  const drawMeteogram = (dayKeys: readonly string[], selectedValidAt: string | null, keptPx: number | undefined, southernHemisphere: boolean, keySig: string) => {
    const epoch = renderEpoch;
    meteogramModule ??= import('./meteogram.ts').then(({ renderMeteogram, meteogramKeyMarkup }) => ({ renderMeteogram, meteogramKeyMarkup }));
    meteogramModule.then(module => {
      if (disposed || epoch !== renderEpoch || alt !== 'meteogram') return;
      const timeZone = data.forecast.site.timeZone;
      const width = Math.floor(meteogramDom.host.clientWidth || chartWidth(false));
      const height = Math.max(180, Math.floor(keptPx || meteogramDom.host.clientHeight || 320));
      const span = dayKeys.map(key => ({ key, hours: manifestCalendar.days.get(key) ?? data.days.get(key) ?? [] })), hours = span.flatMap(day => day.hours);
      const frames = hours.map(hour => data.loaded.get(hour.id));
      const pending = loading && frames.includes(undefined);
      const key = `${span.map(day => day.key).join(',')}|${hours.length}|${width}|${height}|${unitsKey(units)}|${theme}|${data.siteTerrainKey}|${pending}`;
      if (meteogram?.key !== key || meteogram.frames.some((frame, i) => frame !== frames[i])) {
        const drawn = module.renderMeteogram({
          hours: data.forecast.hours,
          loading: pending,
          axis: hours.map(hour => hour.validAt),
          days: span.map(day => ({ key: day.key, daylight: daylightForDate(data.forecast, day.key, timeZone) })),
          timeZone, width, height, system: units, theme, southernHemisphere,
          frame: validAt => data.loaded.get(data.frameIdByValidTime.get(validAt) ?? ''), build,
          idPrefix,
          capeFactor: data.forecast.semantics.capeFactor,
        });
        meteogramDom.host.innerHTML = drawn.svg;
        const drawnHours = new Set(drawn.hours);
        meteogram = { drawn, key, hours: hours.filter(hour => drawnHours.has(hour.validAt)), frames };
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
      if (disposed) return;
      alt = null;
      update(selectedFrameId, units, mapFrameId, loading, explicitMapOffset);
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
    if (!hours?.length || event.altKey || event.ctrlKey || event.metaKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Home' || event.key === 'End') { const id = hours[event.key === 'Home' ? 0 : hours.length - 1]!.id; if (id !== selectedFrameId) onFrame(id); return; }
    const delta = event.key === 'ArrowLeft' ? -1 : 1, at = Date.parse(currentPointValidTime() ?? '');
    const next = delta > 0 ? hours.find(hour => Date.parse(hour.validAt) > at) : hours.findLast(hour => Date.parse(hour.validAt) < at);
    if (next) onFrame(next.id); else step(delta);
  });

  let scrolledFor: string | null = null;
  let scrolledChart = '';
  let pinned: { svg: SVGSVGElement; el: Element; view: WindgramView; scale: number; theme: string } | null = null;
  /**
   * A chart wider than its host pans sideways: a copy of its altitude axis stays pinned at the left edge, fading out over
   * half an hour or a label's width so a label cut by its edge can't be misread. An hour newly selected off the chart, or
   * the drawn hour nearest it, scrolls into view.
   */
  const pinAxis = (svg: SVGSVGElement, view: WindgramView, scale: number, selectedValidAt: string | null) => {
    if (!scale) {
      (pinned?.el ?? chartHost.querySelector('.wg-axis-pin'))?.remove();
      pinned = null;
      scrolledChart = '';
      return;
    }
    const width = Math.ceil(view.left * scale), height = Math.floor(view.height * scale);
    const fade = Math.round(Math.max(24, view.hours.length > 1 ? (view.hours[1]!.x - view.hours[0]!.x) / 2 : 0) * scale);
    const pinTheme = svg.getAttribute('data-wg-theme') ?? theme;
    const samePin = pinned !== null && pinned.el.parentNode === chartHost && pinned.svg === svg && pinned.view === view && pinned.scale === scale && pinned.theme === pinTheme;
    if (!samePin) {
      (pinned?.el ?? chartHost.querySelector('.wg-axis-pin'))?.remove();
      pinned = null;
      const axis = svg.querySelector('[data-wg-axis]');
      if (!axis) { scrolledChart = ''; return; }
      svg.insertAdjacentHTML('afterend', `<svg xmlns="http://www.w3.org/2000/svg" class="windgram wg-axis-pin" data-wg-theme="${pinTheme}" aria-hidden="true" viewBox="0 0 ${view.left} ${view.height}" preserveAspectRatio="xMinYMin meet" style="width:${width + fade}px;height:${height}px;margin-top:-${height}px;--wg-pin-fade:linear-gradient(90deg,transparent ${width}px,var(--wg-pin, var(--wg-frame)) ${width}px ${width + fade / 2}px,transparent)"></svg>`);
      const pinEl = svg.nextElementSibling!;
      const cloned = pinEl.appendChild(axis.cloneNode(true) as Element);
      // Square, one unit past the axis, so the fade meets it flush; the host's radius rounds the left corners.
      cloned.firstElementChild?.setAttribute('width', String(view.left + 1));
      cloned.firstElementChild?.setAttribute('rx', '0');
      pinned = { svg, el: pinEl, view, scale, theme: pinTheme };
    }
    const chart = `${view.hours[0]?.validAt}/${view.hours.length}`;
    if (chart === scrolledChart && selectedValidAt === scrolledFor) return;
    const first = chart !== scrolledChart;
    scrolledChart = chart;
    scrolledFor = selectedValidAt;
    const t = selectedValidAt === null ? 0 : Date.parse(selectedValidAt);
    const hour = view.hours[findVisibleChartHourIndex(view, selectedValidAt)]
      ?? (t ? view.hours.reduce((a, h) => Math.abs(Date.parse(h.validAt) - t) < Math.abs(Date.parse(a.validAt) - t) ? h : a) : undefined);
    if (!hour) { if (first) chartHost.scrollLeft = 0; return; }
    const x = hour.x * scale;
    if (first || x < chartHost.scrollLeft + width + fade || x > chartHost.scrollLeft + chartHost.clientWidth - fade) chartHost.scrollLeft = x - (width + chartHost.clientWidth) / 2;
  };

  const refresh = (nextInput: PointWindgramInput, nextOptions: PointWindgramOptions) => {
    data = derive(nextInput, nextOptions);
    onFrame = nextOptions.onFrame;
    onViewModeChange = nextOptions.onViewModeChange;
    onRequestFullHorizon = nextOptions.onRequestFullHorizon;
    onVisibleDaysChange = nextOptions.onVisibleDaysChange;
    compare = nextOptions.compare;
    launchM = nextOptions.launchM;
    airspace = nextOptions.airspace; airspaceKey = JSON.stringify(airspace ?? []);
    // The host closed the view, for example for a day view picked elsewhere.
    if (!compare?.isOpen()) comparing = false;
    if (nextOptions.viewMode !== undefined && supportsMultiDay) {
      // Picking a day view elsewhere, such as with a keyboard shortcut, leaves the Models view.
      if (nextOptions.viewMode !== passedMode) { if (alt === 'sounding') alt = null; if (comparing) { comparing = false; compare?.close(); } }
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
    if (alt === 'sounding' && !soundingDom.host.hidden && soundingDom.host.clientWidth > 0 && soundingDom.host.clientWidth !== soundingWidth) { update(selectedFrameId, units, mapFrameId, loading); return; }
    if (alt === 'meteogram' && !meteogramDom.host.hidden && meteogramDom.host.clientWidth > 0
      && (meteogramDom.host.clientWidth !== meteogramWidth || (fit && meteogramDom.host.clientHeight !== meteogramHeight))) { update(selectedFrameId, units, mapFrameId, loading); return; }
    if (fit !== activeFit || (!chartHost.hidden && chartHost.clientWidth > 0 && (chartWidth(fit) !== activeWidth || chartHeight() !== activeHeight))) update(selectedFrameId, units, mapFrameId, loading);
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
    refresh,
    dispose() {
      if (disposed) return;
      disposed = true;
      publishVisibleDays(null);
      keyPop.open = false;
      if (barHost && bar.parentNode === barHost) bar.remove();
      browser?.removeEventListener('resize', resize);
      observer?.disconnect();
      mounted?.dispose();
      mounted = null;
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
  if (!hasNativeProfiles(build)) {
    disposePointWindgram(container);
    // The series panel has no Models view; a later windgram opens on the chart.
    if (options.compare?.isOpen()) options.compare.close();
    return renderPointSeries(container, { frames: input.frames }, build, options);
  }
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

export function disposePointWindgram(container: HTMLElement): void {
  states.get(container)?.dispose();
  states.delete(container);
}
