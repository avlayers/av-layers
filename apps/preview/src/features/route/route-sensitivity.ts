import { isHazard, routePackHazardValues, type PinnedBuild, type RouteSampleValues } from '@av/client';
import type { RouteForecast } from './route-forecast';
import { flightHazards, traverseRouteHazardCells } from './route-hazards';
import { flightScore, planFlight } from './route-hours';
import { etaAt, flightMs, nearestFrame, pointAlong, type RouteFrame, type SpeedMode } from './route-model';
import type { ParentReading } from '../point/parent-forecast';
import type { RouteProfile } from './route-profile';
import { crux, integrateRouteSync, parentHazard, warnedParentByFrame, type Verdict } from './route-reading';

export type SensitivityId = 'delay30' | 'delay60' | 'slower';

export type SensitivityScenario = { readonly id: SensitivityId } & Preview;

export type Preview =
  | { readonly available: false }
  | {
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

const MIN_MPS = 5 / 3.6, HOUR_MS = 3_600_000;

/**
 * Evaluates `+30m`, `+60m` and `−5 km/h` scenarios synchronously from in-memory packs via `forecast.readIfLoaded()`
 * (zero network requests). Any scenario crossing an unloaded pack/day boundary returns `{ available: false }`.
 */
export function evaluateSensitivity(
  forecast: Pick<RouteForecast, 'readIfLoaded'>,
  build: PinnedBuild,
  profile: RouteProfile,
  frames: readonly RouteFrame[],
  lost?: ReadonlySet<string>
): SensitivityScenario[] {
  const read = previewFlight(forecast, build, profile, frames, lost);
  const { startMs, speedMps } = profile;
  return [
    { id: 'delay30', ...read(startMs + HOUR_MS / 2, speedMps) },
    { id: 'delay60', ...read(startMs + HOUR_MS, speedMps) },
    { id: 'slower', ...read(startMs, speedMps - MIN_MPS) }
  ];
}

export const AIR_SPEEDS = [30, 40, 55] as const;

/** The selected speed keeps the actual profile. Other flights use only its loaded packs. */
export function compareAir(
  forecast: Pick<RouteForecast, 'readIfLoaded'>, build: PinnedBuild, profile: RouteProfile, frames: readonly RouteFrame[]
) {
  const read = previewFlight(forecast, build, profile, frames);
  return AIR_SPEEDS.map(kmh => ({
    plan: read(profile.startMs, kmh / 3.6),
    later: read(profile.startMs + HOUR_MS / 2, kmh / 3.6)
  }));
}

function previewFlight(
  forecast: Pick<RouteForecast, 'readIfLoaded'>, build: PinnedBuild, profile: RouteProfile, frames: readonly RouteFrame[],
  lost?: ReadonlySet<string>
) {
  const speedMode = profile.speedMode ?? 'air', length = profile.cumulative.at(-1) ?? 0;
  const byFrame = warnedParentByFrame(profile.samples, profile.parent);
  return (startMs: number, speedMps: number): Preview => {
    if (speedMps < MIN_MPS - 1e-6 || profile.points.length < 2 || length <= 0) return { available: false };
    if (startMs === profile.startMs && speedMps === profile.speedMps) return describe(profile, profile, frames, startMs, speedMps);
    const plan = planFlight(build, profile.points, frames, startMs, speedMps, speedMode);
    if (!plan.samples.length || !plan.samples[0]?.frame) return { available: false };

    const flight = integrateRouteSync(profile.points, plan, plan.samples, s => forecast.readIfLoaded(build, s, lost));
    if (!flight) return { available: false };

    const traversal = traverseRouteHazardCells(build, profile.points, { ...plan, ...flight });
    const crossed: (RouteSampleValues | null)[] = [];
    for (const s of traversal.samples) {
      const hit = forecast.readIfLoaded(build, s, lost, routePackHazardValues);
      if (!hit.hit) return { available: false };
      crossed.push(hit.value);
    }

    const checks = flightHazards(traversal, flight, crossed);
    const parent = byFrame.size ? flight.samples.map(s => (s.frame ? byFrame.get(s.frame) : undefined)) : undefined;
    return describe(profile, { ...flight, ...checks, parent }, frames, startMs, speedMps);
  };
}

function describe(
  profile: RouteProfile,
  flight: Parameters<typeof flightScore>[1] & Pick<RouteProfile, 'speedSpans' | 'unforecastM'>,
  frames: readonly RouteFrame[], startMs: number, speedMps: number
): Preview {
  const { values, hazardSpans = [], parent } = flight;
  const speedMode = profile.speedMode ?? 'air', length = profile.cumulative.at(-1) ?? 0;
  const { shown } = flightScore(profile, flight, speedMps, speedMode);
  const least = crux(profile, flight.samples, values);
  const blocked = flight.blockedAtM != null || flight.legSpeedMps.includes(null);
  const arrivalMs = blocked ? Infinity : startMs + flightMs(profile.cumulative, length, speedMps, flight.legSpeedMps, flight.speedSpans);
  const maxStep = Math.max(HOUR_MS, ...flight.samples.map(s => frames.find(f => f.id === s.frame)?.stepMs ?? 0));
  const atM = focusAtM(profile, flight.samples, values, hazardSpans, shown, least, flight.blockedAtM ?? null, flight.legSpeedMps, parent);
  const eta = atM === null ? null : etaAt(flight.samples, atM, flight.speedSpans, startMs, flight.blockedAtM);
  const span = shown.kind === 'hazard' && hazardSpans.find(h => h.startM === atM && h.hazard === shown.factor);
  const focusFrame = eta === null ? null : span ? span.startFrame ?? null : nearestFrame(frames, eta);
  // Frame-wide parent warnings and advisory fallbacks can focus the profile without locating the cause.
  const located = shown.kind === 'hazard' ? span || flight.samples.some((s, i) => s.atM === atM && values[i]?.hazard === shown.factor)
    : shown.kind === 'low' && shown.clearanceM !== null || shown.kind === 'nolift' && flight.samples.some((s, i) => s.atM === atM && (values[i]?.noLift || values[i]?.night));
  const limitingLeg = shown.kind === 'headwind' || shown.kind === 'crosswind'
    ? shown.leg
    : located && atM !== null ? pointAlong(profile.points, profile.cumulative, atM).leg : null;

  return {
    available: true, verdict: shown, startMs, arrivalMs, focusAtM: atM, focusFrame, limitingLeg, unforecastM: flight.unforecastM ?? 0, blocked, speedMode,
    ...(maxStep > HOUR_MS ? { stepHours: Math.round(maxStep / HOUR_MS) } : {})
  };
}

function focusAtM(
  profile: RouteProfile,
  samples: readonly { readonly atM: number; readonly etaMs: number }[],
  values: readonly (RouteSampleValues | null)[],
  hazardSpans: readonly { readonly startM: number; readonly hazard: string }[],
  shown: Verdict,
  least: ReturnType<typeof crux>,
  blockedAtM: number | null,
  legSpeedMps: readonly (number | null)[],
  parent?: readonly (ParentReading | undefined)[]
): number | null {
  if (shown.kind === 'headwind' || shown.kind === 'crosswind') {
    const a = profile.cumulative[shown.leg] ?? 0, b = profile.cumulative[shown.leg + 1] ?? a;
    return blockedAtM != null && blockedAtM >= a && blockedAtM <= b ? blockedAtM : (a + b) / 2;
  }
  if (shown.kind === 'hazard') {
    const matchSpan = hazardSpans.find(h => h.hazard === shown.factor)?.startM;
    const matchSample = samples.find((s, i) => Number.isFinite(s.etaMs) && values[i]?.hazard === shown.factor)?.atM;
    if (matchSpan !== undefined || matchSample !== undefined) return Math.min(matchSpan ?? Infinity, matchSample ?? Infinity);
    const anySpan = hazardSpans.find(h => h.hazard !== 'hazard-data-missing')?.startM;
    const anySample = samples.find((s, i) => Number.isFinite(s.etaMs) && isHazard(values[i]))?.atM;
    if (anySpan !== undefined || anySample !== undefined) return Math.min(anySpan ?? Infinity, anySample ?? Infinity);
  }
  if (shown.kind === 'parent-hazard' && parent?.length) {
    const match = samples.find((s, i) => Number.isFinite(s.etaMs) && parentHazard(parent[i]) === shown.factor);
    if (match) return match.atM;
    const any = samples.find((s, i) => {
      if (!Number.isFinite(s.etaMs)) return false;
      const factor = parentHazard(parent[i]);
      return !!factor && factor !== 'hazard-data-missing';
    });
    if (any) return any.atM;
  }
  if (blockedAtM != null) return blockedAtM;
  const blockedLeg = legSpeedMps.indexOf(null);
  if (blockedLeg >= 0) return profile.cumulative[blockedLeg] ?? 0;
  if (shown.kind === 'nolift') {
    const hit = samples.find((s, i) => Number.isFinite(s.etaMs) && (values[i]?.noLift || values[i]?.night));
    if (hit) return hit.atM;
  }
  return least?.atM ?? null;
}
