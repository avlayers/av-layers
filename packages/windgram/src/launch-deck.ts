// Stacked launch-page chart controller: renders Windgram, Meteogram and Sounding (Skew-T) together from one forecast series.

import {
  unitsKey,
  type GeoPoint,
  type PinnedBuild,
  type PointFrame,
  type DisplayUnits,
} from '@av/client';
import { localDateKey } from './internal-meteo.ts';
import { meteogramKeyMarkup, renderMeteogram, type Meteogram } from './meteogram.ts';
import { clamp } from '@av/air/math';
import { createPointCharts, windgramHeight, type PointGround } from './point-charts.ts';
import { pickRepresentativeFrameInDay, type DayHour } from './point-calendar.ts';
import { nextBoundaryFrame, preparePointData, type PointWindgramInput } from './point-data.ts';
import {
  DEFAULT_MULTI_DAY_SPAN,
  resolveInitialWindowStartKey,
  resolveStitchedDayWindow,
  type PointViewMode,
} from './point-view-mode.ts';
import { soundingKeyMarkup, windgramKeyMarkup } from './windgram-key.ts';
import type { WindgramTheme } from './windgram-theme.ts';
import { daylightForDate, windgramClock } from './windgram-time-axis.ts';

interface LaunchDeckHosts {
  readonly windgram: HTMLElement;
  readonly windgramKey?: HTMLElement | null;
  readonly meteogram: HTMLElement;
  readonly meteogramKey?: HTMLElement | null;
  readonly sounding: HTMLElement;
  readonly soundingHour?: HTMLElement | null;
  readonly soundingKey?: HTMLElement | null;
}

interface LaunchDeckOptions extends PointGround {
  readonly point: GeoPoint;
  readonly frameId: string | null;
  readonly unitSystem: DisplayUnits;
  readonly theme: WindgramTheme;
  readonly timeZone?: string;
  readonly totalFrames?: number;
  readonly loading?: boolean;
  readonly viewMode: PointViewMode;
  readonly onFrame: (id: string) => void;
  readonly onViewModeChange?: (mode: PointViewMode) => void;
  readonly onRequestFullHorizon?: () => void;
  readonly onVisibleDaysChange?: (days: readonly string[] | null) => void;
  readonly onSoundingAvailable?: (available: boolean) => void;
  /** Heights count from the launch: the page's switch, which a tap on the scale sets too. */
  readonly above?: boolean;
  readonly onAboveChange?: (above: boolean) => void;
}

export interface LaunchDeckController {
  refresh(input: PointWindgramInput, options: LaunchDeckOptions): void;
  selectDay(dayKey: string): void;
  stepHour(delta: -1 | 1): void;
  dispose(): void;
}

/** The least and the greatest height of the Sounding, px, as launches.css reserves it. */
const SOUNDING_H = [340, 440] as const;
let nextDeckId = 0;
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
  const { site, manifestCalendar, daylightKeys, supportsMultiDay, mapFrames, isSettled, selection, derive } =
    preparePointData(build, initialInput, initialOptions);

  const srReadout = owner.createElement('p');
  srReadout.className = 'sr-only';
  srReadout.setAttribute('role', 'status');
  hosts.windgram.parentElement?.append(srReadout);

  let data = derive(initialInput, initialOptions);
  let opts = initialOptions;
  const todayLocalKey = localDateKey(new Date().toISOString(), site.timeZone);
  let windowAnchorKey: string | null = resolveInitialWindowStartKey(manifestCalendar.dayKeys, todayLocalKey);
  let lastPublishedDaysKey = '';
  const keySigs = new WeakMap<Element, string>();
  const setKey = (el: Element | null | undefined, sig: string, html: () => string) => {
    if (el && keySigs.get(el) !== sig) { el.innerHTML = html(); keySigs.set(el, sig); }
  };
  let wgWidth = 0, mgWidth = 0, sndWidth = 0;
  let meteogramState: { drawn: Meteogram; key: string; hours: readonly DayHour[]; frames: readonly (PointFrame | undefined)[] } | null = null;
  let disposed = false;

  const publishVisibleDays = (days: readonly string[] | null) => {
    const key = days ? days.join(',') : '';
    if (key === lastPublishedDaysKey) return;
    lastPublishedDaysKey = key;
    opts.onVisibleDaysChange?.(days);
  };

  const currentPointValidTime = () => selection.frame(data, opts.frameId)?.validTime ?? null;
  const selectFrame = (id: string | null | undefined) => {
    if (!disposed && id && id !== opts.frameId) opts.onFrame(id);
  };
  const selectDay = (dayKey: string) => {
    if (disposed) return;
    const { partial, hours } = selection.dayHours(data, dayKey);
    if (!hours?.length) return;
    if (partial) opts.onRequestFullHorizon?.();
    selectFrame(pickRepresentativeFrameInDay(hours, currentPointValidTime(), site.timeZone));
  };

  const stepHour = (delta: -1 | 1) => {
    if (disposed || !data.frames.length) return;
    selectFrame(selection.step(data, opts.frameId, delta));
  };

  const charts = createPointCharts(
    { windgram: hosts.windgram, sounding: hosts.sounding, status: srReadout }, build, initialOptions.point, site.timeZone, isSettled,
    {
      onFrame: selectFrame,
      step: stepHour,
      openDay: dateKey => { opts.onViewModeChange?.('1d'); selectDay(dateKey); },
      showDays: () => opts.onViewModeChange?.('3d'),
      onAbove: above => {
        // Kept here too, so a redraw before the page answers keeps the tap.
        opts = { ...opts, above };
        opts.onAboveChange?.(above);
      },
    },
  );

  const ac = new AbortController(), sig = { signal: ac.signal };
  const listen = (el: HTMLElement, handlers: Record<string, (event: never) => void>) => {
    for (const [type, fn] of Object.entries(handlers)) el.addEventListener(type, fn as EventListener, sig);
  };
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
    if (at !== null) selectFrame(meteogramState?.hours.find(hour => hour.validAt === at)?.id);
  };
  const onMeteogramKeyDown = (event: KeyboardEvent) => {
    const hours = meteogramState?.hours;
    if (!hours?.length || event.altKey || event.ctrlKey || event.metaKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    selectFrame(selection.meteogram(data, opts.frameId, hours, event.key));
  };
  listen(hosts.meteogram, { pointermove: onMeteogramMove, pointerleave: onMeteogramLeave, pointerup: onMeteogramUp, pointercancel: restMeteogramCursor, click: onMeteogramClick, keydown: onMeteogramKeyDown });

  const hostWidth = (el: HTMLElement, fallback: number) => Math.max(280, Math.floor(el.clientWidth || fallback));
  const sameFrames = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((v, i) => v === b[i]);
  const render = () => {
    if (disposed) return;
    const timeZone = data.forecast.site.timeZone;
    const units = opts.unitSystem, unitKey = unitsKey(units);
    const theme = opts.theme;
    const southern = opts.point.lat < 0;
    const selectedValidAt = currentPointValidTime();
    const selectedDay = selectedValidAt ? localDateKey(selectedValidAt, timeZone) : undefined;
    if (!opts.loading && selection.needsHorizon(data, opts.frameId, selectedDay)) {
      queueMicrotask(() => { if (!disposed) opts.onRequestFullHorizon?.(); });
    }
    const targetDayKey = selectedDay && data.days.has(selectedDay) ? selectedDay : data.days.keys().next().value;
    const dayHours = targetDayKey === undefined ? undefined : data.days.get(targetDayKey);
    const showChart = dayHours !== undefined && (data.hasSounding || (!opts.loading && data.hasValues));
    if (!showChart || targetDayKey === undefined) {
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

    // 1. Windgram
    {
      const width = hostWidth(hosts.windgram, 820);
      wgWidth = hosts.windgram.clientWidth;
      charts.update({ ...opts, data, loading: Boolean(opts.loading), units, days: windowDays, selected: selectedValidAt });
      charts.windgram(width, windgramHeight(width));
      setKey(hosts.windgramKey, `${unitKey}|${theme}`, () => windgramKeyMarkup(units, theme, southern));
    }

    // 2. Meteogram
    {
      const width = hostWidth(hosts.meteogram, 820);
      const height = Math.max(360, Math.min(480, Math.round(width * 0.48)));
      mgWidth = hosts.meteogram.clientWidth;
      const span = windowDays.map(key => ({ key, hours: manifestCalendar.days.get(key) ?? data.days.get(key) ?? [] }));
      const hours = span.flatMap(day => day.hours);
      const frames = hours.map(hour => data.loaded.get(hour.id));
      const loading = Boolean(opts.loading) && frames.includes(undefined);
      const cachedFrames = [...frames, nextBoundaryFrame(data, windowDays)];
      const key = `${span.map(day => day.key).join(',')}|${hours.length}|${width}|${height}|${unitKey}|${theme}|${data.siteTerrainKey}|${loading}|${opts.launch?.altitude}`;
      if (meteogramState?.key !== key || !sameFrames(meteogramState.frames, cachedFrames)) {
        const drawn = renderMeteogram({
          hours: data.forecast.hours,
          loading,
          axis: hours.map(hour => hour.validAt),
          days: span.map(day => ({ key: day.key, daylight: daylightForDate(data.forecast, day.key, timeZone) })),
          timeZone, width, height, system: units, theme, southernHemisphere: southern,
          frame: validAt => data.loaded.get(data.frameIdByValidTime.get(validAt) ?? ''),
          build, idPrefix: `${idPrefix}-mg`,
          capeFactor: data.forecast.semantics.capeFactor,
          siteM: opts.launch?.altitude ?? null,
        });
        hosts.meteogram.innerHTML = drawn.svg;
        const drawnHours = new Set(drawn.hours);
        meteogramState = { drawn, key, hours: hours.filter(hour => drawnHours.has(hour.validAt)), frames: cachedFrames };
      }
      showMeteogramCursor(selectedValidAt);
      if (selectedValidAt && hosts.meteogram === owner.activeElement) {
        srReadout.textContent = meteogramState.drawn.readout(selectedValidAt);
      }
      setKey(hosts.meteogramKey, `${unitKey}|${theme}|${southern}`, () => meteogramKeyMarkup(data.forecast.semantics, units, southern, theme));
    }

    // 3. Sounding
    const hasSounding = dayHours.some(({ id }) => (data.loaded.get(id)?.profile?.levels.length ?? 0) > 0);
    opts.onSoundingAvailable?.(hasSounding);
    if (hosts.soundingHour) hosts.soundingHour.textContent = hasSounding && selectedValidAt ? windgramClock(timeZone).weekdayTime(selectedValidAt) : '';
    if (!hasSounding) return;
    const width = hostWidth(hosts.sounding, 620);
    sndWidth = hosts.sounding.clientWidth;
    charts.sounding(width, clamp(Math.round(width * 0.62), ...SOUNDING_H));
    setKey(hosts.soundingKey, `${unitKey}|${theme}`, () => soundingKeyMarkup(units, theme));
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
  for (const el of [hosts.windgram, hosts.meteogram, hosts.sounding]) observer?.observe(el);

  return {
    refresh(nextInput, nextOptions) {
      if (disposed) return;
      opts = nextOptions;
      data = derive(nextInput, nextOptions);
      ensureMultiDay();
      render();
    },
    selectDay,
    stepHour,
    dispose() {
      if (disposed) return;
      disposed = true;
      publishVisibleDays(null);
      ac.abort();
      observer?.disconnect();
      charts.dispose();
      for (const el of [hosts.windgram, hosts.windgramKey, hosts.meteogram, hosts.meteogramKey, hosts.sounding, hosts.soundingKey]) el?.replaceChildren();
      if (hosts.soundingHour) hosts.soundingHour.textContent = '';
      srReadout.remove();
    },
  };
}
