import { DAY_MS, MINUTE_MS } from '@av/contracts/time';
import type { ManifestV5, ModelId, ModelPointer } from '@av/contracts/publication';
import { classifyForecastDays, dayStars, daytime, wholeStars, type DayStars } from './client-outlook.ts';
import { hourlyFrameCount } from './client-time.ts';
import type { PinnedBuild } from './client-types.ts';
import type { PointHourStars } from './client-view.ts';

/** A day's figure as the chip shows it: whole stars, or `hazard`. Not a `DayStars`, which is in half stars. */
type ShiftStars = number | 'hazard';

/** An outlook day whose stars changed since the previous run: both runs' figures over the same hours. */
export interface OutlookShift { readonly now: ShiftStars; readonly was: ShiftStars }

/** A build and its hours' stars at one point, by frame id. */
interface RunStars { readonly build: PinnedBuild; readonly stars: ReadonlyMap<string, PointHourStars> }
type WithdrawalCheck = { isWithdrawn?(model: ModelId, buildId: string): boolean };

const EXPIRY_MARGIN_MS = 10 * MINUTE_MS, MAX_GAP_MS = DAY_MS;

/** Whether retained build `id` listed on `build` is eligible for automatic use: not withdrawn by the client or displaced by `build`'s own rollback. */
export function eligibleRun(build: PinnedBuild, id: string, api?: WithdrawalCheck): boolean {
  const { model, buildId } = build.manifest;
  return !api?.isWithdrawn?.(model, id) && (!build.rolledBackFrom?.includes(id) || !!api?.isWithdrawn?.(model, buildId));
}

type Retained = ModelPointer['retained'][number];

export function readableRun(build: PinnedBuild, row: Retained, nowMs: number, api?: WithdrawalCheck) {
  return Date.parse(row.expiresAt) - EXPIRY_MARGIN_MS > nowMs && eligibleRun(build, row.buildId, api);
}

function newestFirst(a: Retained, b: Retained): number {
  return Date.parse(b.cycle) - Date.parse(a.cycle) || Date.parse(b.expiresAt) - Date.parse(a.expiresAt)
    || (a.buildId === b.buildId ? 0 : a.buildId > b.buildId ? -1 : 1);
}

/** Readable retained runs including the current cycle, in the same order as previousRun. */
export function readableRuns(build: PinnedBuild, nowMs: number, api?: WithdrawalCheck) {
  return (build.retained ?? []).filter(row => readableRun(build, row, nowMs, api)).sort(newestFirst);
}

/**
 * The run `build`'s outlook is compared with: the newest eligible retained build of an older cycle (the later build of a cycle
 * built twice: the later expiry, then the later id), at most 24 h older, readable for 10 more minutes. Null for a run
 * opened by id, which has no `retained`, and after a longer gap. Recheck before each read of the previous run: it may
 * expire or be withdrawn in between. `before` (a cycle, default the build's own) walks a chain: the pick is at least `minGapMs` and at
 * most `maxGapMs` older than it.
 */
export function previousRun(build: PinnedBuild, nowMs: number, { before = build.manifest.cycle, minGapMs = 1, maxGapMs = MAX_GAP_MS, api }: { before?: string; minGapMs?: number; maxGapMs?: number; api?: WithdrawalCheck } = {}): Retained | null {
  const cycle = Date.parse(before);
  let best: Retained | null = null;
  for (const entry of build.retained ?? []) {
    const gap = cycle - Date.parse(entry.cycle);
    if (gap < minGapMs || gap > maxGapMs || !readableRun(build, entry, nowMs, api)) continue;
    if (!best || newestFirst(entry, best) < 0) best = entry;
  }
  return best;
}

const sameValue = (a: unknown, b: unknown): boolean => a === b || (!!a && !!b && typeof a === 'object' && typeof b === 'object'
  && Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) => sameValue(value, (b as Record<string, unknown>)[key])));

function starIdentity(manifest: PinnedBuild['manifest']): unknown[] | null {
  const methodId = manifest.descriptors.layers['star-rating']?.methodId;
  const coverage = manifest.surfaces.find(surface => surface.kind === 'native' && surface.layers.includes('star-rating'))?.coverage.hash;
  return methodId && coverage ? [methodId, manifest.descriptors.methods[methodId], coverage, manifest.method.hash] : null;
}

/**
 * Whether two builds rate stars alike: the same star method and its parameters, native coverage and science hash. A
 * science merge or a coverage change moves stars everywhere, which a mark would present as a weather change.
 */
export function comparableRuns(a: PinnedBuild, b: PinnedBuild): boolean {
  const left = starIdentity(a.manifest), right = starIdentity(b.manifest);
  return !!left && !!right && sameValue(left, right);
}

const whole = (stars: DayStars): ShiftStars => stars === 'hazard' ? stars : wholeStars(stars);
const span = (frame: ManifestV5['frames'][number]) => `${Date.parse(frame.intervalStart)}/${Date.parse(frame.intervalEnd)}`;

/**
 * The outlook days of `now` (in `timeZone`) whose stars changed since `was`, by local date. A day is compared only when
 * both runs rate every one of its 06:00-21:00 frames past the hourly map, over the same interval, and the chip's own figure
 * (with any hourly frame) equals the figure over those frames. It changed when the half-star maxima differ by 2 or more, or when it
 * turns to or from a hazard against a day of 1 star or more. Empty for runs rated differently (`comparableRuns`).
 */
export function outlookShifts(now: RunStars, was: RunStars, timeZone: string): Map<string, OutlookShift> {
  const shifts = new Map<string, OutlookShift>();
  if (!comparableRuns(now.build, was.build)) return shifts;
  const frames = now.build.manifest.frames, hourly = hourlyFrameCount(now.build.manifest);
  const earlier = new Map(was.build.manifest.frames.map(frame => [span(frame), frame.id]));
  const validMs = (index: number) => Date.parse(frames[index]!.validTime);
  const hour = (index: number) => ({ validMs: validMs(index), stars: now.stars.get(frames[index]!.id) });
  for (const day of classifyForecastDays(frames, index => index < hourly, timeZone)) {
    if (day.kind !== 'outlook') continue;
    const hours = day.tail.filter(index => daytime(validMs(index), timeZone))
      .map(index => ({ ...hour(index), prior: was.stars.get(earlier.get(span(frames[index]!)) ?? '') }));
    // Unrated or missing on either side (an hour `was` lacks, a partial series) would compare different hours.
    if (hours.some(({ stars, prior }) => stars == null || prior == null)) continue;
    // Both rated: an outlook day has daytime tail frames (its afternoon), so neither figure is null.
    const current = dayStars(hours, timeZone)!, before = dayStars(hours.map(({ validMs, prior }) => ({ validMs, stars: prior })), timeZone)!;
    if (whole(dayStars([...day.map, ...day.tail].map(hour), timeZone)!) !== whole(current)) continue;
    const changed = typeof current === 'number' && typeof before === 'number' ? Math.abs(current - before) >= 2
      : Math.max(current === 'hazard' ? 0 : current, before === 'hazard' ? 0 : before) >= 1;
    if (changed) shifts.set(day.day, { now: whole(current), was: whole(before) });
  }
  return shifts;
}

const figure = (stars: ShiftStars): string => stars === 'hazard' ? stars : `${stars}★`;
/** A hazard ranks below a 0-star day. */
const rank = (stars: ShiftStars): number => stars === 'hazard' ? -1 : stars;

/** Whether the day got better since the previous run. */
export const shiftUp = ({ now, was }: OutlookShift): boolean => rank(now) > rank(was);

/**
 * `06Z`: a run's cycle hour, as the mark's words name the previous run. A cycle on another UTC day than `now`'s gets its
 * weekday, `Wed 18Z`, so yesterday's 00Z never reads as the current run's own.
 */
export function cycleLabel(build: PinnedBuild, now: PinnedBuild): string {
  const at = new Date(build.manifest.cycle), iso = at.toISOString();
  return `${iso.slice(0, 10) === new Date(now.manifest.cycle).toISOString().slice(0, 10) ? '' : `${at.toUTCString().slice(0, 3)} `}${iso.slice(11, 13)}Z`;
}

/** `4→2★`, `hazard→4★` or `4★→hazard`: the compact figures beside the Windgram's day name. */
export const shiftFigures = ({ now, was }: OutlookShift): string =>
  typeof now === 'number' && typeof was === 'number' ? `${was}→${now}★` : `${figure(was)}→${figure(now)}`;

/** `4★ → 2★ since 06Z`: the Clock chip's tooltip, after its `Outlook: less certain`. */
export const shiftTitle = ({ now, was }: OutlookShift, cycle: string): string => `${figure(was)} → ${figure(now)} since ${cycle}`;

/** `was 4 stars at 06Z` or `was hazard at 06Z`: the clause an accessible name ends with. */
export const shiftWas = ({ was }: OutlookShift, cycle: string): string =>
  `was ${was === 'hazard' ? was : `${was} star${was === 1 ? '' : 's'}`} at ${cycle}`;

/**
 * The comparison and its words as one value. The previous run's reader hands it on with the stars it read
 * (`PreviousRunStars.kit`), so the chips and the Windgram never import this module: only GFS with outlook days loads it.
 */
export const outlookShiftKit = { outlookShifts, cycleLabel, shiftFigures, shiftTitle, shiftUp, shiftWas };
export type OutlookShiftKit = typeof outlookShiftKit;
