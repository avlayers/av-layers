import { HOUR_MS } from '@av/contracts/time';
// Point forecast view modes and pure multi-day window helpers.

export type PointViewMode = '1d' | '3d';
export const DEFAULT_POINT_VIEW_MODE: PointViewMode = '3d';
export const DEFAULT_MULTI_DAY_SPAN = 3;

const SHORT_WEEKDAY = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' });

/** Formats 'YYYY-MM-DD' into 'Sat 21'. */
export function formatShortDayLabel(dateKey: string): string {
  const ms = Date.parse(`${dateKey}T00:00:00Z`);
  if (!Number.isFinite(ms)) return dateKey;
  const weekday = SHORT_WEEKDAY.format(new Date(ms));
  const dayNum = Number(dateKey.slice(8, 10));
  return Number.isFinite(dayNum) && dayNum > 0 ? `${weekday} ${dayNum}` : weekday;
}

/** About 5.8 px a character at the banner's 9.5 px bold; `★` and `→` take about half as much again. */
const BANNER_CHAR_PX = 5.8;
const bannerPx = (text: string) => (text.length + (text.match(/[★→]/g)?.length ?? 0) / 2) * BANNER_CHAR_PX;

/**
 * An outlook day's banner text, in the map days' format: `Sat 12 · outlook`, or `Sat · outlook` in a narrower pill.
 * A day that changed since the previous run adds `change` (`4→2★`) as `[text, change]`, giving up the date, then the
 * word, the dot and the weekday before the change: `Sat · 4→2★` and `Sat 5★→hazard` fit a phone's three-day pill.
 */
export function outlookBannerLabel(dateKey: string, pillWidthPx: number, change = ''): [string, string] {
  const day = formatShortDayLabel(dateKey), short = day.slice(0, 3);
  const fits = (text: string) => bannerPx(text) + 6 <= pillWidthPx;
  if (change) {
    for (const text of [`${day} · outlook `, `${short} · outlook `, `${short} · `, `${short} `, '']) if (fits(text + change)) return [text, change];
    // Too narrow even for the change: the weekday alone, never the word that says less.
    return [short, ''];
  }
  return [fits(`${day} · outlook`) ? `${day} · outlook` : `${short} · outlook`, ''];
}

interface StitchedDayWindow {
  readonly windowDays: readonly string[];
  readonly startIndex: number;
  readonly canStepPrev: boolean;
  readonly canStepNext: boolean;
}

/**
 * Resolves a contiguous N-day window from sorted `dayKeys`.
 * If `anchorStartKey` is provided and still contains `focusDayKey` (or `keepAnchor` is true),
 * preserves that window; otherwise centers/clamps a window containing `focusDayKey`.
 */
export function resolveStitchedDayWindow(
  dayKeys: readonly string[],
  options: {
    focusDayKey?: string | null;
    anchorStartKey?: string | null;
    keepAnchor?: boolean;
    span?: number;
  } = {},
): StitchedDayWindow {
  const total = dayKeys.length;
  const span = Math.max(1, Math.min(options.span ?? DEFAULT_MULTI_DAY_SPAN, total || 1));
  if (total === 0) {
    return { windowDays: [], startIndex: 0, canStepPrev: false, canStepNext: false };
  }
  const maxStart = Math.max(0, total - span);
  const focusIdx = options.focusDayKey ? dayKeys.indexOf(options.focusDayKey) : -1;
  let startIndex = options.anchorStartKey ? dayKeys.indexOf(options.anchorStartKey) : -1;

  if (startIndex >= 0) {
    startIndex = Math.min(maxStart, startIndex);
    if (!options.keepAnchor && focusIdx >= 0 && (focusIdx < startIndex || focusIdx >= startIndex + span)) {
      startIndex = focusIdx < startIndex ? focusIdx : Math.min(maxStart, focusIdx - span + 1);
    }
  } else if (focusIdx >= 0) {
    // Prefer starting at focusIdx when on Day 0, or keeping focus inside a natural 3-day lookahead.
    startIndex = Math.min(maxStart, Math.max(0, focusIdx));
  } else {
    startIndex = 0;
  }

  return {
    windowDays: dayKeys.slice(startIndex, startIndex + span),
    startIndex,
    canStepPrev: startIndex > 0,
    canStepNext: startIndex < maxStart,
  };
}

/**
 * Resolves the starting day for a newly opened multi-day Windgram:
 * starts on `todayLocalKey` when present in `dayKeys`, otherwise `dayKeys[0]`.
 */
export function resolveInitialWindowStartKey(
  dayKeys: readonly string[],
  todayLocalKey?: string | null,
): string | null {
  if (!dayKeys.length) return null;
  if (todayLocalKey && dayKeys.includes(todayLocalKey)) return todayLocalKey;
  return dayKeys[0]!;
}

/** One forecast hour as the best-day pick reads it. */
export interface SoaringHour {
  usableLiftTopM: number | null;
  terrainM: number | null;
  thermalVelocityMps: number | null;
  surfaceWindMps?: number | null;
  /** Shown stars of a rated hour; null for a hazard, an unavailable rating or a build without stars. */
  stars?: number | null;
  /** Star assessment status; `'hazard'` always disqualifies, `'unavailable'` disqualifies when stars are published. */
  status?: 'valid' | 'hazard' | 'unavailable';
  /** Flying hazards assessed for this hour (e.g. `storm-ring` on a 1★ cell); any entry disqualifies the hour. */
  hazards?: readonly { readonly id: string }[];
  /** Unavailable hazard checks assessed for this hour; any entry disqualifies the hour. */
  missing?: readonly string[];
}

/** A gap between a day's frames past this always ends a window. */
const MAX_GAP_MS = 3 * HOUR_MS;

// Legacy best-day tie-break from #142. The weight trades a m/s of w* for metres of depth.
// Keep this separate from the published star method.
const FALLBACK_DAY = {
  minDepthM: 150, minVelocityMps: 0.4, velocityWeightS: 320,
  fullWindMps: 5.6, moderateWindMps: 8.4, moderateFactor: 0.8, strongOrUnknownFactor: 0.35
} as const;

/** The hour score: (usable depth + 320 × w*) × surface-wind factor; missing terrain or wind never raises it. */
function hourScore(fh: SoaringHour): number {
  const agl = fh.usableLiftTopM !== null && fh.terrainM !== null ? Math.max(0, fh.usableLiftTopM - fh.terrainM) : 0;
  const wStar = fh.thermalVelocityMps !== null ? Math.max(0, fh.thermalVelocityMps) : 0;
  const sfcWind = fh.surfaceWindMps ?? null;
  const { fullWindMps, moderateWindMps, moderateFactor, strongOrUnknownFactor } = FALLBACK_DAY;
  const windFactor = sfcWind === null ? strongOrUnknownFactor : sfcWind <= fullWindMps ? 1 : sfcWind <= moderateWindMps ? moderateFactor : strongOrUnknownFactor;
  return (agl + wStar * FALLBACK_DAY.velocityWeightS) * windFactor;
}

/**
 * The day with the longest window of supported hours among `dayKeys` (only when >= 2 days exist), its mean
 * strength breaking ties; null without a supported hour. With `starsPublished` an hour is supported at 1★ or more,
 * and strength is its stars; without, at 150 m usable depth (0 where terrain is missing) or w* 0.4 m/s, and
 * strength is the hour score. A window breaks at an unsupported, hazardous, check-incomplete, or missing hour,
 * and at a gap past the day's smallest frame spacing or 3 h. Duration is first to last plus one spacing, in whole hours.
 */
export function findBestSoaringDayKey(
  dayKeys: readonly string[],
  hoursByDay: ReadonlyMap<string, readonly { validAt: string }[]>,
  forecastHourByValidAt: ReadonlyMap<string, SoaringHour>,
  starsPublished = false,
): string | null {
  if (dayKeys.length < 2) return null;
  const isClear = (fh: SoaringHour): boolean =>
    fh.status !== 'hazard'
    && !(starsPublished && fh.status === 'unavailable')
    && (fh.hazards?.length ?? 0) === 0
    && (fh.missing?.length ?? 0) === 0;
  const supported = (fh: SoaringHour | undefined): fh is SoaringHour => !!fh && isClear(fh) && (starsPublished
    ? fh.stars != null && fh.stars >= 1
    : (fh.usableLiftTopM !== null && fh.terrainM !== null && fh.usableLiftTopM - fh.terrainM >= FALLBACK_DAY.minDepthM) || (fh.thermalVelocityMps ?? 0) >= FALLBACK_DAY.minVelocityMps);
  const strength = (fh: SoaringHour) => starsPublished ? fh.stars! : hourScore(fh);
  let bestKey: string | null = null, best = { hours: 0, mean: -Infinity };
  for (const key of dayKeys) {
    const hours = hoursByDay.get(key) ?? [], times = hours.map(h => Date.parse(h.validAt));
    let spacing = times.length > 1 ? MAX_GAP_MS : HOUR_MS;
    for (let i = 1; i < times.length; i++) spacing = Math.min(spacing, times[i]! - times[i - 1]!);
    // Each window: its first index, and the sum and count of its strengths; i === hours.length closes the last.
    let first = -1, sum = 0, count = 0;
    for (let i = 0; i <= hours.length; i++) {
      const fh = i < hours.length ? forecastHourByValidAt.get(hours[i]!.validAt) : undefined;
      const joins = i < hours.length && supported(fh) && (first < 0 || times[i]! - times[i - 1]! <= spacing);
      if (!joins && first >= 0) {
        const window = { hours: Math.round((times[i - 1]! - times[first]! + spacing) / HOUR_MS), mean: sum / count };
        if (window.hours > best.hours || (window.hours === best.hours && window.mean > best.mean)) { bestKey = key; best = window; }
        first = -1; sum = 0; count = 0;
      }
      if (i < hours.length && supported(fh)) { if (first < 0) first = i; sum += strength(fh); count++; }
    }
  }
  return bestKey;
}
