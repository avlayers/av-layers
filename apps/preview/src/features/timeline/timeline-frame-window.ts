import { sunriseSunsetInRange } from '@av/solar';
import { zoneDateKey, type PointHourStars } from '@av/client';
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
  /** True when `next` and `nextTail` have the same ids and valid times as `frames` and `tail`, and `nextLink` is the link's. */
  sameFrames(next: readonly TimelineFrame[], nextTail?: readonly TimelineFrame[], nextLink?: boolean): boolean;
  setFrames(next: readonly TimelineFrame[]): void;
  /** Regroups days and chips; returns whether either changed. */
  syncDays(): boolean;
  /**
   * Sets the point-only frames past the map, and whether a regional rail ends in a link to the GFS outlook; call
   * `syncDays` after. The first tail or link loads the outlook code, then calls `loaded`, after which a `syncDays` adds
   * the outlook chips.
   */
  setOutlook(tail: readonly TimelineFrame[], loaded: () => void, link?: boolean): void;
  /** An outlook chip's accessible name (`outlookChipName`). */
  outlookName(chip: Chip, stars: ReadonlyMap<string, PointHourStars> | null): string;
  /** The link chip's label and width beside `count` day chips in a `width` px row (`linkLayout`); only with a link chip. */
  linkLayout(width: number, count: number): readonly [string, number];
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
  /** The map ends before this day's afternoon does: its hour track links to the outlook afternoon. */
  readonly afternoon: boolean;
  /** A regional rail's last chip: a button that opens this day in a temporary GFS view. */
  readonly link?: boolean;
}

interface FrameWindowOptions { timeZone?: string | undefined; latitude?: number | undefined; longitude?: number | undefined }

const SOLAR_CACHE_DAYS = 24;
/** The rail's outlook code, once a build with tail frames has loaded it. */
let outlook: Pick<typeof import('./timeline-outlook'), 'outlookChips' | 'outlookChipName' | 'linkLayout'> | null = null;

export function createFrameWindow(options: FrameWindowOptions): FrameWindow {
  let frames: readonly TimelineFrame[] = [], framesMs: number[] = [], days: DayGroup[] = [], daySignature = '', revision = 0;
  let tail: readonly TimelineFrame[] = [], chips: readonly Chip[] = [], link = false;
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
    sameFrames: (next, nextTail = [], nextLink = false) => nextLink === link && [[next, frames], [nextTail, tail]].every(([a, b]) => a!.length === b!.length && a!.every((frame, index) => frame.id === b![index]!.id && frame.validTime === b![index]!.validTime)),
    setFrames(next) {
      frames = next.slice();
      framesMs = frames.map(frame => Date.parse(frame.validTime));
      revision++;
    },
    syncDays() {
      const next = localDayGroups(frames, timeZone);
      const nextChips = (tail.length || link) && outlook ? outlook.outlookChips(next, frames, tail, timeZone, link) : next.map(group => ({ ...group, outlook: false, afternoon: false, tail: [] }));
      const signature = nextChips.map(chip => `${chip.day}:${chip.indices.join('.')}:${chip.outlook}:${chip.tail.length}`).join('|');
      chips = nextChips;
      if (signature === daySignature) return false;
      days = next;
      daySignature = signature;
      return true;
    },
    setOutlook(next, loaded, nextLink = false) {
      tail = next.slice();
      link = nextLink;
      // A failed load (offline, or a deploy removed the chunk) leaves the map's chips; the next frames try again.
      if ((tail.length || link) && !outlook) void import('./timeline-outlook').then(({ outlookChips, outlookChipName, linkLayout }) => { outlook = { outlookChips, outlookChipName, linkLayout }; loaded(); }, () => {});
    },
    outlookName: (chip, stars) => outlook!.outlookChipName(chip, frames, framesMs, stars, timeZone),
    linkLayout: (width, count) => outlook!.linkLayout(width, count),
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
