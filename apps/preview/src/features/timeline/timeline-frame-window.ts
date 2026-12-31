import { MINUTE_MS } from '@av/contracts/time';
import { sunriseSunsetInRange } from '@av/solar';
import { localMs, nextDay, zoneDateKey } from '@av/client';
import { localDayGroups, localTimeFromMs, type DayGroup } from './day-scale';
import type { TimelineFrame } from './timeline-model';
import type { OutlookLabel } from './timeline-outlook';
import type { StarPaint, TimelineLink } from './timeline-types';
import { lruSet } from '../../platform/lru';

/** A day's sunrise and sunset, in ms. */
interface DayLight { readonly sunrise: number; readonly sunset: number }

/**
 * The frames the timeline offers, grouped into local days, with the selected frame, the frame last
 * delivered to the scene, and the map centre that places each day's night shading.
 */
interface FrameWindow {
  readonly frames: readonly TimelineFrame[];
  /** Each frame's valid time in ms, ascending with `frames`. */
  readonly framesMs: readonly number[];
  readonly days: readonly DayGroup[];
  /**
   * The day chips in date order: each of `days` (a stub day the outlook rule claims, or a day past the hourly map, has `outlook` set), then the
   * outlook days past the map. `tail` holds the chip's point-only frames, painted on its lane after its map frames.
   */
  readonly chips: readonly Chip[];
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
  /** True when `next` and `nextTail` have the same ids and valid times as `frames` and `tail`, and `nextLink` and `nextHourly` are the window's. */
  sameFrames(next: readonly TimelineFrame[], nextTail?: readonly TimelineFrame[], nextLink?: TimelineLink | null, nextHourly?: number): boolean;
  /** How many of `frames` are the hourly map; the rest are the less certain outlook on the map. */
  readonly hourly: number;
  setFrames(next: readonly TimelineFrame[], hourly?: number): void;
  /** Regroups days and chips; returns whether either changed. */
  syncDays(): boolean;
  /**
   * Sets the point-only frames past the map, and the link chip the Clock ends in (`TimelineLink`), if any; call
   * `syncDays` after. The first outlook frame (past the hourly map, on it or not) or link loads the outlook code, then
   * calls `loaded`, after which a `syncDays` adds the outlook chips.
   */
  setOutlook(tail: readonly TimelineFrame[], loaded: () => void, link?: TimelineLink | null): void;
  /** An outlook chip's accessible name, title and change mark (`outlookChipLabel`). */
  outlookLabel(chip: Chip, paint: StarPaint | null): OutlookLabel;
  setTimeZone(next: string): boolean;
  setCenter(latitude: number, longitude: number): boolean;
  /** Sunrise and sunset at the centre on `day`; null when the whole day is open (polar, or no centre). */
  dayLight(day: string): DayLight | null;
}

export interface Chip extends DayGroup {
  readonly outlook: boolean;
  readonly tail: readonly { readonly id: string; readonly ms: number }[];
  /** The Clock's last chip: a button that opens this day in `link`. */
  readonly link?: TimelineLink;
}

interface FrameWindowOptions { timeZone?: string | undefined; latitude?: number | undefined; longitude?: number | undefined }

const SOLAR_CACHE_DAYS = 24;
/** The Clock's outlook code, once a build with tail frames has loaded it. */
let outlook: Pick<typeof import('./timeline-outlook'), 'outlookChips' | 'outlookChipLabel'> | null = null;

export function createFrameWindow(options: FrameWindowOptions): FrameWindow {
  let frames: readonly TimelineFrame[] = [], framesMs: number[] = [], days: DayGroup[] = [], daySignature = '';
  let tail: readonly TimelineFrame[] = [], chips: readonly Chip[] = [], link: TimelineLink | null = null, hourly = 0;
  let timeZone = options.timeZone || 'UTC';
  let latitude = Number.isFinite(options.latitude) ? options.latitude! : Number.NaN;
  let longitude = Number.isFinite(options.longitude) ? options.longitude! : Number.NaN;
  let hasCenter = Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90;
  const lightCache = new Map<string, DayLight | null>();

  const win: FrameWindow = {
    get frames() { return frames; },
    get hourly() { return hourly; },
    get framesMs() { return framesMs; },
    get days() { return days; },
    get chips() { return chips; },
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
    sameFrames: (next, nextTail = [], nextLink = null, nextHourly = next.length) => nextHourly === hourly && nextLink?.name === link?.name && nextLink?.outlook === link?.outlook && [[next, frames], [nextTail, tail]].every(([a, b]) => a!.length === b!.length && a!.every((frame, index) => frame.id === b![index]!.id && frame.validTime === b![index]!.validTime)),
    setFrames(next, nextHourly = next.length) {
      frames = next.slice();
      hourly = Math.min(nextHourly, frames.length);
      framesMs = frames.map(frame => Date.parse(frame.validTime));
    },
    syncDays() {
      const next = localDayGroups(frames, timeZone);
      const nextChips = (tail.length || link || hourly < frames.length) && outlook ? outlook.outlookChips(next, frames, tail, timeZone, link, hourly) : next.map(group => ({ ...group, outlook: false, tail: [] }));
      const signature = nextChips.map(chip => `${chip.day}:${chip.indices.join('.')}:${chip.outlook}:${chip.tail.length}`).join('|');
      chips = nextChips;
      if (signature === daySignature) return false;
      days = next;
      daySignature = signature;
      return true;
    },
    setOutlook(next, loaded, nextLink = null) {
      tail = next.slice();
      link = nextLink;
      // A failed load (offline, or a deploy removed the chunk) leaves the map's chips; the next frames try again.
      if ((tail.length || link || hourly < frames.length) && !outlook) void import('./timeline-outlook').then(({ outlookChips, outlookChipLabel }) => { outlook = { outlookChips, outlookChipLabel }; loaded(); }, () => {});
    },
    outlookLabel: (chip, paint) => outlook!.outlookChipLabel(chip, frames, framesMs, paint, timeZone),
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
    dayLight(day) {
      if (!hasCenter || !day) return null;
      const key = `${latitude.toFixed(2)},${longitude.toFixed(2)},${day},${timeZone}`;
      const cached = lightCache.get(key);
      if (cached !== undefined) return cached;
      const start = localMs(day, 0, timeZone), end = localMs(nextDay(day), 0, timeZone);
      const span = sunriseSunsetInRange(latitude, longitude, start, end);
      // A day that is light (or dark) from midnight to midnight has no night to fold.
      const light = span && span.sunset > span.sunrise + 30 * MINUTE_MS && (span.sunrise > start + MINUTE_MS || span.sunset < end - MINUTE_MS)
        ? { sunrise: Math.max(start, span.sunrise), sunset: Math.min(end, span.sunset) } : null;
      lruSet(lightCache, key, light, SOLAR_CACHE_DAYS);
      return light;
    }
  };
  return win;
}
