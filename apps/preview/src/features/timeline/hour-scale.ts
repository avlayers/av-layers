import { timeZoneOffsetMinutesAt } from '@av/client';
import { DAY_MS, type DayGroup } from './day-scale';

/**
 * The hour row's x scale for the selected local day. Daylight is open. A night that holds frames folds to a
 * fixed cap unless the selected frame is in it. `localMs` is also the frame window's midnight.
 */
export interface DayLight { readonly sunrise: number; readonly sunset: number }
export interface HourSpan {
  readonly kind: 'day' | 'night';
  readonly startMs: number;
  readonly endMs: number;
  /** A night drawn as a moon cap. */
  readonly folded: boolean;
  x0: number;
  x1: number;
}
export interface HourScale { readonly width: number; readonly day: number; readonly spans: readonly HourSpan[] }

export const CAP_PX = 20;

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

export const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

interface Part { kind: 'day' | 'night'; startMs: number; endMs: number; folded: boolean }

/**
 * Lays the selected day across `width` px. `light(day)` is that day's sunrise and sunset (null: the whole day is
 * open). `selectedMs` picks the day and unfolds the night it falls in.
 */
export function buildHourScale(width: number, days: readonly DayGroup[], timeZone: string, light: (day: string) => DayLight | null,
  framesMs: readonly number[], selectedMs: number | null): HourScale {
  if (!days.length) return { width, day: 0, spans: [] };
  const midnights = days.map(group => localMs(group.day, 0, timeZone));
  const endOf = (i: number) => i + 1 < days.length ? midnights[i + 1]! : localMs(nextDay(days[i]!.day), 0, timeZone);
  let day = selectedMs === null ? -1 : days.findIndex((_, i) => selectedMs >= midnights[i]! && selectedMs < endOf(i));
  if (day < 0) day = Math.max(0, days.findIndex(group => group.indices.length));
  const start = midnights[day]!, end = endOf(day);
  return layout(partsFor(start, end, light(days[day]!.day), framesMs, selectedMs), width, day);
}

function partsFor(start: number, end: number, sun: DayLight | null, framesMs: readonly number[], selectedMs: number | null): Part[] {
  const hasFrame = (from: number, to: number) => framesMs.some(ms => ms >= from && ms < to);
  if (!sun || !(sun.sunrise >= start && sun.sunset <= end && sun.sunset > sun.sunrise)) return [{ kind: 'day', startMs: start, endMs: end, folded: false }];
  const morning = sun.sunrise > start && hasFrame(start, sun.sunrise);
  const evening = end > sun.sunset && hasFrame(sun.sunset, end);
  const inDaylight = selectedMs !== null && selectedMs >= sun.sunrise && selectedMs < sun.sunset;
  const parts: Part[] = [];
  if (morning) parts.push({ kind: 'night', startMs: start, endMs: sun.sunrise, folded: true });
  // Daylight stays when it holds the selection or the day has no night hours to show.
  if (hasFrame(sun.sunrise, sun.sunset) || inDaylight || (!morning && !evening)) parts.push({ kind: 'day', startMs: sun.sunrise, endMs: sun.sunset, folded: false });
  if (evening) parts.push({ kind: 'night', startMs: sun.sunset, endMs: end, folded: true });
  for (const part of parts) if (part.kind === 'night' && selectedMs !== null && selectedMs >= part.startMs && selectedMs < part.endMs) part.folded = false;
  return parts.length ? parts : [{ kind: 'day', startMs: start, endMs: end, folded: false }];
}

function layout(parts: readonly Part[], width: number, day: number): HourScale {
  const openMs = parts.filter(part => !part.folded).reduce((sum, part) => sum + part.endMs - part.startMs, 0) || 1;
  const openPx = Math.max(0, width - parts.filter(part => part.folded).length * CAP_PX);
  let x = 0;
  const spans = parts.map(part => {
    const span = part.folded ? CAP_PX : openPx * (part.endMs - part.startMs) / openMs;
    const laid: HourSpan = { ...part, x0: x, x1: x + span };
    x += span;
    return laid;
  });
  if (spans.length) spans.at(-1)!.x1 = width;
  return { width, day, spans };
}

/** Re-lays a frozen scale at a new width, keeping its folds and day. */
export function hourAtWidth(scale: HourScale, width: number): HourScale {
  if (!(width > 0) || Math.abs(scale.width - width) < 0.5) return scale;
  return layout(scale.spans, width, scale.day);
}

function spanAtX(scale: HourScale, x: number): HourSpan | undefined {
  return scale.spans.find(span => x < span.x1) ?? scale.spans.at(-1);
}

export function spanAtMs(scale: HourScale, ms: number): HourSpan | undefined {
  return scale.spans.find(span => ms < span.endMs) ?? scale.spans.at(-1);
}

export function msToX(scale: HourScale, ms: number): number {
  const span = spanAtMs(scale, ms);
  if (!span) return 0;
  const fraction = Math.min(1, Math.max(0, (ms - span.startMs) / (span.endMs - span.startMs || 1)));
  return span.x0 + fraction * (span.x1 - span.x0);
}

function xToMs(scale: HourScale, x: number): number {
  const span = spanAtX(scale, x);
  if (!span) return Number.NaN;
  const fraction = Math.min(1, Math.max(0, (x - span.x0) / (span.x1 - span.x0 || 1)));
  return span.startMs + fraction * (span.endMs - span.startMs);
}

/** Index nearest `ms` among ascending `indices`; ties go to the later frame so both repeated DST hours stay reachable. */
function nearestOf(framesMs: readonly number[], indices: readonly number[], ms: number): number {
  if (!indices.length || !Number.isFinite(ms)) return -1;
  let low = 0, high = indices.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (framesMs[indices[mid]!]! < ms) low = mid + 1;
    else high = mid;
  }
  const pick = low > 0 && ms - framesMs[indices[low - 1]!]! < framesMs[indices[low]!]! - ms ? low - 1 : low;
  return indices[pick]!;
}

/**
 * The frame at `x`. A tap stays inside its span: a moon cap picks the night frame nearest daylight, an open span
 * picks its own nearest frame. A drag follows the time under the pointer, including into a folded night.
 */
export function hourFrame(scale: HourScale, framesMs: readonly number[], indices: readonly number[], x: number, tap: boolean): number {
  const span = spanAtX(scale, x);
  if (!span) return -1;
  if (!tap) return nearestOf(framesMs, indices, xToMs(scale, x));
  const inside = indices.filter(index => { const ms = framesMs[index]!; return ms >= span.startMs && ms < span.endMs; });
  if (!span.folded) return nearestOf(framesMs, inside, xToMs(scale, x));
  const morning = span === scale.spans[0];
  return nearestOf(framesMs, inside, morning ? span.endMs : span.startMs);
}
