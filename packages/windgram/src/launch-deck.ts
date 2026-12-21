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
import { localDateKey } from './internal-meteo.ts';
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
import { soundingClock } from './windgram-format.ts';
import { daylightForDate } from './windgram-time-axis.ts';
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
/** Mounts synchronized Windgram, Meteogram and Skew-T Sounding charts into `hosts` for one pinned build. */
export function mountLaunchDeck(
  hosts: LaunchDeckHosts,
  initialInput: PointWindgramInput,
  build: PinnedBuild,
  initialOptions: LaunchDeckOptions,
): LaunchDeckController {
  let hourLabel: Intl.DateTimeFormat | undefined;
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
  const widths = new Map<HTMLElement, number>();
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

  const frameOf = (hour: DayHour) => data.loaded.get(hour.id);
  const framesChanged = (before: readonly (PointFrame | undefined)[], after: readonly (PointFrame | undefined)[]) =>
    before.length !== after.length || before.some((frame, i) => frame !== after[i]);

  const currentPointValidTime = () => opts.frameId === null ? null : manifestFrameById.get(opts.frameId)?.validTime ?? null;

  const adjacent = (hours: readonly DayHour[], delta: -1 | 1) => {
    const at = Date.parse(currentPointValidTime() ?? '');
    return delta > 0 ? hours.find(hour => Date.parse(hour.validAt) > at) : hours.findLast(hour => Date.parse(hour.validAt) < at);
  };
  const stepHour = (delta: -1 | 1) => {
    if (disposed) return;
    const next = adjacent(navigableDayHours(data, data.forecast, data.forecast.site.timeZone), delta);
    if (next) opts.onFrame(next.id);
  };

  const dayIncomplete = (dayKey: string) => (manifestCalendar.days.get(dayKey) ?? []).some(hour => !data.loaded.has(hour.id));

  const selectDay = (targetDayKey: string) => {
    const incomplete = dayIncomplete(targetDayKey);
    const dayHours = manifestCalendar.days.get(targetDayKey);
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

  const focusDay = (key?: string) => {
    opts.onViewModeChange?.('1d');
    if (key) selectDay(key);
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

  let soundingTouch: PointerEvent | null = null;
  const showSoundingAt = (event: PointerEvent) => {
    const svg = hosts.sounding.firstElementChild;
    if (!(svg instanceof SVGSVGElement)) return;
    const box = svg.getBoundingClientRect(), scale = box.height > 0 ? svg.viewBox.baseVal.height / box.height : 1;
    showSoundingReading((event.clientY - box.top) * scale);
  };
  const ac = new AbortController(), sig = { signal: ac.signal };
  const onSoundingPointer = (event: PointerEvent) => {
    if (event.type === 'pointercancel') {
      if (soundingTouch?.pointerId === event.pointerId) soundingTouch = null;
      return;
    }
    if (event.pointerType !== 'touch') {
      if (event.type === 'pointermove' || event.type === 'pointerdown') showSoundingAt(event);
      return;
    }
    if (event.type === 'pointerdown') {
      soundingTouch = event.isPrimary === false ? null : event;
      return;
    }
    const start = soundingTouch;
    if (start?.pointerId !== event.pointerId) return;
    const moved = Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > 10;
    if (moved || event.type !== 'pointermove') soundingTouch = null;
    if (!moved && event.type === 'pointerup') showSoundingAt(event);
  };
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const) {
    hosts.sounding.addEventListener(type, onSoundingPointer, sig);
  }
  hosts.sounding.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse') showSoundingReading(soundingRest);
  }, sig);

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
    const delta = event.key === 'ArrowLeft' ? -1 : 1;
    const next = adjacent(hours, delta);
    if (next) opts.onFrame(next.id); else stepHour(delta);
  };
  hosts.meteogram.addEventListener('pointermove', onMeteogramMove, sig);
  hosts.meteogram.addEventListener('pointerleave', onMeteogramLeave, sig);
  hosts.meteogram.addEventListener('pointerup', onMeteogramUp, sig);
  hosts.meteogram.addEventListener('pointercancel', restMeteogramCursor, sig);
  hosts.meteogram.addEventListener('click', onMeteogramClick, sig);
  hosts.meteogram.addEventListener('keydown', onMeteogramKeyDown, sig);

  const hostWidth = (el: HTMLElement, fallback = 820) => {
    const width = el.clientWidth;
    widths.set(el, width);
    return Math.max(280, width || fallback);
  };

  const height = heightSwitch(hosts.windgram, () => render(true));
  if (nativeProfiles) hosts.windgramTools?.prepend(height.button);
  const render = (heightOnly = false) => {
    if (disposed) return;
    const { forecast, siteTerrainKey } = data;
    const { timeZone } = forecast.site;
    const { unitSystem: units, theme } = opts;
    const southern = opts.point.lat < 0;
    const keySig = `${units}|${theme}|${southern}`;
    const selectedValidAt = currentPointValidTime();
    const selectedDay = selectedValidAt ? localDateKey(selectedValidAt, timeZone) : undefined;
    if (!heightOnly && !opts.loading && selectedDay && dayIncomplete(selectedDay)) {
      queueMicrotask(() => { if (!disposed) opts.onRequestFullHorizon?.(); });
    }
    const targetDayKey = selectedDay && data.days.has(selectedDay) ? selectedDay : data.dayKeys[0];
    const dayHours = targetDayKey && data.days.get(targetDayKey);
    if (!dayHours || (!data.hasSounding && (opts.loading || !data.hasValues))) {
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
      const widthPx = hostWidth(hosts.windgram);
      if (opts.airspace !== cachedAirspaceRef) {
        cachedAirspaceRef = opts.airspace;
        cachedAirspaceKey = JSON.stringify(opts.airspace ?? []);
      }
      const common = { unitSystem: units, timeZone, widthPx, heightRange: height.range, launchM: opts.launchM, airspace: opts.airspace };
      const viewKey = `${windowDays.join(',')}|${units}|${widthPx}|${siteTerrainKey}|${opts.launchM}|${cachedAirspaceKey}|${height.range}`;
      let view: WindgramView;
      if (effectiveMode === '3d' || data.outlookDays.has(targetDayKey)) {
        const frames = windowDays.flatMap(d => (data.days.get(d) ?? []).map(frameOf));
        const key = `${viewKey}|${effectiveMode}|${data.bestDayKey ?? ''}`;
        if (stitchedCache?.key !== key || framesChanged(stitchedCache.frames, frames)) {
          stitchedCache = {
            key, frames,
            view: buildStitchedWindgramView(forecast, {
              ...common, dateKeys: windowDays,
              selectedDateKey: effectiveMode === '3d' ? targetDayKey : null,
              bestDateKey: effectiveMode === '3d' ? data.bestDayKey : null,
              outlookDays: data.outlookDays, outlookChanges: data.outlookChanges,
            }),
          };
        }
        view = stitchedCache.view;
      } else {
        const frames = dayHours.map(frameOf);
        if (singleDayCache?.key !== viewKey || framesChanged(singleDayCache.frames, frames)) {
          const daylight = buildWindgramView(forecast, { ...common, hours: { timeZone, dateKey: targetDayKey } });
          let full: WindgramView | undefined;
          singleDayCache = { key: viewKey, frames, daylight, full: () => full ??= buildWindgramView(forecast, { ...common, hours: dayHours }) };
        }
        const { daylight, full } = singleDayCache;
        const visible = daylight.hours.filter(h => h.x >= daylight.left && h.x <= daylight.left + daylight.plotWidth);
        view = visible.length >= Math.min(2, dayHours.length) ? daylight : full();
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
          onSelectDay: focusDay,
          onZoomMode: (direction, dateKey) => direction === 'in' ? focusDay(dateKey) : opts.onViewModeChange?.('3d'),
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
      const nextWgKey = `${keySig}|${marks.airspace}|${marks.noGo}|${marks.night}`;
      if (hosts.windgramKey && wgKeySig !== nextWgKey) {
        hosts.windgramKey.innerHTML = renderWindgramKey(units, marks, theme);
        wgKeySig = nextWgKey;
      }
    }

    if (heightOnly) return;

    // 2. Meteogram
    {
      const width = hostWidth(hosts.meteogram);
      const height = Math.max(360, Math.min(480, Math.round(width * 0.48)));
      const hours = windowDays.flatMap(key => manifestCalendar.days.get(key) ?? []);
      const frames = hours.map(frameOf);
      const loading = Boolean(opts.loading) && frames.includes(undefined);
      const key = `${windowDays.join(',')}|${width}|${units}|${theme}|${siteTerrainKey}|${loading}`;
      if (meteogramState?.key !== key || framesChanged(meteogramState.frames, frames)) {
        const drawn = renderMeteogram({
          hours: forecast.hours,
          loading,
          axis: hours.map(hour => hour.validAt),
          days: windowDays.map(key => ({ key, daylight: daylightForDate(forecast, key, timeZone) })),
          timeZone, width, height, system: units, theme, southernHemisphere: southern,
          frame: validAt => data.loaded.get(data.frameIdByValidTime.get(validAt) ?? ''),
          build, idPrefix: `${idPrefix}-mg`,
          capeFactor: forecast.semantics.capeFactor,
        });
        hosts.meteogram.innerHTML = drawn.svg;
        const drawnHours = new Set(drawn.hours);
        meteogramState = { drawn, key, hours: hours.filter(hour => drawnHours.has(hour.validAt)), frames };
      }
      showMeteogramCursor(selectedValidAt);
      if (selectedValidAt && hosts.meteogram === owner.activeElement) {
        srReadout.textContent = meteogramState.drawn.readout(selectedValidAt);
      }
      if (hosts.meteogramKey && mgKeySig !== keySig) {
        hosts.meteogramKey.innerHTML = meteogramKeyMarkup(forecast.semantics, units, southern, theme);
        mgKeySig = keySig;
      }
    }

    // 3. Sounding (Skew-T)
    {
      const dayTimes = new Set(dayHours.map(hour => hour.validAt));
      const present = forecast.hours.filter(hour => dayTimes.has(hour.validAt));
      const dayFrames = dayHours.map(frameOf);
      const hasSounding = nativeProfiles && present.some(hour => hour.levels.length > 0);
      opts.onSoundingAvailable?.(hasSounding);
      if (hasSounding) {
        const index = present.findIndex(hour => hour.validAt === selectedValidAt);
        const label = selectedValidAt ? (hourLabel ??= soundingClock(timeZone)).format(Date.parse(selectedValidAt)) : '';
        if (hosts.soundingHour) hosts.soundingHour.textContent = label;
        const width = hostWidth(hosts.sounding, 620);
        const height = Math.max(280, Math.min(440, Math.round(width * 0.62)));
        const nextSndKey = `${targetDayKey}|${selectedValidAt ?? ''}|${width}|${units}|${theme}|${siteTerrainKey}`;
        if (soundingKey !== nextSndKey || framesChanged(soundingFrames, dayFrames)) {
          const drawn = renderSounding({
            hours: present, index: index >= 0 ? index : 0, width, height, system: units, southern, theme, label,
            daylight: daylightForDate(forecast, targetDayKey, timeZone),
            capeFactor: forecast.semantics.capeFactor,
            idPrefix: `${idPrefix}-sd`,
          });
          hosts.sounding.innerHTML = drawn.svg;
          soundingRead = drawn.readAt;
          soundingRest = drawn.restY;
          soundingKey = nextSndKey;
          soundingFrames = dayFrames;
          showSoundingReading(soundingRest);
        }
        if (hosts.soundingKey && sndKeySig !== keySig) {
          hosts.soundingKey.innerHTML = soundingKeyMarkup(theme, units, southern, storms);
          sndKeySig = keySig;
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

  const charts = [hosts.windgram, hosts.meteogram, hosts.sounding];
  const onResize = () => {
    if (charts.some(el => el.clientWidth > 0 && el.clientWidth !== widths.get(el))) render();
  };
  browser?.addEventListener('resize', onResize, sig);
  const observer = browser?.ResizeObserver ? new browser.ResizeObserver(onResize) : null;
  for (const chart of charts) observer?.observe(chart);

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
      for (const el of [...charts, hosts.windgramKey, hosts.meteogramKey, hosts.soundingKey, hosts.soundingHour, hosts.soundingReadout]) el?.replaceChildren();
      srReadout.remove();
    },
  };
}
