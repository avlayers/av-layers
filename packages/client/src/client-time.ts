import { normalizeLon } from '@av/contracts/geometry';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { isForcingCycle, renderedFrames, type ManifestV5 } from '@av/contracts/publication';

export interface FrameLike {
  id: string;
  validTime: string;
  intervalStart: string;
  intervalEnd: string;
}

/** Approximate local clock offset from longitude, in whole hours. */
export function longitudeOffsetHours(lon: number): number {
  return Math.round(normalizeLon(lon) / 15);
}

export type PlaceTimeStyle = 'clock' | 'stamp' | 'local';

interface PlaceClock {
  readonly validTime: string;
  readonly offsetMinutes: number;
}

const MONTH_DAY: Intl.DateTimeFormatOptions = { timeZone: 'UTC', month: 'short', day: 'numeric' };
const monthDayFormatter = new Intl.DateTimeFormat('en-US', MONTH_DAY);

/** Local calendar date `YYYY-MM-DD` for a fixed offset from UTC. */
export function placeDateKey(utcMs: number, offsetMinutes: number): string {
  if (!Number.isFinite(utcMs) || !Number.isFinite(offsetMinutes)) return '';
  return new Date(utcMs + offsetMinutes * 60_000).toISOString().slice(0, 10);
}

function clockDigits(utcMs: number): string {
  const date = new Date(utcMs);
  return `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
}

function monthDay(utcMs: number): string {
  return monthDayFormatter.format(utcMs);
}

/** Local time for a fixed offset. The clock and full stamp include UTC. */
export function formatPlaceTime(utcMs: number, offsetMinutes: number, style: PlaceTimeStyle = 'stamp'): string {
  if (!Number.isFinite(utcMs) || !Number.isFinite(offsetMinutes)) return '—';
  const localMs = utcMs + offsetMinutes * 60_000;
  const localClock = clockDigits(localMs);
  if (style === 'local') return `${monthDay(localMs)} ${localClock}`;
  const utcClock = clockDigits(utcMs);
  const sameDay = placeDateKey(utcMs, offsetMinutes) === placeDateKey(utcMs, 0);
  // The clock's UTC part leaves its date out, so it fits beside the local date; the stamp carries it.
  if (style === 'clock') return `${localClock} (${utcClock} UTC)`;
  const localDate = monthDay(localMs);
  return sameDay ? `${localDate}, ${localClock} (${utcClock} UTC)` : `${localDate}, ${localClock} (${monthDay(utcMs)}, ${utcClock} UTC)`;
}

/** IANA zone of this browser, or `UTC` when the zone cannot be read. */
export function browserTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

function viewerFallback(utcMs: number): string {
  const year = new Date(utcMs).getUTCFullYear();
  const clock = clockDigits(utcMs);
  return `${monthDay(utcMs)}, ${year}, ${clock} (${clock} UTC)`;
}

const viewerFormatters = new Map<string, { readonly date: Intl.DateTimeFormat; readonly monthDay: Intl.DateTimeFormat; readonly clock: Intl.DateTimeFormat }>();

function viewerFormatsFor(timeZone: string) {
  let fmt = viewerFormatters.get(timeZone);
  if (!fmt) {
    fmt = {
      date: new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }),
      monthDay: new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }),
      clock: new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
    };
    if (viewerFormatters.size >= 64) viewerFormatters.clear();
    viewerFormatters.set(timeZone, fmt);
  }
  return fmt;
}

/** Browser wall-clock time, with UTC in parentheses. */
export function formatViewerTime(utcMs: number, timeZone: string): string {
  if (!Number.isFinite(utcMs)) return '—';
  let localDate = '';
  let localMonthDay = '';
  let hour = Number.NaN;
  let minute = '';
  try {
    const date = new Date(utcMs);
    const fmt = viewerFormatsFor(timeZone);
    localDate = fmt.date.format(date);
    localMonthDay = fmt.monthDay.format(date);
    const clock = fmt.clock.formatToParts(date);
    const part = (type: Intl.DateTimeFormatPartTypes) => clock.find(item => item.type === type)?.value ?? '';
    hour = Number(part('hour')) % 24;
    minute = part('minute');
  } catch {
    return viewerFallback(utcMs);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate) || !localMonthDay || !Number.isFinite(hour) || !/^\d{2}$/.test(minute)) return viewerFallback(utcMs);
  const localYear = localDate.slice(0, 4);
  const local = `${localMonthDay}, ${localYear}, ${String(hour).padStart(2, '0')}:${minute}`;
  const utcDate = new Date(utcMs).toISOString().slice(0, 10);
  const utcClock = clockDigits(utcMs);
  if (localDate === utcDate) return `${local} (${utcClock} UTC)`;
  const utcYear = utcDate.slice(0, 4);
  const utcWhen = localYear === utcYear ? `${monthDay(utcMs)}, ${utcClock}` : `${monthDay(utcMs)}, ${utcYear}, ${utcClock}`;
  return `${local} (${utcWhen} UTC)`;
}

/** Point and map clocks. The same instant and offset share one stamp. */
export function formatPointMapTimes(point: PlaceClock | null, map: PlaceClock | null): string {
  if (!point) return 'Point time unavailable';
  const pointMs = Date.parse(point.validTime);
  const pointStamp = formatPlaceTime(pointMs, point.offsetMinutes, 'stamp');
  if (!map) return `Point: ${pointStamp} · Map: unavailable`;
  const mapMs = Date.parse(map.validTime);
  if (pointMs === mapMs && point.offsetMinutes === map.offsetMinutes) return pointStamp;
  return `Point: ${pointStamp} · Map: ${formatPlaceTime(mapMs, map.offsetMinutes, 'stamp')}`;
}

function frameTime(value: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new RangeError(`Invalid frame timestamp: ${value}`);
  return parsed;
}

/** Latest frame whose valid time is at or before the host instant, or the earliest frame when the host is earlier than all of them. */
export function selectHostFrame<T extends FrameLike>(frames: readonly T[], timestampMs: number): T | null {
  if (!Number.isFinite(timestampMs) || frames.length === 0) return null;
  let covered: T | null = null;
  let coveredAt = Number.NEGATIVE_INFINITY;
  let earliest: T | null = null;
  let earliestAt = Number.POSITIVE_INFINITY;
  for (const frame of frames) {
    const valid = frameTime(frame.validTime);
    if (valid < earliestAt) {
      earliest = frame;
      earliestAt = valid;
    }
    if (valid <= timestampMs && valid >= coveredAt) {
      covered = frame;
      coveredAt = valid;
    }
  }
  return covered ?? earliest;
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

export function formatBuildFreshness(
  manifest: Pick<ManifestV5, 'buildId' | 'createdAt'>,
  expiresAtMs: number,
  now = Date.now()
): string {
  return `Pinned build ${manifest.buildId} · age ${formatDuration(buildAgeMs(manifest.createdAt, now))} · expires in ${formatDuration(expiresAtMs - now)}`;
}

/**
 * The run a pilot would name: a regional model's parent (forcing) run when the build records one, else its cycle.
 * Regional WRF's cycle starts after its spin-up, so the cycle alone reads hours fresher than its data. The late
 * mark (`lateRun`) and Auto keep `cycle`, which their thresholds are tuned to.
 */
export function runCycle(manifest: Pick<ManifestV5, 'cycle' | 'source'>): string {
  const forcing = manifest.source.forcingCycle;
  return isForcingCycle(forcing, manifest.cycle) ? forcing : manifest.cycle;
}

/** Compact model-run label for the model picker: `06Z run · 3 h old`. */
export function formatRunAge(cycle: string, now = Date.now()): string {
  const cycleMs = Date.parse(cycle);
  if (!Number.isFinite(cycleMs)) return '';
  const minutes = Math.max(0, Math.round((now - cycleMs) / 60_000));
  const age = minutes < 60 ? `${minutes} min` : minutes < 2880 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} d`;
  return `${new Date(cycleMs).toISOString().slice(11, 13)}Z run · ${age} old`;
}

/** Whether `model`'s run of `cycle` is past the cycle age its monitoring alerts on; false without a cycle. */
export function lateRun(model: string, cycle: string | undefined, now = Date.now()): boolean {
  const hours = MODEL_OPTIONS.find(option => option.modelId === model)?.lateAfterHours, cycleMs = Date.parse(cycle ?? '');
  return hours !== undefined && Number.isFinite(cycleMs) && now - cycleMs > hours * 3_600_000;
}

const HOUR_MS = 3_600_000;

/**
 * Day 2-3 tails of builds published before every map went hourly (#1026). A build keeps its legacy tail only when it
 * has no frame inside the first tail step (a new build missing both of those hours reads as legacy, which only widens
 * route support there). Remove once those builds and their offline packs have expired.
 */
const LEGACY_TAILS: Readonly<Record<string, readonly [number, number]>> = { gfs: [24, 3], 'icon-eu': [24, 3], icon: [48, 3], hrdps: [24, 3] };

function scheduledTail(manifest: Pick<ManifestV5, 'model' | 'cycle'> & { readonly frames: readonly Pick<FrameLike, 'validTime'>[] }) {
  const legacy = LEGACY_TAILS[manifest.model], cycleMs = Date.parse(manifest.cycle);
  if (legacy && !manifest.frames.some(frame => {
    const hours = (Date.parse(frame.validTime) - cycleMs) / HOUR_MS;
    return hours > legacy[0] && hours < legacy[0] + legacy[1];
  })) return legacy;
  const opt = MODEL_OPTIONS.find(item => item.modelId === manifest.model);
  return opt && 'tail' in opt ? opt.tail : undefined;
}

/**
 * Scheduled cadence (ms) of `frame` in `manifest`: the larger of the frame's own interval and the build's tail step
 * past its hourly prefix, floored at one hour.
 */
export function frameStepMs(
  manifest: Pick<ManifestV5, 'model' | 'cycle'> & { readonly frames: readonly Pick<FrameLike, 'validTime'>[] },
  frame: Pick<FrameLike, 'validTime' | 'intervalStart' | 'intervalEnd'>
): number {
  const span = Date.parse(frame.intervalEnd) - Date.parse(frame.intervalStart);
  const tail = scheduledTail(manifest);
  const tailMs = tail && Date.parse(frame.validTime) - Date.parse(manifest.cycle) > tail[0] * HOUR_MS ? tail[1] * HOUR_MS : HOUR_MS;
  return Math.max(HOUR_MS, span || 0, tailMs);
}

export function watchBuildExpiry(expiresAtMs: number, expire: () => void, targets: EventTarget[], now: () => number = Date.now): () => void {
  if (!Number.isFinite(expiresAtMs)) throw new RangeError('Invalid expiry deadline');
  let fired = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const check = () => {
    if (fired) return;
    const remaining = expiresAtMs - now();
    if (remaining <= 0) {
      fired = true;
      expire();
      return;
    }
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(check, Math.min(2_147_000_000, remaining));
  };
  const events = ['visibilitychange', 'pageshow', 'focus'];
  for (const target of targets) for (const event of events) target.addEventListener(event, check);
  check();
  return () => {
    fired = true;
    if (timer !== null) clearTimeout(timer);
    for (const target of targets) for (const event of events) target.removeEventListener(event, check);
  };
}

type MapTimeline = Parameters<typeof renderedFrames>[0];

function mapForecastEnd(manifest: MapTimeline): number | null {
  const frames = renderedFrames(manifest);
  return frames.length ? Math.max(...frames.map(frame => frameTime(frame.validTime))) : null;
}

export function mapForecastHorizonNotice(manifest: MapTimeline, nowMs = Date.now(), formatTime?: (ms: number) => string): string | null {
  const endMs = mapForecastEnd(manifest);
  if (endMs === null || nowMs < endMs) return null;
  const when = formatTime ? formatTime(endMs) : new Date(endMs).toISOString();
  return `Forecast ended ${when}`;
}

export function buildAgeMs(createdAt: string, now = Date.now()): number {
  return Math.max(0, now - frameTime(createdAt));
}

/** True for the zones the preview treats as plain UTC. */
export const isUtcZone = (timeZone: string): boolean => timeZone === 'UTC' || timeZone === 'Etc/UTC';

function cachedFormatter(
  cache: Map<string, Intl.DateTimeFormat>,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat | null {
  let formatter = cache.get(timeZone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', { timeZone, ...options });
      if (cache.size >= 64) cache.clear();
      cache.set(timeZone, formatter);
    } catch {
      return null;
    }
  }
  return formatter;
}

const offsetFormatters = new Map<string, Intl.DateTimeFormat>();
const OFFSET_PARTS_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
};

// Zone transitions fall on quarter-hour boundaries, so one offset holds for a whole quarter hour.
const QUARTER_HOUR_MS = 900_000;
const offsetCache = new Map<string, number>();

/** UTC offset in minutes (east positive, west negative) for `validMs` in `timeZone`. */
export function timeZoneOffsetMinutesAt(validMs: number, timeZone: string): number {
  if (!Number.isFinite(validMs) || isUtcZone(timeZone)) return 0;
  const quarter = Math.floor(validMs / QUARTER_HOUR_MS), key = `${timeZone}|${quarter}`;
  const cached = offsetCache.get(key);
  if (cached !== undefined) return cached;
  const formatter = cachedFormatter(offsetFormatters, timeZone, OFFSET_PARTS_OPTIONS);
  if (!formatter) return 0;
  const at = quarter * QUARTER_HOUR_MS, parts = formatter.formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find(p => p.type === type)?.value ?? 0);
  const localAsUtcMs = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  const offset = Math.round((localAsUtcMs - at) / 60_000) || 0;
  if (offsetCache.size >= 4096) offsetCache.clear();
  offsetCache.set(key, offset);
  return offset;
}

/** Local calendar date `YYYY-MM-DD` of `utcMs` in IANA `timeZone`, with that instant's own UTC offset. */
export function zoneDateKey(utcMs: number, timeZone: string): string {
  return placeDateKey(utcMs, timeZoneOffsetMinutesAt(utcMs, timeZone));
}

/** Local `YYYY-MM-DD` and minute of day of `ms` in IANA `timeZone`; null for a bad time. */
export function zoneClock(ms: number, timeZone: string): { readonly day: string; readonly minute: number } | null {
  if (!Number.isFinite(ms)) return null;
  const shifted = new Date(ms + timeZoneOffsetMinutesAt(ms, timeZone) * 60_000), day = shifted.toISOString().slice(0, 10);
  return /^\d{4}-/.test(day) ? { day, minute: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() } : null;
}

/** `formatPlaceTime` in IANA `timeZone`, with that instant's own UTC offset (DST-correct). */
export function formatZoneTime(utcMs: number, timeZone: string, style: PlaceTimeStyle = 'stamp'): string {
  return formatPlaceTime(utcMs, timeZoneOffsetMinutesAt(utcMs, timeZone), style);
}

const shortZoneFormatters = new Map<string, Intl.DateTimeFormat>();
const SHORT_ZONE_OPTIONS: Intl.DateTimeFormatOptions = { timeZoneName: 'short' };

/** Short time-zone abbreviation (such as `EDT`, `EST`, `CEST`, `UTC+4`) at `validMs`. */
export function shortTimeZoneNameAt(validMs: number, timeZone: string): string {
  if (!Number.isFinite(validMs) || isUtcZone(timeZone)) return 'UTC';
  const formatter = cachedFormatter(shortZoneFormatters, timeZone, SHORT_ZONE_OPTIONS);
  return formatter?.formatToParts(new Date(validMs)).find(p => p.type === 'timeZoneName')?.value ?? 'UTC';
}

/** UTC instant of local clock `minute` on `day` in `timeZone`. */
export function localMs(day: string, minute: number, timeZone: string): number {
  const wall = Date.parse(`${day}T00:00:00Z`) + minute * 60_000;
  const shift = (ms: number) => timeZoneOffsetMinutesAt(ms, timeZone) * 60_000;
  const first = wall - shift(wall), second = wall - shift(first);
  const candidates = [Math.min(first, second), Math.max(first, second)];
  // An exact wall-clock match, else (a skipped hour, e.g. a DST change at midnight) the first instant still on `day`.
  return candidates.find(ms => ms + shift(ms) === wall)
    ?? candidates.find(ms => new Date(ms + shift(ms)).toISOString().slice(0, 10) === day)
    ?? first;
}

export const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
