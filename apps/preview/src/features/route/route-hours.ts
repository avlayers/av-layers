import { isHazard, timeZoneOffsetMinutesAt, type PinnedBuild, type RouteSampleValues } from '@av/client';
import { cumulativeM, flightMs, nearestFrame, sampleAt, type RouteFrame as Frame, type RouteSample, type Turnpoint } from './route-model';
import { traverseRouteHazardCells } from './route-hazards';
import { condition, CONDITIONS, legSpeeds, type Condition, type Verdict } from './route-reading';

/** Points read per start hour: turnpoints and leg middles, thinned to this many. */
const POINTS = 16;
/** An hour takes the worst condition over at least this share of its route. */
const HOUR_SHARE = 0.25;
const HOUR_MS = 3_600_000;

/** Half the scheduled cadence of `frame` (ms): 30 min for hourly frames, 90 min for 3-hourly frames. */
export const frameHalfStepMs = (frame: Pick<Frame, 'stepMs'>): number => Math.max(HOUR_MS, frame.stepMs ?? HOUR_MS) / 2;

/** The frame nearest `ms` in `frames` (caller ensures `frames` is non-empty). */
const closestFrame = (frames: readonly Frame[], ms: number): Frame =>
  frames.reduce((best, frame) => Math.abs(frame.validMs - ms) < Math.abs(best.validMs - ms) ? frame : best);

/** The frame supporting `ms` (within half its scheduled step), or null when the run has none. */
export function startFrame(frames: readonly Frame[], ms: number): string | null {
  return nearestFrame(frames, ms);
}

/**
 * Resolution of an asked route departure against a model run's frames: either covered within the run's span
 * (preserving interior outage gaps as unforecast rather than shifting hours), or outside the run's horizon with
 * a DST-aware same-clock suggestion for an explicit date switch.
 */
type Departure =
  | { readonly covered: true; readonly frame: string; readonly ms: number }
  | { readonly covered: false; readonly askedMs: number; readonly suggested: { readonly frame: string; readonly ms: number } };

/**
 * Resolves `askedMs` against `frames`: returns a covered departure where a frame supports it or inside the run's span
 * (keeping missing-frame gaps unforecast rather than shifting hours); outside the run's horizon, marks it uncovered
 * and computes a suggested same-clock departure moved by whole days on `timeZone`'s clock (preserving any supported
 * minute offset, or snapping to the nearest frame); null without frames.
 */
export function departure(frames: readonly Frame[], askedMs: number, timeZone = 'UTC'): Departure | null {
  const firstFrame = frames[0], lastFrame = frames.at(-1);
  if (!firstFrame || !lastFrame) return null;
  const matched = startFrame(frames, askedMs);
  if (matched) return { covered: true, frame: matched, ms: askedMs };
  const first = firstFrame.validMs, last = lastFrame.validMs;
  if (askedMs >= first - frameHalfStepMs(firstFrame) && askedMs <= last + frameHalfStepMs(lastFrame)) {
    return { covered: true, frame: closestFrame(frames, askedMs).id, ms: askedMs };
  }
  const day = 86_400_000, moved = askedMs < first ? askedMs + Math.ceil((first - askedMs) / day) * day : askedMs > last ? askedMs - Math.ceil((askedMs - last) / day) * day : askedMs;
  // Whole days on the clock of `timeZone`, not 24 h: across a DST change the start keeps its clock time. A second pass
  // settles a time that lands next to the change itself.
  const offset = (ms: number) => timeZoneOffsetMinutesAt(ms, timeZone) * 60_000;
  let at = moved + offset(askedMs) - offset(moved);
  at = moved + offset(askedMs) - offset(at);
  const rolled = startFrame(frames, at);
  const suggested = rolled ? { frame: rolled, ms: at } : (() => { const near = closestFrame(frames, at); return { frame: near.id, ms: near.validMs }; })();
  return { covered: false, askedMs, suggested };
}

/** The days of the run and the start times of the selected frame's day with the sun up (`daylight`), on the clock of `timeZone`. */
export function startHours(frames: readonly Frame[], selected: string, timeZone: string, daylight: (ms: number) => boolean): {
  day: string | null; days: { key: string; weekday: number; frame: string }[]; hours: { frame: string; hour: number; minute: number }[];
} {
  const at = frames.find(frame => frame.id === selected);
  if (!at) return { day: null, days: [], hours: [] };
  const local = (frame: Frame) => {
    const clock = new Date(frame.validMs + timeZoneOffsetMinutesAt(frame.validMs, timeZone) * 60_000);
    return { day: clock.toISOString().slice(0, 10), hour: clock.getUTCHours(), minute: clock.getUTCMinutes() };
  };
  const minutes = (frame: Frame) => local(frame).hour * 60 + local(frame).minute;
  const byDay = new Map<string, Frame[]>();
  for (const frame of frames) if (daylight(frame.validMs)) byDay.set(local(frame).day, [...(byDay.get(local(frame).day) ?? []), frame]);
  // Each day opens at the frame nearest the selected time, so changing day keeps the plan's start time.
  const days = [...byDay].map(([key, list]) => ({
    key, weekday: new Date(key).getUTCDay(),
    frame: list.reduce((best, frame) => Math.abs(minutes(frame) - minutes(at)) < Math.abs(minutes(best) - minutes(at)) ? frame : best).id
  }));
  const day = local(at).day, hours = (byDay.get(day) ?? []).map(frame => ({ frame: frame.id, hour: local(frame).hour, minute: local(frame).minute }));
  return { day, days, hours };
}

/** Samples `along` (m) at their ETA from each start, deduplicating `(frame, atM)` across starts; -1 past the run or a stall. */
function sampleAlong(points: readonly Turnpoint[], cumulative: readonly number[], along: readonly number[], starts: readonly string[], frames: readonly Frame[], speedMps: number, legSpeedMps?: readonly (readonly (number | null)[])[]): {
  samples: RouteSample[]; byStart: number[][]; along: number[];
} {
  const length = cumulative.at(-1) ?? 0;
  const samples: RouteSample[] = [], seen = new Map<string, number>();
  const byStart = starts.map((id, s) => {
    const start = frames.find(frame => frame.id === id);
    if (!start || length <= 0) return [];
    return along.map(atM => {
      const etaMs = start.validMs + flightMs(cumulative, atM, speedMps, legSpeedMps?.[s]), frame = nearestFrame(frames, etaMs);
      if (!frame) return -1;
      const key = `${frame}|${atM}`;
      let index = seen.get(key);
      if (index === undefined) seen.set(key, index = samples.push(sampleAt(points, cumulative, atM, etaMs, frame)) - 1);
      return index;
    });
  });
  return { samples, byStart, along: [...along] };
}

/**
 * A few points along the route (`along`, m) at their ETA from each start (each at its own leg ground speeds, else
 * `speedMps`), sharing samples across starts: `byStart` holds each start's sample per point, -1 where the pilot is
 * past the run or never gets there.
 */
export function hourSamples(points: readonly Turnpoint[], starts: readonly string[], frames: readonly Frame[], speedMps: number, legSpeedMps?: readonly (readonly (number | null)[])[]): {
  samples: RouteSample[]; byStart: number[][]; along: number[];
} {
  const cumulative = cumulativeM(points);
  const along = [...cumulative, ...cumulative.slice(1).map((m, i) => (m + cumulative[i]!) / 2)].sort((a, b) => a - b);
  const kept = along.length <= POINTS ? along : Array.from({ length: POINTS }, (_, i) => along[Math.round(i * (along.length - 1) / (POINTS - 1))]!);
  return sampleAlong(points, cumulative, kept, starts, frames, speedMps, legSpeedMps);
}

/**
 * Native donor cells and valid-frame intervals crossed by each start's reached route, deduplicated by
 * `(nativeCell, frame)` across starts within the per-departure cell budget.
 */
export function hourHazardSamples(
  build: PinnedBuild,
  points: readonly Turnpoint[],
  starts: readonly string[],
  frames: readonly Frame[],
  speedMps: number,
  legSpeedMps?: readonly (readonly (number | null)[])[],
  maxCells?: number
): { samples: RouteSample[]; byStart: number[][]; truncated: boolean[] } {
  const shared = { samples: [] as RouteSample[], seen: new Map<string, number>() };
  const byStart: number[][] = [], truncated: boolean[] = [];
  starts.forEach((id, s) => {
    const start = frames.find(frame => frame.id === id);
    if (!start) { byStart.push([]); truncated.push(false); return; }
    const traversed = traverseRouteHazardCells(build, points, {
      startMs: start.validMs, speedMps, frames,
      ...(legSpeedMps?.[s] ? { legSpeedMps: legSpeedMps[s] } : {}),
      ...(maxCells !== undefined ? { maxCells } : {})
    }, shared);
    const seen = new Set<number>(), indices: number[] = [];
    for (const span of traversed.spans) {
      if (!seen.has(span.sampleIndex)) { seen.add(span.sampleIndex); indices.push(span.sampleIndex); }
    }
    byStart.push(indices);
    truncated.push(traversed.truncated);
  });
  return { samples: shared.samples, byStart, truncated };
}

/**
 * The start that flies a profile departing at `startMs`, or -1: only a frame valid exactly then, so a departure off the
 * hour leaves every start on its own reads.
 */
export const profileStart = (frames: readonly Frame[], starts: readonly string[], startMs: number) => starts.findIndex(id => frames.find(frame => frame.id === id)?.validMs === startMs);

/** Each start's leg ground speeds (null where it makes no progress), from the winds of its still-air `hourSamples` read. */
export function hourLegSpeeds(points: readonly Turnpoint[], still: { samples: readonly RouteSample[]; byStart: readonly number[][] }, values: readonly (RouteSampleValues | null)[], speedMps: number): (number | null)[][] {
  return still.byStart.map(indices => {
    const kept = indices.filter(i => i >= 0);
    return legSpeeds(points, kept.map(i => still.samples[i]!), kept.map(i => values[i] ?? null), speedMps);
  });
}

/**
 * Each start's condition: the worst one that it, or worse, meets over at least a quarter of its points with data, each
 * point weighted by the distance it stands for (halfway to its neighbours along `along`, m; equal without it); missing
 * points keep a favourable hour unknown (a point past the run has none); at least a low ceiling's warning for a start
 * that `stalled` on a leg; and whether any point (including any dense `hazardScan` sample) meets a hazard. `ground` is
 * what each point's ceiling must clear (`clearedGround`).
 */
export function hourConditions(
  byStart: readonly number[][],
  values: readonly (RouteSampleValues | null)[],
  ground: readonly (number | null)[],
  stalled: readonly boolean[] = [],
  along?: readonly number[],
  hazardScan?: { readonly byStart: readonly number[][]; readonly values: readonly (RouteSampleValues | null)[]; readonly truncated?: readonly boolean[] }
): { condition: Condition; hazard: boolean }[] {
  const weight = (k: number) => along ? ((along[k + 1] ?? along[k]!) - (along[k - 1] ?? along[k]!)) / 2 : 1;
  return byStart.map((indices, s) => {
    const met = indices.map((i, k) => i >= 0 ? condition(values[i], ground[k] === undefined ? NaN : ground[k]!) : 'none');
    let known = 0;
    const at = new Map<Condition, number>();
    met.forEach((kind, k) => { if (kind !== 'none') { known += weight(k); at.set(kind, (at.get(kind) ?? 0) + weight(k)); } });
    let worse = 0;
    const rated = known > 0 ? CONDITIONS.find(kind => (worse += at.get(kind) ?? 0) >= HOUR_SHARE * known) ?? 'good' : 'none';
    const found = known > 0 && met.every(item => item !== 'none') || rated === 'hazard' || rated === 'nolift' || rated === 'low' || rated === 'unstable' || rated === 'advisory' ? rated : 'none';
    // A post-sunset sample (`night`) never leaves a departure rated favourable, while hazards stay above it.
    const withNight = indices.some((i, k) => i >= 0 && met[k] === 'nolift' && !!values[i]?.night) ? worseOf(found, 'nolift') : found;
    const denseHazard = hazardScan?.byStart[s]?.some(i => i >= 0 && isHazard(hazardScan.values[i])) ?? false;
    const denseMissing = !!hazardScan?.truncated?.[s]
      || (hazardScan?.byStart[s]?.some(i => i < 0 || !hazardScan.values[i]?.covered || hazardScan.values[i]?.hazard === 'hazard-data-missing') ?? false);
    const withMissing = denseMissing && (withNight === 'good' || withNight === 'weak') ? 'none' : withNight;
    return { condition: stalled[s] ? worseOf(withMissing, 'low') : withMissing, hazard: met.includes('hazard') || denseHazard };
  });
}

/**
 * The chip of the start a profile flies, from the hour row's `computed` one and the head's `shown` verdict, so it says
 * what the head says: the hazard, no lift, low ceiling or stall (as low) the head names, unknown with the head's, weak
 * under a weak head, else the computed chip at worst weak. The head reads every sample at the departure flown, so its
 * hazard mark is the only one.
 */
export function ownHour(computed: { condition: Condition; hazard: boolean }, shown: Verdict, stalled: boolean): { condition: Condition; hazard: boolean } {
  const named: Condition | null = shown.kind === 'hazard' || shown.kind === 'nolift' || shown.kind === 'low' || shown.kind === 'unstable' || shown.kind === 'advisory' || shown.kind === 'weak' || shown.kind === 'none' ? shown.kind
    : shown.kind === 'partial' ? 'none'
    : (shown.kind === 'headwind' || shown.kind === 'crosswind') && stalled ? 'low' : null;
  return { condition: named ?? (computed.condition === 'none' ? 'none' : better(computed.condition, 'weak')), hazard: shown.kind === 'hazard' };
}

/** The better of two conditions, in `CONDITIONS` order. */
const better = (a: Condition, b: Condition): Condition => CONDITIONS.indexOf(a) >= CONDITIONS.indexOf(b) ? a : b;

/** The worse of two conditions, in `CONDITIONS` order. */
const worseOf = (a: Condition, b: Condition): Condition => CONDITIONS.indexOf(a) <= CONDITIONS.indexOf(b) ? a : b;
