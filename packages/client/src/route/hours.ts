import { DAY_MS, HOUR_MS, MINUTE_MS } from '@av/contracts/time';
import { routePackHazardValues, type RouteSampleValues } from '../client-route.ts';
import { timeZoneOffsetMinutesAt, zoneClock } from '../client-time.ts';
import type { PinnedBuild } from '../client-types.ts';
import { nearestFrame, planSamples, type RouteFrame as Frame, type RouteSample, type SpeedMode, type Turnpoint } from './model.ts';
import { flightHazards, traverseRouteHazardCells } from './hazards.ts';
import { PER_FRAME, RouteForecast } from './forecast.ts';
import type { ParentReading } from './parent.ts';
import type { RouteHazardSpan, RouteIssueSink } from './hazards.ts';
import { clearedGround, condition, CONDITIONS, crux, integrateRoute, legWinds, verdict, type Condition, type GroundLine, type LegWind, type Verdict } from './reading.ts';

/** An hour takes the worst condition over at least this share of its route. */
const HOUR_SHARE = 0.25;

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
  const day = DAY_MS, moved = askedMs < first ? askedMs + Math.ceil((first - askedMs) / day) * day : askedMs > last ? askedMs - Math.ceil((askedMs - last) / day) * day : askedMs;
  // Whole days on the clock of `timeZone`, not 24 h: across a DST change the start keeps its clock time. A second pass
  // settles a time that lands next to the change itself.
  const offset = (ms: number) => timeZoneOffsetMinutesAt(ms, timeZone) * MINUTE_MS;
  let at = moved + offset(askedMs) - offset(moved);
  at = moved + offset(askedMs) - offset(at);
  const rolled = startFrame(frames, at);
  const suggested = rolled ? { frame: rolled, ms: at } : (() => { const near = closestFrame(frames, at); return { frame: near.id, ms: near.validMs }; })();
  return { covered: false, askedMs, suggested };
}

/** The days of the run and the start times of the selected frame's day with the sun up (`daylight`), on the clock of `timeZone`. */
export function startHours(frames: readonly Frame[], selected: string, timeZone: string, daylight: (ms: number) => boolean, anchorMs?: number | null): {
  day: string | null; days: { key: string; weekday: number; frame: string }[]; hours: { frame: string; hour: number; minute: number }[];
} {
  const at = anchorMs != null ? anchorMs : frames.find(frame => frame.id === selected)?.validMs;
  if (at == null) return { day: null, days: [], hours: [] };
  const chosen = zoneClock(at, timeZone)!;
  const byDay = new Map<string, { frame: string; minute: number }[]>();
  for (const frame of frames) {
    if (!daylight(frame.validMs)) continue;
    const { day, minute } = zoneClock(frame.validMs, timeZone)!;
    const list = byDay.get(day) ?? [];
    list.push({ frame: frame.id, minute });
    byDay.set(day, list);
  }
  const days = [...byDay].map(([key, list]) => ({
    key, weekday: new Date(key).getUTCDay(),
    frame: list.reduce((best, entry) => Math.abs(entry.minute - chosen.minute) < Math.abs(best.minute - chosen.minute) ? entry : best).frame
  }));
  const day = chosen.day;
  const hours = (byDay.get(day) ?? []).map(({ frame, minute }) => ({ frame, hour: Math.floor(minute / 60), minute: minute % 60 }));
  return { day, days, hours };
}

/** The selected profile and every other departure start with the same sample spacing. */
export function planFlight(
  build: PinnedBuild,
  points: readonly Turnpoint[],
  frames: readonly Frame[],
  startMs: number,
  speedMps: number,
  speedMode: SpeedMode = 'air',
  legSpeedsMps?: readonly number[],
  launchDwellMs?: number
) {
  const plan = {
    startMs,
    speedMps,
    speedMode,
    minSpacingM: RouteForecast.minSpacingM(build),
    perFrame: PER_FRAME,
    frames,
    ...(legSpeedsMps ? { legSpeedsMps, legSpeedMps: legSpeedsMps } : {}),
    ...(launchDwellMs && launchDwellMs > 0 ? { launchDwellMs } : {})
  };
  return { ...plan, samples: planSamples(points, plan) };
}

/** Only the selected departure streams partial results. Each flight scans the reached cells at its integrated ETAs. */
export async function readFlight(
  forecast: RouteForecast, build: PinnedBuild, points: readonly Turnpoint[], plan: ReturnType<typeof planFlight>, signal: AbortSignal,
  lost: Set<string>, progress?: Parameters<RouteForecast['read']>[4], held?: Set<string>,
  report?: { readonly emit: RouteIssueSink; readonly fixed?: boolean }
) {
  const priority = held ? 'background' : 'foreground';
  const retained = held ?? new Set<string>();
  const release = () => { forecast.release(retained); retained.clear(); };
  if (!held) signal.addEventListener('abort', release, { once: true });
  const read = (samples: readonly RouteSample[]) => {
    signal.throwIfAborted();
    return forecast.read(build, samples, signal, priority, undefined, lost, retained);
  };
  try {
    signal.throwIfAborted();
    const fixed = report?.fixed;
    const ahead = !fixed && !held && plan.speedMode === 'ground' ? () => traverseRouteHazardCells(build, points, plan).samples : undefined;
    const samples = fixed ? plan.samples.map(s => ({ ...s, frame: plan.samples[0]!.frame, etaMs: plan.startMs })) : plan.samples;
    const values = await forecast.read(build, samples, signal, priority, progress, lost, retained, undefined, ahead);
    const flight = fixed ? {
      samples, values, legs: legWinds(points, samples, values), legSpeedMps: [], speedSpans: [],
      blockedAtM: null, blockedFrame: null, unforecastM: 0, unforecastFromM: null, unreached: []
    } : await integrateRoute(points, plan, { samples, values }, read, sample => forecast.readIfLoaded(build, sample, lost));
    signal.throwIfAborted();
    const traversal = traverseRouteHazardCells(build, points, { ...plan, ...flight, fixed });
    const crossed = traversal.samples.length ? await forecast.read(build, traversal.samples, signal, priority, undefined, lost, retained, routePackHazardValues) : [];
    return { ...flight, ...flightHazards(traversal, flight, crossed, report?.emit) };
  } finally {
    if (!held) {
      signal.removeEventListener('abort', release);
      release();
    }
  }
}

/** The profile owns only a chip with the same departure instant. */
export const profileStart = (frames: readonly Frame[], starts: readonly string[], startMs: number) => starts.findIndex(id => frames.find(frame => frame.id === id)?.validMs === startMs);

/** What one flown departure gives: the samples at their arrival hours, each leg's wind and speed, and the hazards crossed. */
interface Flight {
  readonly samples: readonly RouteSample[];
  readonly values: readonly (RouteSampleValues | null)[];
  readonly legs: readonly LegWind[];
  /** Average ground speed (m/s) over the reached part of each leg, null for a blocked or unreached leg. */
  readonly legSpeedMps: readonly (number | null)[];
  /** Distance along the route (m) where wind blocks progress mid-leg. A blocked leg start uses a null `legSpeedMps` entry. */
  readonly blockedAtM?: number | null;
  /** Reached native-cell hazard and missing-data spans traversed independently of chart column spacing. */
  readonly hazardSpans?: readonly RouteHazardSpan[];
  readonly crossedChecksIncomplete?: boolean;
  /** The forcing model's reading at each sample, for nested runs. */
  readonly parent?: readonly (ParentReading | undefined)[];
}

interface TimedFlight extends Flight {
  readonly points: readonly Turnpoint[];
  readonly startMs: number;
  readonly speedMps: number;
  readonly speedMode?: SpeedMode;
  readonly scheduledLegSpeedsMps?: readonly number[];
  readonly launchDwellMs?: number;
}

/** A flown route over its ground: what the alternatives re-fly from. */
export interface FlownRoute extends GroundLine, TimedFlight {}

interface WeatherLine { readonly cumulative: readonly number[]; readonly weatherOnly: true }
export type WeatherFlight = TimedFlight & WeatherLine;

/** Sensitivity previews need the same verdict, crux and wind blocking as the departure chips. */
export function flightVerdict(line: GroundLine | WeatherLine, { samples, values, legs, legSpeedMps, blockedAtM, hazardSpans, crossedChecksIncomplete, parent }: Flight, speedMps: number, speedMode: SpeedMode = 'air') {
  const along = samples.map(s => s.atM), ground = 'weatherOnly' in line ? [] : clearedGround(line, along);
  const least = 'weatherOnly' in line ? null : crux(line, samples, values);
  const shown = verdict(samples, values, 'weatherOnly' in line ? null : ground, legs, line.cumulative.at(-1) ?? 0, speedMps, least, hazardSpans, parent, speedMode, crossedChecksIncomplete);
  const blocked = blockedAtM != null || legSpeedMps.includes(null);
  return { shown, least, blocked, ground, along };
}

/** One verdict and chip for a departure, including crossed hazards, parent warnings and wind blocking progress. */
export function flightScore(line: GroundLine, flight: Flight, speedMps: number, speedMode: SpeedMode = 'air') {
  const { shown, blocked, ground, along } = flightVerdict(line, flight, speedMps, speedMode);
  return { shown, chip: ownHour(hourCondition(flight.values, ground, along, blocked), shown, blocked, flight.crossedChecksIncomplete) };
}

/** Worst condition over a quarter of the known distance. Missing samples withhold a favourable rating. */
export function hourCondition(
  values: readonly (RouteSampleValues | null)[], ground: readonly (number | null)[], along?: readonly number[], blocked = false
): { condition: Condition; hazard: boolean } {
  const met = values.map((value, i) => condition(value, ground[i] === undefined ? NaN : ground[i]!));
  let known = 0;
  const at = new Map<Condition, number>();
  met.forEach((kind, i) => {
    if (kind === 'none') return;
    const weight = along ? ((along[i + 1] ?? along[i]!) - (along[i - 1] ?? along[i]!)) / 2 : 1;
    known += weight;
    at.set(kind, (at.get(kind) ?? 0) + weight);
  });
  let worse = 0;
  const rated = known > 0 ? CONDITIONS.find(kind => (worse += at.get(kind) ?? 0) >= HOUR_SHARE * known) ?? 'good' : 'none';
  const incomplete = values.some(v => v?.hazardChecksIncomplete);
  const found = (met.includes('none') && (rated === 'good' || rated === 'weak')) || (incomplete && rated === 'good') ? 'none' : rated;
  const withNight = met.some((kind, i) => kind === 'nolift' && values[i]?.night) ? worseOf(found, 'nolift') : found;
  return { condition: blocked ? worseOf(withNight, 'low') : withNight, hazard: met.includes('hazard') };
}

/**
 * The selected departure uses the profile verdict and its hazard mark. A wind warning with no forward
 * progress gets the low-ceiling colour. Incomplete checks keep an otherwise good departure unknown.
 */
export function ownHour(computed: { condition: Condition; hazard: boolean }, shown: Verdict, blocked: boolean, incompleteChecks = false): { condition: Condition; hazard: boolean } {
  const hazard = shown.kind === 'hazard' || shown.kind === 'parent-hazard';
  const named: Condition | null = hazard ? 'hazard'
    : shown.kind === 'partial' || shown.kind === 'unchecked' ? 'none'
    : (shown.kind === 'headwind' || shown.kind === 'crosswind') && blocked ? 'low' : CONDITIONS.find(condition => condition === shown.kind) ?? null;
  const fallback = computed.condition === 'none' ? 'none' : better(computed.condition, 'weak');
  return { condition: named ?? (incompleteChecks && fallback === 'good' ? 'none' : fallback), hazard };
}

/** The better of two conditions, in `CONDITIONS` order. */
const better = (a: Condition, b: Condition): Condition => CONDITIONS.indexOf(a) >= CONDITIONS.indexOf(b) ? a : b;

/** The worse of two conditions, in `CONDITIONS` order. */
const worseOf = (a: Condition, b: Condition): Condition => CONDITIONS.indexOf(a) <= CONDITIONS.indexOf(b) ? a : b;
