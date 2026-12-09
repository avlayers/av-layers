import { sunriseSunsetInRange } from '@av/solar';
import { classifyForecastDays, zoneDateKey } from '@av/client';
import { localDayGroups, localTimeFromMs, type DayGroup } from './day-scale';
import { buildHourScale, localMs, nextDay, type DayLight, type HourScale } from './hour-scale';
import type { TimelineFrame } from './timeline-model';
import { lruSet } from '../../platform/lru';

/**
 * The frames the timeline offers, grouped into local days, with the selected frame, the frame last
 * delivered to the scene, and the map centre that places each day's night caps.
 */
export interface FrameWindow {
  readonly frames: readonly TimelineFrame[];
  /** Each frame's valid time in ms, ascending with `frames`. */
  readonly framesMs: readonly number[];
  readonly days: readonly DayGroup[];
  /**
   * The day chips in date order: each of `days` (a stub day the outlook rule claims has `outlook` set), then the
   * outlook days past the map. `tail` holds the chip's point-only frames, painted on its lane after its map frames.
   */
  readonly chips: readonly Chip[];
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
  /** True when `next` and `nextTail` have the same ids and valid times as `frames` and `tail`. */
  sameFrames(next: readonly TimelineFrame[], nextTail?: readonly TimelineFrame[]): boolean;
  setFrames(next: readonly TimelineFrame[]): void;
  /** Regroups days and chips; returns whether either changed. */
  syncDays(): boolean;
  /** Sets the point-only frames past the map; call `syncDays` after. */
  setOutlook(tail: readonly TimelineFrame[]): void;
  setTimeZone(next: string): boolean;
  setCenter(latitude: number, longitude: number): boolean;
  /** Rounded centre used in paint cache keys. */
  centerKey(): string;
  /** Sunrise and sunset at the centre on `day`; null when the whole day is open (polar, or no centre). */
  dayLight(day: string): DayLight | null;
  hourScale(width: number): HourScale;
  clearSolar(): void;
}


export interface Chip extends DayGroup {
  readonly outlook: boolean;
  readonly tail: readonly { readonly id: string; readonly ms: number }[];
}

interface FrameWindowOptions { timeZone?: string | undefined; latitude?: number | undefined; longitude?: number | undefined }

const SOLAR_CACHE_DAYS = 24;

export function createFrameWindow(options: FrameWindowOptions): FrameWindow {
  let frames: readonly TimelineFrame[] = [], framesMs: number[] = [], days: DayGroup[] = [], daySignature = '', revision = 0;
  let tail: readonly TimelineFrame[] = [], chips: readonly Chip[] = [];
  let timeZone = options.timeZone || 'UTC';
  let latitude = Number.isFinite(options.latitude) ? options.latitude! : Number.NaN;
  let longitude = Number.isFinite(options.longitude) ? options.longitude! : Number.NaN;
  let hasCenter = Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90;
  const lightCache = new Map<string, DayLight | null>();

  const win: FrameWindow = {
    get frames() { return frames; },
    get framesMs() { return framesMs; },
    get days() { return days; },
    get chips() { return chips; },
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
    sameFrames: (next, nextTail = []) => [[next, frames], [nextTail, tail]].every(([a, b]) => a!.length === b!.length && a!.every((frame, index) => frame.id === b![index]!.id && frame.validTime === b![index]!.validTime)),
    setFrames(next) {
      frames = next.slice();
      framesMs = frames.map(frame => Date.parse(frame.validTime));
      revision++;
    },
    syncDays() {
      const next = localDayGroups(frames, timeZone);
      // One rule with the Windgram's best day (`classifyForecastDays`); with no tail every chip is a map day.
      const classified = new Map(tail.length ? classifyForecastDays([...frames, ...tail], index => index < frames.length, timeZone).map(day => [day.day, day]) : []);
      const chip = (group: DayGroup): Chip => ({ ...group, outlook: classified.get(group.day)?.kind === 'outlook',
        tail: classified.get(group.day)?.tail.map(index => ({ id: tail[index - frames.length]!.id, ms: Date.parse(tail[index - frames.length]!.validTime) })) ?? [] });
      const nextChips = [...next.map(chip), ...[...classified.values()].filter(day => day.kind === 'outlook' && !day.map.length).map(day => chip({ day: day.day, indices: [] }))];
      const signature = nextChips.map(chip => `${chip.day}:${chip.indices.join('.')}:${chip.outlook}:${chip.tail.length}`).join('|');
      chips = nextChips;
      if (signature === daySignature) return false;
      days = next;
      daySignature = signature;
      return true;
    },
    setOutlook(next) { tail = next.slice(); },
    setTimeZone(next) {
      if (!next || next === timeZone) return false;
      timeZone = next;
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
    hourScale(width) {
      const selected = win.selectedIndex >= 0 ? framesMs[win.selectedIndex] ?? null : null;
      return buildHourScale(width, days, timeZone, win.dayLight, framesMs, selected);
    },
    clearSolar: () => { lightCache.clear(); }
  };
  return win;
}
