import { sunriseSunsetInRange } from '@av/solar';
import { zoneDateKey } from '@av/client';
import { localDayGroups, localTimeFromMs, type DayGroup } from './day-scale';
import { solarRibbonStops } from './solar-day';
import { buildWeekScale, localMs, nextDay, type DayLight, type WeekScale } from './week-scale';
import type { TimelineFrame } from './timeline-model';
import { lruSet } from '../../platform/lru';

/**
 * The frames the timeline offers, grouped into local days, with the selected frame, the frame last
 * delivered to the scene, and the map centre that colours each day.
 */
export interface FrameWindow {
  readonly frames: readonly TimelineFrame[];
  /** Each frame's valid time in ms, ascending with `frames`. */
  readonly framesMs: readonly number[];
  readonly days: readonly DayGroup[];
  /** Bumped whenever `frames` is replaced. */
  readonly revision: number;
  /** IANA zone the days, clocks and solar ribbon use. */
  readonly timeZone: string;
  /** Frame the track shows; leads `sceneIndex` during a gesture. */
  selectedIndex: number;
  /** Frame last delivered through `onSelect` or confirmed by `update`. */
  sceneIndex: number;
  disabled: boolean;
  /** True when the controls cannot act: disabled or no frames. */
  off(): boolean;
  selectedDay(): string;
  selectedGroup(): DayGroup | undefined;
  selectedMinute(): number | null;
  /** True when `next` has the same ids and valid times as `frames`. */
  sameFrames(next: readonly TimelineFrame[]): boolean;
  setFrames(next: readonly TimelineFrame[]): void;
  /** Regroups days; returns whether the grouping changed. */
  syncDays(): boolean;
  setTimeZone(next: string): boolean;
  setCenter(latitude: number, longitude: number): boolean;
  /** Rounded centre used in paint cache keys. */
  centerKey(): string;
  /** The sky ribbon at the centre on `day`; null without a centre. */
  daySky(day: string): DaySky | null;
  /** Sunrise and sunset at the centre on `day`; null when the whole day is open (polar, or no centre). */
  dayLight(day: string): DayLight | null;
  weekScale(width: number): WeekScale;
  clearSolar(): void;
}


interface FrameWindowOptions { timeZone?: string | undefined; latitude?: number | undefined; longitude?: number | undefined }

const SOLAR_CACHE_DAYS = 24;

export function createFrameWindow(options: FrameWindowOptions): FrameWindow {
  let frames: readonly TimelineFrame[] = [], framesMs: number[] = [], days: DayGroup[] = [], daySignature = '', revision = 0;
  let timeZone = options.timeZone || 'UTC';
  let latitude = Number.isFinite(options.latitude) ? options.latitude! : Number.NaN;
  let longitude = Number.isFinite(options.longitude) ? options.longitude! : Number.NaN;
  let hasCenter = Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90;
  const solarCache = new Map<string, DaySky | null>();
  const lightCache = new Map<string, DayLight | null>();

  const win: FrameWindow = {
    get frames() { return frames; },
    get framesMs() { return framesMs; },
    get days() { return days; },
    get revision() { return revision; },
    get timeZone() { return timeZone; },
    selectedIndex: -1,
    sceneIndex: -1,
    disabled: false,
    off: () => win.disabled || !frames.length,
    selectedDay: () => win.selectedIndex >= 0 ? zoneDateKey(Date.parse(frames[win.selectedIndex]!.validTime), timeZone) : '',
    selectedGroup() {
      const day = win.selectedDay();
      return days.find(group => group.day === day && group.indices.length) ?? days.find(group => group.indices.length);
    },
    selectedMinute() {
      const frame = win.selectedIndex >= 0 ? frames[win.selectedIndex] : undefined;
      const local = frame ? localTimeFromMs(Date.parse(frame.validTime), timeZone) : null;
      return local ? local.hour * 60 + local.minute : null;
    },
    sameFrames: next => next.length === frames.length && next.every((frame, index) => frame.id === frames[index]?.id && frame.validTime === frames[index]?.validTime),
    setFrames(next) {
      frames = next.slice();
      framesMs = frames.map(frame => Date.parse(frame.validTime));
      revision++;
    },
    syncDays() {
      const next = localDayGroups(frames, timeZone);
      const signature = next.map(group => `${group.day}:${group.indices.join('.')}`).join('|');
      if (signature === daySignature) return false;
      days = next;
      daySignature = signature;
      return true;
    },
    setTimeZone(next) {
      if (!next || next === timeZone) return false;
      timeZone = next;
      solarCache.clear();
      lightCache.clear();
      return true;
    },
    setCenter(nextLatitude, nextLongitude) {
      if (!Number.isFinite(nextLatitude) || !Number.isFinite(nextLongitude) || Math.abs(nextLatitude) > 90) return false;
      if (hasCenter && nextLatitude.toFixed(2) === latitude.toFixed(2) && nextLongitude.toFixed(2) === longitude.toFixed(2)) return false;
      latitude = nextLatitude;
      longitude = nextLongitude;
      hasCenter = true;
      return true;
    },
    centerKey: () => hasCenter ? `${latitude.toFixed(2)}|${longitude.toFixed(2)}` : '|',
    daySky(day) {
      if (!hasCenter || !day) return null;
      const key = `${latitude.toFixed(2)},${longitude.toFixed(2)},${day},${timeZone}`;
      const cached = solarCache.get(key);
      if (cached !== undefined) return cached;
      // The ribbon runs from this local midnight to the next, so 23 h and 25 h days keep both ends.
      const startMs = localMs(day, 0, timeZone), endMs = localMs(nextDay(day), 0, timeZone);
      const stops = solarRibbonStops(latitude, longitude, startMs, endMs), sky = stops ? { stops, startMs, endMs } : null;
      lruSet(solarCache, key, sky, SOLAR_CACHE_DAYS);
      return sky;
    },
    dayLight(day) {
      if (!hasCenter || !day) return null;
      const key = `${latitude.toFixed(2)},${longitude.toFixed(2)},${day},${timeZone}`;
      const cached = lightCache.get(key);
      if (cached !== undefined) return cached;
      const start = localMs(day, 0, timeZone), end = localMs(nextDay(day), 0, timeZone);
      const span = sunriseSunsetInRange(latitude, longitude, start, end);
      // A day that is light (or dark) from midnight to midnight has no night to fold.
      const light = span && span.sunset > span.sunrise + 30 * 60_000 && (span.sunrise > start + 60_000 || span.sunset < end - 60_000)
        ? { sunrise: Math.max(start, span.sunrise), sunset: Math.min(end, span.sunset) } : null;
      lruSet(lightCache, key, light, SOLAR_CACHE_DAYS);
      return light;
    },
    weekScale(width) {
      const selected = win.selectedIndex >= 0 ? framesMs[win.selectedIndex] ?? null : null;
      return buildWeekScale(width, days, timeZone, win.dayLight, framesMs, selected);
    },
    clearSolar: () => { solarCache.clear(); lightCache.clear(); }
  };
  return win;
}

/** Sky ribbon stops over elapsed time from `startMs` (local midnight) to `endMs` (the next). */
interface DaySky { readonly stops: NonNullable<ReturnType<typeof solarRibbonStops>>; readonly startMs: number; readonly endMs: number }
