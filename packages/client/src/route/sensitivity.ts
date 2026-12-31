import { HOUR_MS } from '@av/contracts/time';
import { KPH_PER_MPS } from '@av/contracts/units';
import { routePackHazardValues, type RouteSampleValues } from '../client-route.ts';
import type { PinnedBuild } from '../client-types.ts';
import type { RouteForecast } from './forecast.ts';
import { flightHazards, traverseRouteHazardCells } from './hazards.ts';
import { flightVerdict, planFlight, type FlownRoute, type WeatherFlight } from './hours.ts';
import { etaAt, flightMs, MIN_SPEED_KMH, nearestFrame, pointAlong, type RouteFrame, type SpeedMode } from './model.ts';
import type { ParentReading } from './parent.ts';
import { integrateRouteSync, parentHazard, warnedParentByFrame, type Verdict } from './reading.ts';

export type SensitivityId = 'delay30' | 'delay60' | 'slower';

export type SensitivityScenario =
  | { readonly id: SensitivityId; readonly available: false }
  | {
    readonly id: SensitivityId;
    readonly available: true;
    readonly verdict: Verdict;
    readonly startMs: number;
    readonly arrivalMs: number;
    readonly focusAtM: number | null;
    readonly focusFrame: string | null;
    readonly limitingLeg: number | null;
    readonly unforecastM: number;
    readonly blocked: boolean;
    readonly stepHours?: number;
    readonly speedMode: SpeedMode;
  };

const MIN_MPS = MIN_SPEED_KMH / KPH_PER_MPS;

/**
 * Evaluates `+30m`, `+60m` and `−5 km/h` scenarios synchronously from in-memory packs via `forecast.readIfLoaded()`
 * (zero network requests). Any scenario crossing an unloaded pack/day boundary returns `{ available: false }`.
 */
export function evaluateSensitivity(
  forecast: Pick<RouteForecast, 'readIfLoaded'>,
  build: PinnedBuild,
  profile: FlownRoute | WeatherFlight,
  frames: readonly RouteFrame[],
  lost?: ReadonlySet<string>
): SensitivityScenario[] {
  const speedMode: SpeedMode = profile.speedMode ?? 'air', length = profile.cumulative.at(-1) ?? 0;
  const byFrame = warnedParentByFrame(profile.samples, profile.parent);
  const specs: readonly [SensitivityId, number, number][] = [
    ['delay30', profile.startMs + HOUR_MS / 2, profile.speedMps],
    ['delay60', profile.startMs + HOUR_MS, profile.speedMps],
    ['slower', profile.startMs, profile.speedMps - MIN_MPS]
  ];

  return specs.map(([id, startMs, speedMps]) => {
    if (speedMps < MIN_MPS - 1e-6 || profile.points.length < 2 || length <= 0) return { id, available: false };
    const legSchedule = profile.scheduledLegSpeedsMps
      ? (id === 'slower' && profile.speedMps > 0
        ? profile.scheduledLegSpeedsMps.map(v => Math.max(Math.min(v, MIN_MPS), v * (speedMps / profile.speedMps)))
        : profile.scheduledLegSpeedsMps)
      : undefined;
    const plan = planFlight(build, profile.points, frames, startMs, speedMps, speedMode, legSchedule, profile.launchDwellMs);
    if (!plan.samples.length || !plan.samples[0]?.frame) return { id, available: false };

    const flight = integrateRouteSync(profile.points, plan, plan.samples, s => forecast.readIfLoaded(build, s, lost));
    if (!flight) return { id, available: false };

    const traversal = traverseRouteHazardCells(build, profile.points, { ...plan, ...flight });
    const crossed: (RouteSampleValues | null)[] = [];
    for (const s of traversal.samples) {
      const hit = forecast.readIfLoaded(build, s, lost, routePackHazardValues);
      if (!hit.hit) return { id, available: false };
      crossed.push(hit.value);
    }

    const checks = flightHazards(traversal, flight, crossed);
    const { values, hazardSpans } = checks;
    const parent = byFrame.size ? flight.samples.map(s => (s.frame ? byFrame.get(s.frame) : undefined)) : undefined;
    const { shown, least, blocked } = flightVerdict(profile, { ...flight, ...checks, parent }, speedMps, speedMode);
    const arrivalMs = blocked ? Infinity : startMs + flightMs(profile.cumulative, length, speedMps, flight.legSpeedMps, flight.speedSpans, profile.launchDwellMs);
    const maxStep = Math.max(HOUR_MS, ...flight.samples.map(s => frames.find(f => f.id === s.frame)?.stepMs ?? 0));
    const focus = focusTarget(profile, flight.samples, values, hazardSpans, shown, least, flight.blockedAtM, flight.legSpeedMps, parent);
    const atM = focus.atM;
    const span = shown.kind === 'hazard' && hazardSpans.find(h => h.startM === atM && h.hazard === shown.factor);
    const eta = atM === null || focus.blocked ? null : etaAt(flight.samples, atM, flight.speedSpans, startMs, flight.blockedAtM, profile.launchDwellMs);
    const focusFrame = focus.blocked ? flight.blockedFrame : eta === null ? null : span ? span.startFrame ?? null : nearestFrame(frames, eta);
    const limitingLeg = shown.kind === 'headwind' || shown.kind === 'crosswind'
      ? shown.leg
      : atM === null ? null : pointAlong(profile.points, profile.cumulative, atM).leg;

    return {
      id, available: true, verdict: shown, startMs, arrivalMs, focusAtM: atM, focusFrame, limitingLeg, unforecastM: flight.unforecastM, blocked, speedMode,
      ...(maxStep > HOUR_MS ? { stepHours: Math.round(maxStep / HOUR_MS) } : {})
    };
  });
}

function focusTarget(
  profile: FlownRoute | WeatherFlight,
  samples: readonly { readonly atM: number; readonly etaMs: number }[],
  values: readonly (RouteSampleValues | null)[],
  hazardSpans: readonly { readonly startM: number; readonly hazard: string }[],
  shown: Verdict,
  least: ReturnType<typeof flightVerdict>['least'],
  blockedAtM: number | null,
  legSpeedMps: readonly (number | null)[],
  parent?: readonly (ParentReading | undefined)[]
): { readonly atM: number | null; readonly blocked?: boolean } {
  if (shown.kind === 'headwind' || shown.kind === 'crosswind') {
    const a = profile.cumulative[shown.leg] ?? 0, b = profile.cumulative[shown.leg + 1] ?? a;
    if (blockedAtM != null && blockedAtM >= a && blockedAtM <= b) return { atM: blockedAtM, blocked: true };
    if (legSpeedMps[shown.leg] === null) return { atM: a, blocked: true };
    return { atM: (a + b) / 2 };
  }
  if (shown.kind === 'hazard') {
    const matchSpan = hazardSpans.find(h => h.hazard === shown.factor)?.startM;
    const matchSample = samples.find((s, i) => Number.isFinite(s.etaMs) && values[i]?.hazard === shown.factor)?.atM;
    if (matchSpan !== undefined || matchSample !== undefined) return { atM: Math.min(matchSpan ?? Infinity, matchSample ?? Infinity) };
  }
  if (shown.kind === 'parent-hazard' && parent?.length) {
    const match = samples.find((s, i) => Number.isFinite(s.etaMs) && parentHazard(parent[i]) === shown.factor);
    if (match) return { atM: match.atM };
  }
  if (blockedAtM != null) return { atM: blockedAtM, blocked: true };
  const blockedLeg = legSpeedMps.indexOf(null);
  if (blockedLeg >= 0) return { atM: profile.cumulative[blockedLeg] ?? 0, blocked: true };
  if (shown.kind === 'nolift') {
    const hit = samples.find((s, i) => Number.isFinite(s.etaMs) && (values[i]?.noLift || values[i]?.night));
    if (hit) return { atM: hit.atM };
  }
  return { atM: least?.atM ?? null };
}
