import type { ManifestV5, ModelPointer } from '@av/contracts/publication';
import { classifyForecastDays } from './client-outlook.ts';
import { zoneClock } from './client-time.ts';
import type { PinnedBuild } from './client-types.ts';
import type { PointHourStars } from './client-view.ts';

/** A day's figure: its best hour's stars rounded to whole stars, or `storms` when any hour is a hazard. */
export type DayStars = number | 'storms';
/** An outlook day whose stars changed since the previous run: both runs' figures over the same hours. */
export interface OutlookShift { readonly now: DayStars; readonly was: DayStars }

/** A build and its hours' stars at one point, by frame id. */
interface RunStars { readonly build: PinnedBuild; readonly stars: ReadonlyMap<string, PointHourStars> }

const HOUR_MS = 3_600_000, EXPIRY_MARGIN_MS = 600_000, MAX_GAP_MS = 24 * HOUR_MS, DAY_FROM = 6 * 60, DAY_TO = 21 * 60;

/**
 * The run `build`'s outlook is compared with: the newest retained build of an older cycle (the later build of a cycle
 * built twice), at most 24 h older, readable for 10 more minutes. Null for a run opened by id, which has no `retained`,
 * and after a longer gap. Recheck before each read of the previous run: it may expire in between.
 */
export function previousRun(build: PinnedBuild, nowMs: number): ModelPointer['retained'][number] | null {
  const cycle = Date.parse(build.manifest.cycle);
  let best: ModelPointer['retained'][number] | null = null;
  for (const entry of build.retained ?? []) {
    const at = Date.parse(entry.cycle);
    if (at >= cycle || cycle - at > MAX_GAP_MS || Date.parse(entry.expiresAt) - EXPIRY_MARGIN_MS <= nowMs) continue;
    const bestAt = best ? Date.parse(best.cycle) : -Infinity;
    if (at > bestAt || (at === bestAt && entry.buildId > best!.buildId)) best = entry;
  }
  return best;
}

const sameValue = (a: unknown, b: unknown): boolean => a === b || (!!a && !!b && typeof a === 'object' && typeof b === 'object'
  && Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) => sameValue(value, (b as Record<string, unknown>)[key])));

function starIdentity(manifest: ManifestV5): unknown[] | null {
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

/** The best stars of `hours` in local 06:00-21:00 (half stars), `storms` on any hazard, or null with nothing rated. */
function dayBest(hours: Iterable<readonly [number, PointHourStars | undefined]>, timeZone: string): DayStars | null {
  let best: number | null = null;
  for (const [ms, stars] of hours) {
    const minute = zoneClock(ms, timeZone)?.minute ?? -1;
    if (minute < DAY_FROM || minute > DAY_TO) continue;
    if (stars === 'hazard') return 'storms';
    if (typeof stars === 'number' && (best === null || stars > best)) best = stars;
  }
  return best;
}

const whole = (stars: DayStars): DayStars => stars === 'storms' ? stars : Math.floor(stars + 0.5);
const span = (frame: ManifestV5['frames'][number]) => `${Date.parse(frame.intervalStart)}/${Date.parse(frame.intervalEnd)}`;

/**
 * The outlook days of `now` (in `timeZone`) whose stars changed since `was`, by local date. A day is compared only when
 * `was` holds every one of its 06:00-21:00 tail frames over the same interval, and the chip's own figure (with any map
 * frame) equals the figure over those frames. It changed when its best stars differ by 2 or more, or when it turns to or
 * from storms against a day of 1 star or more. Empty for runs rated differently (`comparableRuns`).
 */
export function outlookShifts(now: RunStars, was: RunStars, timeZone: string): Map<string, OutlookShift> {
  const shifts = new Map<string, OutlookShift>();
  if (!comparableRuns(now.build, was.build)) return shifts;
  const frames = now.build.manifest.frames, mapCount = now.build.manifest.mapFrameCount ?? frames.length;
  const earlier = new Map(was.build.manifest.frames.map(frame => [span(frame), frame.id]));
  const hour = (index: number, stars: PointHourStars | undefined) => [Date.parse(frames[index]!.validTime), stars] as const;
  for (const day of classifyForecastDays(frames, index => index < mapCount, timeZone)) {
    if (day.kind !== 'outlook') continue;
    const tail = day.tail.filter(index => { const minute = zoneClock(Date.parse(frames[index]!.validTime), timeZone)?.minute ?? -1; return minute >= DAY_FROM && minute <= DAY_TO; });
    const previous = tail.map(index => earlier.get(span(frames[index]!)));
    if (previous.includes(undefined)) continue;
    const current = dayBest(tail.map(index => hour(index, now.stars.get(frames[index]!.id))), timeZone);
    const before = dayBest(tail.map((index, i) => hour(index, was.stars.get(previous[i]!))), timeZone);
    const chip = dayBest([...day.map, ...day.tail].map(index => hour(index, now.stars.get(frames[index]!.id))), timeZone);
    if (current === null || before === null || chip === null || whole(chip) !== whole(current)) continue;
    const changed = typeof current === 'number' && typeof before === 'number' ? Math.abs(current - before) >= 2
      : current !== before && Math.max(current === 'storms' ? 0 : current, before === 'storms' ? 0 : before) >= 1;
    if (changed) shifts.set(day.day, { now: whole(current), was: whole(before) });
  }
  return shifts;
}
