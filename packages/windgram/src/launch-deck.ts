// Stacked launch-page chart controller: renders Windgram, Meteogram and Sounding (Skew-T) together from one forecast series.

import {
  hasNativeProfiles,
  pointLiftExpectation,
  zoneClock,
  type GeoPoint,
  type PinnedBuild,
  type PointFrame,
  type UnitSystem,
} from '@av/client';
import type { ChartAirspace } from './airspace-limit.ts';
import { createPointForecast } from './from-av-profile.ts';
import { localDateKey, type PublishedForecastHour } from './internal-meteo.ts';
import { meteogramKeyMarkup, renderMeteogram, type Meteogram } from './meteogram.ts';
import { elementFactory, heightSwitch } from './panel-dom.ts';
import {
  daylightDayKeys,
  groupFrames,
  navigableDayHours,
  pickRepresentativeFrameInDay,
  type Calendar,
  type DayHour,
} from './point-calendar.ts';
import { createPointDataSource, type PointWindgramInput } from './point-data.ts';
import {
  DEFAULT_MULTI_DAY_SPAN,
  resolveInitialWindowStartKey,
  resolveStitchedDayWindow,
  type PointViewMode,
} from './point-view-mode.ts';
import { renderPointSeries } from './scalar-point.ts';
import { renderSounding, soundingKeyMarkup, type SoundingReading } from './sounding.ts';
import './styles/windgram-panel.css';
import { findVisibleChartHourIndex, mountWindgram, type WindgramMount } from './windgram-dom.ts';
import { renderWindgramKey, windgramKeyMarks } from './windgram-key.ts';
import { formatHourReadout } from './windgram-readout.ts';
import { buildStitchedWindgramView } from './windgram-stitched.ts';
import type { WindgramTheme } from './windgram-theme.ts';
import { daylightForDate, formatWindgramClock } from './windgram-time-axis.ts';
import { buildWindgramView, type WindgramView } from './windgram-view.ts';

interface LaunchDeckHosts {
  readonly windgram: HTMLElement;
  readonly windgramTools?: HTMLElement | null;
  readonly windgramKey?: HTMLElement | null;
  readonly meteogram: HTMLElement;
  readonly meteogramKey?: HTMLElement | null;
  readonly sounding: HTMLElement;
  readonly soundingHour?: HTMLElement | null;
  readonly soundingReadout?: HTMLElement | null;
  readonly soundingKey?: HTMLElement | null;
}

interface LaunchDeckOptions {
  readonly point: GeoPoint;
  readonly frameId: string | null;
  readonly unitSystem: UnitSystem;
  readonly theme: WindgramTheme;
  readonly timeZone?: string;
  readonly launchM?: number | null;
  readonly airspace?: readonly ChartAirspace[];
  readonly totalFrames?: number;
  readonly loading?: boolean;
  readonly viewMode: PointViewMode;
  readonly onFrame: (id: string) => void;
  /** Offer the nearest slot when a day change would also change the local hour. */
  readonly onDayGap?: (id: string) => void;
  readonly onViewModeChange?: (mode: PointViewMode) => void;
  readonly onRequestFullHorizon?: () => void;
  readonly onVisibleDaysChange?: (days: readonly string[] | null) => void;
  readonly onCanSnapToTol?: (canSnap: boolean) => void;
  readonly onSoundingAvailable?: (available: boolean) => void;
}

export interface LaunchDeckController {
  refresh(input: PointWindgramInput, options: LaunchDeckOptions): void;
  selectDay(dayKey: string): void;
  stepHour(delta: -1 | 1): void;
  snapToTol(): void;
  dispose(): void;
}

let nextDeckId = 0;
const SOUNDING_CLOCKS = new Map<string, { weekday: Intl.DateTimeFormat; clock: Intl.DateTimeFormat }>();

function soundingHourLabel(validAt: string, timeZone: string): string {
  let entry = SOUNDING_CLOCKS.get(timeZone);
  if (!entry) {
    entry = {
      weekday: new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }),
      clock: new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hourCycle: 'h23' }),
    };
    SOUNDING_CLOCKS.set(timeZone, entry);
  }
  return `${entry.weekday.format(new Date(validAt))} ${formatWindgramClock(validAt, entry.clock)}`;
}

/** Mounts synchronized Windgram, Meteogram and Skew-T Sounding charts into `hosts` for one pinned build. */
export function mountLaunchDeck(
  hosts: LaunchDeckHosts,
  initialInput: PointWindgramInput,
  build: PinnedBuild,
  initialOptions: LaunchDeckOptions,
): LaunchDeckController {
  const owner = hosts.windgram.ownerDocument;
  const browser = owner.defaultView;
  const idPrefix = `av-launch-deck-${++nextDeckId}`;
  const nativeProfiles = hasNativeProfiles(build);
  const lift = pointLiftExpectation(build);
  const { frames: mapFrames } = lift;
  const manifestFrameById = new Map(build.manifest.frames.map(frame => [frame.id, frame]));
  const usesDsm = build.manifest.surfaces.some(surface => surface.kind === 'fine' && surface.terrain?.surface === 'DSM');
  const storms = build.manifest.layers.includes('storm-level');

  const toForecast = createPointForecast(build, initialOptions.point, {
    timeZone: initialOptions.timeZone,
    siteTerrain: initialInput.siteTerrain,
  });
  const initialProbeForecast = toForecast([], new Map(), initialInput.siteTerrain);
  const initialProbeSite = initialProbeForecast.site;
  const manifestCalendar = groupFrames(build.manifest.frames, initialProbeSite.timeZone);
  const daylightKeys = (cal: Calendar) => daylightDayKeys(cal, initialProbeForecast, initialProbeSite.timeZone);
  const countDays = (cal: Calendar) => daylightKeys(cal).length;
  const supportsMultiDay = countDays(manifestCalendar) > 1;
  const derive = createPointDataSource(build, toForecast, lift, countDays);

  const srReadout = owner.createElement('p');
  srReadout.className = 'sr-only';
  srReadout.setAttribute('role', 'status');
  hosts.windgram.parentElement?.append(srReadout);

  let rawFrames = initialInput.frames;
  let data = derive(initialInput, initialOptions);
  let opts = initialOptions;
  const todayLocalKey = localDateKey(new Date().toISOString(), initialProbeSite.timeZone);
  let windowAnchorKey: string | null = resolveInitialWindowStartKey(manifestCalendar.dayKeys, todayLocalKey);
  let lastPublishedDaysKey = '';
  let wgKeySig = '', mgKeySig = '', sndKeySig = '';
  let wgWidth = 0, mgWidth = 0, sndWidth = 0;
  let singleDayCache: { key: string; frames: readonly (PointFrame | undefined)[]; daylight: WindgramView; full: () => WindgramView } | null = null;
  let stitchedCache: { key: string; frames: readonly (PointFrame | undefined)[]; view: WindgramView } | null = null;
  let mountedView: WindgramView | null = null;
  let mountedTheme: WindgramTheme | null = null;
  let mounted: WindgramMount | null = null;
  let meteogramState: { drawn: Meteogram; key: string; hours: readonly DayHour[]; frames: readonly (PointFrame | undefined)[] } | null = null;
  let soundingRead: ((y: number) => SoundingReading | null) | null = null;
  let soundingRest: number | null = null;
  let soundingKey = '';
  let soundingFrames: readonly (PointFrame | undefined)[] = [];
  let cachedAirspaceRef: LaunchDeckOptions['airspace'];
  let cachedAirspaceKey = '[]';
  let scalarUpdate: ReturnType<typeof renderPointSeries> | null = null;
  let scalarFrameCount = -1;
  let disposed = false;

  const publishVisibleDays = (days: readonly string[] | null) => {
    const key = days ? days.join(',') : '';
    if (key === lastPublishedDaysKey) return;
    lastPublishedDaysKey = key;
    opts.onVisibleDaysChange?.(days);
  };

  const currentPointValidTime = (): string | null => {
    if (opts.frameId === null) return null;
    return data.loaded.get(opts.frameId)?.validTime ?? manifestFrameById.get(opts.frameId)?.validTime ?? null;
  };

  const stepHour = (delta: -1 | 1) => {
    if (disposed || !data.frames.length) return;
    const list = navigableDayHours(data, data.forecast, data.forecast.site.timeZone);
    const curMs = Date.parse(currentPointValidTime() ?? '');
    const exactIndex = list.findIndex(frame => frame.id === opts.frameId);
    let target: DayHour | undefined;
    if (exactIndex >= 0) {
      target = list[exactIndex + delta];
    } else if (Number.isFinite(curMs)) {
      target = delta > 0
        ? list.find(frame => Date.parse(frame.validAt) > curMs)
        : list.findLast(frame => Date.parse(frame.validAt) < curMs);
    }
    if (target && target.id !== opts.frameId) opts.onFrame(target.id);
  };

  const dayIncomplete = (dayKey: string) => (manifestCalendar.days.get(dayKey) ?? []).some(hour => !data.loaded.has(hour.id));

  const selectDay = (targetDayKey: string) => {
    const incomplete = dayIncomplete(targetDayKey);
    const dayHours = (incomplete ? manifestCalendar : data).days.get(targetDayKey) ?? (incomplete ? data : manifestCalendar).days.get(targetDayKey);
    if (!dayHours?.length) return;
    const current = currentPointValidTime(), zone = initialProbeSite.timeZone;
    const targetFrameId = pickRepresentativeFrameInDay(dayHours, current, zone);
    const target = targetFrameId && manifestFrameById.get(targetFrameId);
    if (opts.onDayGap && current && target && zoneClock(Date.parse(current), zone)?.minute !== zoneClock(Date.parse(target.validTime), zone)?.minute) {
      opts.onDayGap(target.id);
      return;
    }
    if (incomplete) opts.onRequestFullHorizon?.();
    if (targetFrameId && targetFrameId !== opts.frameId) opts.onFrame(targetFrameId);
  };

  const showSoundingReading = (y: number | null) => {
    const reading = y === null ? null : soundingRead?.(y) ?? null;
    if (hosts.soundingReadout) {
      const node = elementFactory(owner);
      hosts.soundingReadout.replaceChildren(...(reading ? [reading.height, node('span', 'wg-read-air', reading.air),
        ...(reading.dew ? [node('span', 'wg-read-dew', reading.dew)] : []), ...(reading.wind ? [reading.wind] : [])]
        .flatMap((part, i) => i ? [' · ', part] : [part]) : []));
    }
    const cursor = hosts.sounding.querySelector('[data-sounding-cursor]');
    cursor?.setAttribute('visibility', reading ? 'visible' : 'hidden');
    if (reading) cursor?.setAttribute('transform', `translate(0 ${y})`);
  };

  let soundingTouch: { id: number; x: number; y: number } | null = null;
  const showSoundingAt = (event: PointerEvent) => {
    const svg = hosts.sounding.firstElementChild;
    if (!(svg instanceof SVGSVGElement)) return;
    const box = svg.getBoundingClientRect(), scale = box.height > 0 ? svg.viewBox.baseVal.height / box.height : 1;
    showSoundingReading((event.clientY - box.top) * scale);
  };
  const onSoundingDown = (event: PointerEvent) => {
    if (event.pointerType === 'touch') {
      soundingTouch = event.isPrimary === false ? null : { id: event.pointerId, x: event.clientX, y: event.clientY };
      return;
    }
    showSoundingAt(event);
  };
  const onSoundingMove = (event: PointerEvent) => {
    if (event.pointerType === 'touch') {
      if (soundingTouch?.id === event.pointerId && Math.hypot(event.clientX - soundingTouch.x, event.clientY - soundingTouch.y) > 10) {
        soundingTouch = null;
      }
      return;
    }
    showSoundingAt(event);
  };
  const onSoundingUp = (event: PointerEvent) => {
    if (event.pointerType !== 'touch') return;
    const start = soundingTouch;
    soundingTouch = null;
    if (start?.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 10) {
      showSoundingAt(event);
    }
  };
  const onSoundingCancel = (event: PointerEvent) => {
    if (soundingTouch?.id === event.pointerId) soundingTouch = null;
  };
  const onSoundingLeave = (event: PointerEvent) => {
    if (event.pointerType === 'mouse') showSoundingReading(soundingRest);
  };
  const ac = new AbortController(), sig = { signal: ac.signal };
  hosts.sounding.addEventListener('pointerdown', onSoundingDown, sig);
  hosts.sounding.addEventListener('pointermove', onSoundingMove, sig);
  hosts.sounding.addEventListener('pointerup', onSoundingUp, sig);
  hosts.sounding.addEventListener('pointercancel', onSoundingCancel, sig);
  hosts.sounding.addEventListener('pointerleave', onSoundingLeave, sig);

  const showMeteogramCursor = (validAt: string | null) => {
    const layer = hosts.meteogram.querySelector('[data-mg-cursor]');
    if (!layer || !meteogramState) return;
    const id = validAt === null ? undefined : data.frameIdByValidTime.get(validAt);
    layer.innerHTML = meteogramState.drawn.cursor(validAt, id !== undefined && !mapFrames.has(id));
  };

  const meteogramHourAt = (event: PointerEvent) => {
    const svg = hosts.meteogram.firstElementChild;
    if (!(svg instanceof SVGSVGElement) || !meteogramState) return null;
    const box = svg.getBoundingClientRect(), scale = box.width > 0 ? svg.viewBox.baseVal.width / box.width : 1;
    return meteogramState.drawn.hourAt((event.clientX - box.left) * scale);
  };
  const onMeteogramMove = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    const at = meteogramHourAt(event);
    if (at) showMeteogramCursor(at);
  };
  const restMeteogramCursor = () => showMeteogramCursor(currentPointValidTime());
  const onMeteogramLeave = (event: PointerEvent) => { if (event.pointerType === 'mouse') restMeteogramCursor(); };
  const onMeteogramUp = (event: PointerEvent) => { if (event.pointerType !== 'mouse') setTimeout(() => { if (!disposed) restMeteogramCursor(); }, 0); };
  const onMeteogramClick = (event: MouseEvent) => {
    const at = meteogramHourAt(event as PointerEvent);
    const id = at === null ? undefined : meteogramState?.hours.find(hour => hour.validAt === at)?.id;
    if (id && id !== opts.frameId) opts.onFrame(id);
  };
  const onMeteogramKeyDown = (event: KeyboardEvent) => {
    const hours = meteogramState?.hours;
    if (!hours?.length || event.altKey || event.ctrlKey || event.metaKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Home' || event.key === 'End') {
      const id = hours[event.key === 'Home' ? 0 : hours.length - 1]!.id;
      if (id !== opts.frameId) opts.onFrame(id);
      return;
    }
    const delta = event.key === 'ArrowLeft' ? -1 : 1, at = Date.parse(currentPointValidTime() ?? '');
    const next = delta > 0 ? hours.find(hour => Date.parse(hour.validAt) > at) : hours.findLast(hour => Date.parse(hour.validAt) < at);
    if (next) opts.onFrame(next.id); else stepHour(delta);
  };
  hosts.meteogram.addEventListener('pointermove', onMeteogramMove, sig);
  hosts.meteogram.addEventListener('pointerleave', onMeteogramLeave, sig);
  hosts.meteogram.addEventListener('pointerup', onMeteogramUp, sig);
  hosts.meteogram.addEventListener('pointercancel', restMeteogramCursor, sig);
  hosts.meteogram.addEventListener('click', onMeteogramClick, sig);
  hosts.meteogram.addEventListener('keydown', onMeteogramKeyDown, sig);

  const hostWidth = (el: HTMLElement, fallback: number) => Math.max(280, Math.floor(el.clientWidth || fallback));

  const height = heightSwitch(hosts.windgram, () => render(true));
  if (nativeProfiles) hosts.windgramTools?.prepend(height.button);
  const render = (heightOnly = false) => {
    if (disposed) return;
    const timeZone = data.forecast.site.timeZone;
    const units = opts.unitSystem;
    const theme = opts.theme;
    const southern = opts.point.lat < 0;
    const selectedValidAt = currentPointValidTime();
    const selectedDay = selectedValidAt ? localDateKey(selectedValidAt, timeZone) : undefined;
    const missingSelected = opts.frameId !== null && !data.loaded.has(opts.frameId) && manifestFrameById.has(opts.frameId);
    if (!heightOnly && !opts.loading && (missingSelected || (selectedDay !== undefined && dayIncomplete(selectedDay)))) {
      queueMicrotask(() => { if (!disposed) opts.onRequestFullHorizon?.(); });
    }
    const targetDayKey = selectedDay && data.days.has(selectedDay) ? selectedDay : data.days.keys().next().value;
    const dayHours = targetDayKey === undefined ? undefined : data.days.get(targetDayKey);
    const showChart = dayHours !== undefined && (data.hasSounding || (!opts.loading && data.hasValues));
    if (!showChart || targetDayKey === undefined) {
      height.button.hidden = true;
      mountedView = null;
      publishVisibleDays(null);
      return;
    }

    const effectiveMode: PointViewMode = supportsMultiDay && opts.viewMode === '3d' && data.daylightDayCount > 1 ? '3d' : '1d';
    let windowDays: readonly string[];
    if (effectiveMode === '3d') {
      const lit = new Set(daylightKeys(data));
      const keys = data.dayKeys.filter(key => lit.has(key) || key === targetDayKey);
      const win = resolveStitchedDayWindow(keys, {
        focusDayKey: targetDayKey,
        anchorStartKey: windowAnchorKey === null ? null : keys.find(key => key >= windowAnchorKey!) ?? windowAnchorKey,
        keepAnchor: false,
      });
      windowAnchorKey = win.windowDays[0] ?? null;
      windowDays = win.windowDays;
    } else {
      windowDays = [targetDayKey];
    }
    publishVisibleDays(windowDays);

    // 1. Windgram (or scalar fallback)
    if (!nativeProfiles) {
      if (!scalarUpdate || scalarFrameCount !== rawFrames.length) {
        scalarFrameCount = rawFrames.length;
        scalarUpdate = renderPointSeries(hosts.windgram, { frames: rawFrames }, build, {
          point: opts.point, frameId: opts.frameId, unitSystem: units,
          loading: opts.loading, onFrame: id => opts.onFrame(id),
        });
      } else {
        scalarUpdate(opts.frameId, units, opts.frameId, opts.loading);
      }
    } else {
      const widthPx = hostWidth(hosts.windgram, 820);
      wgWidth = hosts.windgram.clientWidth;
      if (opts.airspace !== cachedAirspaceRef) {
        cachedAirspaceRef = opts.airspace;
        cachedAirspaceKey = JSON.stringify(opts.airspace ?? []);
      }
      const airspaceKey = cachedAirspaceKey;
      let view: WindgramView;
      if (effectiveMode === '3d' || data.outlookDays.has(targetDayKey)) {
        const stitchDays = effectiveMode === '3d' ? windowDays : [targetDayKey];
        const frames = stitchDays.flatMap(d => (data.days.get(d) ?? []).map(h => data.loaded.get(h.id)));
        const key = `${stitchDays.join(',')}|${effectiveMode}|${data.bestDayKey ?? ''}|${units}|${widthPx}|${frames.length}|${data.siteTerrainKey}|${opts.launchM}|${airspaceKey}|${height.range}`;
        if (stitchedCache?.key !== key || stitchedCache.frames.some((frame, i) => frame !== frames[i])) {
          stitchedCache = {
            key, frames,
            view: buildStitchedWindgramView(data.forecast, {
              unitSystem: units, timeZone, widthPx, heightRange: height.range,
              launchM: opts.launchM, airspace: opts.airspace,
              dateKeys: stitchDays,
              selectedDateKey: effectiveMode === '3d' ? targetDayKey : null,
              bestDateKey: effectiveMode === '3d' ? data.bestDayKey : null,
              outlookDays: data.outlookDays, outlookChanges: data.outlookChanges,
            }),
          };
        }
        view = stitchedCache.view;
      } else {
        const frames = dayHours.map(h => data.loaded.get(h.id));
        const key = `${targetDayKey}|${units}|${widthPx}|${dayHours.length}|${data.siteTerrainKey}|${opts.launchM}|${airspaceKey}|${height.range}`;
        if (singleDayCache?.key !== key || singleDayCache.frames.some((frame, i) => frame !== frames[i])) {
          const baseOpts = { unitSystem: units, timeZone, widthPx, heightRange: height.range, launchM: opts.launchM, airspace: opts.airspace } as const;
          const daylight = buildWindgramView(data.forecast, { ...baseOpts, hours: { timeZone, dateKey: targetDayKey } });
          let full: WindgramView | undefined;
          singleDayCache = { key, frames, daylight, full: () => full ??= buildWindgramView(data.forecast, { ...baseOpts, hours: dayHours }) };
        }
        const visibleDayHours = singleDayCache.daylight.hours.filter(h => h.x >= singleDayCache!.daylight.left && h.x <= singleDayCache!.daylight.left + singleDayCache!.daylight.plotWidth);
        view = visibleDayHours.length >= Math.min(2, dayHours.length) && visibleDayHours.length > 0 ? singleDayCache.daylight : singleDayCache.full();
      }

      const selectedInChart = findVisibleChartHourIndex(view, selectedValidAt) >= 0;
      let offChartReadout: string | null = null;
      if (!selectedInChart && selectedValidAt !== null && effectiveMode === '1d' && singleDayCache) {
        const fullView = singleDayCache.full();
        const fullIdx = fullView.hours.findIndex(hour => hour.validAt === selectedValidAt);
        if (fullIdx >= 0) offChartReadout = formatHourReadout(fullView, fullIdx, units);
      }
      if (!mounted) {
        mounted = mountWindgram(hosts.windgram, {
          view, idPrefix, readout: srReadout, selectedValidAt, offChartReadout, theme,
          onStepHour: stepHour,
          onSelectDay: dateKey => { opts.onViewModeChange?.('1d'); selectDay(dateKey); },
          onZoomMode: (direction, dateKey) => {
            if (direction === 'in') { opts.onViewModeChange?.('1d'); if (dateKey) selectDay(dateKey); }
            else opts.onViewModeChange?.('3d');
          },
          onCanSnapToTol: canSnap => opts.onCanSnapToTol?.(canSnap),
          onSelectHour: validAt => {
            const id = data.frameIdByValidTime.get(validAt);
            if (id) opts.onFrame(id);
          },
        });
      } else {
        if (mountedView !== view || mountedTheme !== theme) mounted.update(view, theme);
        mounted.select(selectedValidAt, offChartReadout);
      }
      if (mountedView !== view) height.sync();
      mountedView = view;
      mountedTheme = theme;

      const marks = { usesDsm, southernHemisphere: southern, storms, ...windgramKeyMarks(view) };
      const nextWgKey = `${units}|${southern ? 'S' : 'N'}|${theme}|${marks.airspace}|${marks.noGo}|${marks.night}`;
      if (hosts.windgramKey && wgKeySig !== nextWgKey) {
        hosts.windgramKey.innerHTML = renderWindgramKey(units, marks, theme);
        wgKeySig = nextWgKey;
      }
    }

    if (heightOnly) return;

    // 2. Meteogram
    {
      const width = hostWidth(hosts.meteogram, 820);
      const height = Math.max(360, Math.min(480, Math.round(width * 0.48)));
      mgWidth = hosts.meteogram.clientWidth;
      const span = windowDays.map(key => ({ key, hours: manifestCalendar.days.get(key) ?? data.days.get(key) ?? [] }));
      const hours = span.flatMap(day => day.hours);
      const frames = hours.map(hour => data.loaded.get(hour.id));
      const key = `${span.map(day => day.key).join(',')}|${hours.length}|${width}|${height}|${units}|${theme}|${data.siteTerrainKey}`;
      if (meteogramState?.key !== key || meteogramState.frames.some((frame, i) => frame !== frames[i])) {
        const drawn = renderMeteogram({
          hours: data.forecast.hours,
          axis: hours.map(hour => hour.validAt),
          days: span.map(day => ({ key: day.key, daylight: daylightForDate(data.forecast, day.key, timeZone) })),
          timeZone, width, height, system: units, theme, southernHemisphere: southern,
          frame: validAt => data.loaded.get(data.frameIdByValidTime.get(validAt) ?? ''),
          build, idPrefix: `${idPrefix}-mg`,
          capeFactor: data.forecast.semantics.capeFactor,
        });
        hosts.meteogram.innerHTML = drawn.svg;
        const drawnHours = new Set(drawn.hours);
        meteogramState = { drawn, key, hours: hours.filter(hour => drawnHours.has(hour.validAt)), frames };
      }
      showMeteogramCursor(selectedValidAt);
      if (selectedValidAt && hosts.meteogram === owner.activeElement) {
        srReadout.textContent = meteogramState.drawn.readout(selectedValidAt);
      }
      const nextMgKey = `${units}|${theme}|${southern ? 'S' : 'N'}`;
      if (hosts.meteogramKey && mgKeySig !== nextMgKey) {
        hosts.meteogramKey.innerHTML = meteogramKeyMarkup(data.forecast.semantics, units, southern, theme);
        mgKeySig = nextMgKey;
      }
    }

    // 3. Sounding (Skew-T)
    {
      const forecastByValidAt = new Map(data.forecast.hours.map(item => [item.validAt, item]));
      const present = dayHours
        .map(hour => forecastByValidAt.get(hour.validAt))
        .filter((hour): hour is PublishedForecastHour => hour !== undefined);
      const dayFrames = dayHours.map(hour => data.loaded.get(hour.id));
      const hasSounding = nativeProfiles && present.some(hour => hour.levels.length > 0);
      opts.onSoundingAvailable?.(hasSounding);
      if (hasSounding) {
        const index = present.findIndex(hour => hour.validAt === selectedValidAt);
        const label = selectedValidAt ? soundingHourLabel(selectedValidAt, timeZone) : '';
        if (hosts.soundingHour) hosts.soundingHour.textContent = label;
        const width = hostWidth(hosts.sounding, 620);
        const height = Math.max(280, Math.min(440, Math.round(width * 0.62)));
        sndWidth = hosts.sounding.clientWidth;
        const nextSndKey = `${targetDayKey}|${selectedValidAt ?? ''}|${present.length}|${width}|${height}|${units}|${theme}|${data.siteTerrainKey}`;
        const framesChanged = soundingFrames.length !== dayFrames.length || soundingFrames.some((frame, i) => frame !== dayFrames[i]);
        if (soundingKey !== nextSndKey || framesChanged) {
          const drawn = renderSounding({
            hours: present, index: index >= 0 ? index : 0, width, height, system: units, southern, theme, label,
            daylight: daylightForDate(data.forecast, targetDayKey, timeZone),
            capeFactor: data.forecast.semantics.capeFactor,
            idPrefix: `${idPrefix}-sd`,
          });
          hosts.sounding.innerHTML = drawn.svg;
          soundingRead = drawn.readAt;
          soundingRest = drawn.restY;
          soundingKey = nextSndKey;
          soundingFrames = dayFrames;
          showSoundingReading(soundingRest);
        }
        const nextKeySig = `${theme}|${units}|${southern}|${storms}`;
        if (hosts.soundingKey && sndKeySig !== nextKeySig) {
          hosts.soundingKey.innerHTML = soundingKeyMarkup(theme, units, southern, storms);
          sndKeySig = nextKeySig;
        }
      } else {
        soundingRead = null;
        soundingRest = null;
        soundingKey = '';
        soundingFrames = [];
        if (hosts.soundingHour) hosts.soundingHour.textContent = '';
        if (hosts.soundingReadout) hosts.soundingReadout.textContent = '';
        hosts.sounding.replaceChildren();
      }
    }
  };

  const ensureMultiDay = () => {
    if (supportsMultiDay && opts.viewMode === '3d' && data.dayKeys.length < Math.min(DEFAULT_MULTI_DAY_SPAN, manifestCalendar.dayKeys.length)) opts.onRequestFullHorizon?.();
  };
  ensureMultiDay();
  render();

  const onResize = () => {
    if (disposed) return;
    if (
      (hosts.windgram.clientWidth > 0 && hosts.windgram.clientWidth !== wgWidth)
      || (hosts.meteogram.clientWidth > 0 && hosts.meteogram.clientWidth !== mgWidth)
      || (hosts.sounding.clientWidth > 0 && hosts.sounding.clientWidth !== sndWidth)
    ) {
      render();
    }
  };
  browser?.addEventListener('resize', onResize, sig);
  const observer = browser?.ResizeObserver ? new browser.ResizeObserver(onResize) : null;
  observer?.observe(hosts.windgram);
  observer?.observe(hosts.meteogram);
  observer?.observe(hosts.sounding);

  return {
    refresh(nextInput, nextOptions) {
      if (disposed) return;
      opts = nextOptions;
      rawFrames = nextInput.frames;
      data = derive(nextInput, nextOptions);
      ensureMultiDay();
      render();
    },
    selectDay,
    stepHour,
    snapToTol() { mounted?.snapToTol(); },
    dispose() {
      if (disposed) return;
      disposed = true;
      publishVisibleDays(null);
      ac.abort();
      observer?.disconnect();
      mounted?.dispose();
      mounted = null;
      height.button.remove();
      hosts.windgram.replaceChildren();
      hosts.windgramKey?.replaceChildren();
      hosts.meteogram.replaceChildren();
      hosts.meteogramKey?.replaceChildren();
      hosts.sounding.replaceChildren();
      hosts.soundingKey?.replaceChildren();
      if (hosts.soundingHour) hosts.soundingHour.textContent = '';
      if (hosts.soundingReadout) hosts.soundingReadout.textContent = '';
      srReadout.remove();
    },
  };
}
