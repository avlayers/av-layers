import { timeZoneOffsetMinutesAt } from '@av/client';
import { DAY_MS, type DayGroup } from './day-scale';

/**
 * The week rail's x scale over real instants: every forecast day's daylight, with each night folded to a
 * fixed moon unless it holds the selected frame. The selected day is wide; the other days share the rest.
 */
export interface DayLight { readonly sunrise: number; readonly sunset: number }
export interface WeekSegment {
  /** Daylight, or night (folded to a moon unless the selected frame is in it). */
  readonly kind: 'day' | 'night';
  /** Index of the day this span belongs to; a folded moon between two days belongs to the earlier one. */
  readonly day: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly folded: boolean;
  x0: number;
  x1: number;
}
export interface WeekScale { readonly width: number; readonly selected: number; readonly segments: readonly WeekSegment[] }

export const MOON_PX = 14;
const SELECTED_MIN_PX = 150;
const SELECTED_SHARE = 0.45;
const OTHER_MIN_PX = 28;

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

interface Part { kind: 'day' | 'night'; day: number; startMs: number; endMs: number; folded: boolean }

/**
 * Lays `days` across `width` px. `light(day)` gives that day's sunrise and sunset (null: the whole day is open);
 * `framesMs` (ascending) decides whether the first morning and last evening are shown; `selectedMs` picks the wide day
 * and unfolds the night part it falls in.
 */
export function buildWeekScale(width: number, days: readonly DayGroup[], timeZone: string, light: (day: string) => DayLight | null,
  framesMs: readonly number[], selectedMs: number | null): WeekScale {
  const parts: Part[] = [];
  const hasFrame = (from: number, to: number) => framesMs.some(ms => ms >= from && ms < to);
  const midnights = days.map(group => localMs(group.day, 0, timeZone));
  const endOf = (i: number) => i + 1 < days.length ? midnights[i + 1]! : localMs(nextDay(days[i]!.day), 0, timeZone);
  let selected = -1;
  days.forEach((group, i) => {
    const start = midnights[i]!, end = endOf(i);
    if (selectedMs !== null && selectedMs >= start && selectedMs < end) selected = i;
    const sun = light(group.day);
    if (!sun || !(sun.sunrise >= start && sun.sunset <= end && sun.sunset > sun.sunrise)) { parts.push({ kind: 'day', day: i, startMs: start, endMs: end, folded: false }); return; }
    if (sun.sunrise > start && (i > 0 || hasFrame(start, sun.sunrise))) parts.push({ kind: 'night', day: i, startMs: start, endMs: sun.sunrise, folded: true });
    // A first or last day whose frames are all at night keeps them in its moon alone.
    if ((i > 0 && i < days.length - 1) || hasFrame(sun.sunrise, sun.sunset)) parts.push({ kind: 'day', day: i, startMs: sun.sunrise, endMs: sun.sunset, folded: false });
    if (end > sun.sunset && (i < days.length - 1 || hasFrame(sun.sunset, end))) parts.push({ kind: 'night', day: i, startMs: sun.sunset, endMs: end, folded: true });
  });
  if (selected < 0) selected = Math.max(0, days.findIndex(group => group.indices.length));
  for (const part of parts) if (part.kind === 'night' && part.day === selected && selectedMs !== null && selectedMs >= part.startMs && selectedMs < part.endMs) part.folded = false;
  // Neighbouring folded night parts (an evening and the next morning) share one moon.
  const merged: Part[] = [];
  for (const part of parts) {
    const last = merged.at(-1);
    if (last && last.folded && part.folded && last.endMs === part.startMs) last.endMs = part.endMs;
    else merged.push({ ...part });
  }
  return layout(merged, width, selected);
}

function layout(parts: readonly Part[], width: number, selected: number): WeekScale {
  const moons = parts.filter(part => part.folded).length * MOON_PX;
  const open = Math.max(0, width - moons);
  // Days with an open span share the width; a day folded whole is only its moon.
  const openDays = new Set(parts.filter(part => !part.folded).map(part => part.day)), wide = openDays.has(selected);
  const dayCount = openDays.size, others = dayCount - (wide ? 1 : 0);
  const selectedPx = !wide ? 0 : others ? Math.max(open / dayCount, Math.min(Math.max(SELECTED_MIN_PX, SELECTED_SHARE * width), open - others * OTHER_MIN_PX)) : open;
  const otherPx = others ? (open - selectedPx) / others : 0;
  const selectedSpanMs = parts.filter(part => !part.folded && part.day === selected).reduce((sum, part) => sum + part.endMs - part.startMs, 0);
  let x = 0;
  const segments = parts.map(part => {
    const span = part.folded ? MOON_PX : part.day === selected ? selectedPx * (part.endMs - part.startMs) / (selectedSpanMs || 1) : otherPx;
    const segment: WeekSegment = { ...part, x0: x, x1: x + span };
    x += span;
    return segment;
  });
  if (segments.length) segments.at(-1)!.x1 = width;
  return { width, selected, segments };
}

/** Re-lays a frozen scale at a new width, keeping its folds and selected day. */
export function weekAtWidth(scale: WeekScale, width: number): WeekScale {
  if (!(width > 0) || Math.abs(scale.width - width) < 0.5) return scale;
  return layout(scale.segments, width, scale.selected);
}

export function segmentAtX(scale: WeekScale, x: number): WeekSegment | undefined {
  return scale.segments.find(segment => x < segment.x1) ?? scale.segments.at(-1);
}

export function segmentAtMs(scale: WeekScale, ms: number): WeekSegment | undefined {
  return scale.segments.find(segment => ms < segment.endMs) ?? scale.segments.at(-1);
}

export function msToX(scale: WeekScale, ms: number): number {
  const segment = segmentAtMs(scale, ms);
  if (!segment) return 0;
  const fraction = Math.min(1, Math.max(0, (ms - segment.startMs) / (segment.endMs - segment.startMs || 1)));
  return segment.x0 + fraction * (segment.x1 - segment.x0);
}

export function xToMs(scale: WeekScale, x: number): number {
  const segment = segmentAtX(scale, x);
  if (!segment) return Number.NaN;
  const fraction = Math.min(1, Math.max(0, (x - segment.x0) / (segment.x1 - segment.x0 || 1)));
  return segment.startMs + fraction * (segment.endMs - segment.startMs);
}

/** Index of the frame nearest `ms` in ascending `framesMs`; ties go to the later frame so both repeated DST hours stay reachable. */
export function nearestFrame(framesMs: readonly number[], ms: number): number {
  if (!framesMs.length || !Number.isFinite(ms)) return -1;
  let low = 0, high = framesMs.length - 1;
  while (low < high) { const mid = (low + high) >> 1; if (framesMs[mid]! < ms) low = mid + 1; else high = mid; }
  return low > 0 && ms - framesMs[low - 1]! < framesMs[low]! - ms ? low - 1 : low;
}

function firstAtOrAfter(framesMs: readonly number[], ms: number): number {
  let low = 0, high = framesMs.length;
  while (low < high) { const mid = (low + high) >> 1; if (framesMs[mid]! < ms) low = mid + 1; else high = mid; }
  return low;
}

/**
 * The frame a tap at `x` picks: in an open span, its nearest frame; on a moon or a span without frames, the nearest
 * daylight frame on that side (left half looks back, right half forward), else the nearest frame at all.
 */
export function tapFrame(scale: WeekScale, days: readonly DayGroup[], framesMs: readonly number[], x: number): number {
  const segment = segmentAtX(scale, x);
  if (!segment) return -1;
  const empty = segment.kind === 'day' && !days[segment.day]?.indices.length;
  if (!segment.folded && !empty) {
    // The nearest frame inside this open span, so a tap in daylight never lands in a folded night.
    const lo = firstAtOrAfter(framesMs, segment.startMs), hi = firstAtOrAfter(framesMs, segment.endMs) - 1;
    if (lo <= hi) return Math.min(hi, Math.max(lo, nearestFrame(framesMs, xToMs(scale, x))));
  }
  const back = x < (segment.x0 + segment.x1) / 2;
  const daylight = (ms: number) => segmentAtMs(scale, ms)?.kind === 'day';
  if (back) { for (let i = framesMs.length - 1; i >= 0; i--) if (framesMs[i]! < segment.startMs && daylight(framesMs[i]!)) return i; }
  else for (let i = 0; i < framesMs.length; i++) if (framesMs[i]! >= segment.endMs && daylight(framesMs[i]!)) return i;
  return nearestFrame(framesMs, back ? segment.startMs : segment.endMs);
}
