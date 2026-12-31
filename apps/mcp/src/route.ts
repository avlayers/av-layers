/** Weather along one pinned route, with the same timing and crossed-cell checks as the planner. */
import { MINUTE_MS } from '@av/contracts/time';
import { frameStepMs, type PinnedBuild, type RouteSampleValues } from '@av/client';
import { RouteForecast } from '@av/client/route/forecast';
import { isTrailingHazard, type RouteIssueSink } from '@av/client/route/hazards';
import { flightVerdict, planFlight, readFlight } from '@av/client/route/hours';
import { cumulativeM, etaAt, nearestFrame, type Turnpoint } from '@av/client/route/model';
import { readParentAtEta, type ParentReading } from '@av/client/route/parent';
import { parentHazard, type Verdict } from '@av/client/route/reading';
import { evaluateSensitivity } from '@av/client/route/sensitivity';
import { destinationPoint } from '@av/contracts/geometry';
import { renderedFrames } from '@av/contracts/publication';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { KPH_PER_MPS, pilotCeiling } from '@av/contracts/units';
import { solarPosition } from '@av/solar';
import pLimit from 'p-limit';
import { degrees, localDateTime, round, utcMinute } from './hours.ts';
import type { Options, Place } from './runs.ts';
import type { LaunchClient } from './upstream.ts';

interface Pace {
  readonly startMs: number;
  readonly speedKmh: number;
  readonly speedBasis: 'still_air' | 'ground';
  readonly timeZone?: string;
}
interface Route extends Pace {
  readonly points: readonly Turnpoint[];
  readonly legSpeedsKmh?: readonly number[];
  readonly dwellS?: number;
  readonly detail?: 'legs' | 'summary';
  readonly landByMs?: number;
  readonly fixed?: boolean;
}

const MAX_PACK_BYTES = 16 << 20;
const km = (m: number) => Math.round(m / 100) / 10;
function verdict(v: Verdict) {
  if ('leg' in v) return { ...v, leg: v.leg + 1, mps: round(v.mps, 1) };
  if (v.kind === 'partial') return { kind: v.kind, covered_km: km(v.coveredM) };
  if (v.kind === 'ceiling' || v.kind === 'unchecked') return { kind: v.kind, ceiling_msl_m: round(v.m),
    ceiling_is_cloudbase: v.kind === 'ceiling' ? v.cloudBase : undefined };
  return v;
}

function ceilingAgl({ liftMslM, liftAglM }: RouteSampleValues, ceiling: ReturnType<typeof pilotCeiling>) {
  return ceiling && liftAglM !== null ? Math.max(0, liftAglM - (liftMslM! - ceiling.m)) : liftAglM;
}

// One request owns all retained packs, including those held across successive ETA corrections.
async function withForecast<T>(api: LaunchClient, build: PinnedBuild, signal: AbortSignal, read: (forecast: RouteForecast, frames: ReturnType<typeof mappedFrames>, lost: Set<string>) => Promise<T>) {
  const limit = pLimit(4);
  let bytes = 0;
  const forecast = new RouteForecast({
    routePack: (...args) => limit(async () => {
      signal.throwIfAborted();
      args[3]?.throwIfAborted();
      if (bytes >= MAX_PACK_BYTES) throw new RangeError('Route pack budget');
      const pack = await api.routePack(...args);
      bytes += pack.values.byteLength + pack.flags.byteLength + (pack.native?.values.byteLength ?? 0) + (pack.native?.flags.byteLength ?? 0);
      if (bytes > MAX_PACK_BYTES) throw new RangeError('Route pack budget');
      return pack;
    })
  });
  try {
    signal.throwIfAborted();
    const result = await read(forecast, mappedFrames(build), new Set());
    signal.throwIfAborted();
    return result;
  } finally { forecast.dispose(); }
}

export function mappedFrames({ manifest }: PinnedBuild) {
  return renderedFrames(manifest).map(frame => ({ id: frame.id, validMs: Date.parse(frame.validTime), stepMs: frameStepMs(manifest, frame) }));
}

type Group = Parameters<RouteIssueSink>[0];
interface Issue {
  group: Group;
  factor: string;
  source: string;
  level?: number;
  start: number;
  end: number;
  frame: string | number | null;
}

// Keep the first evidence and the last affected distance per warning, bounded independently of route length.
function warnings(frameMs: (frame: string | null) => number | null, timeZone: string) {
  const issues = new Map<string, Issue>();
  function add(group: Group, factor: string, frame: string | number | null, start: number, end = start, level?: number, source = 'route') {
    const key = [group, factor, level, source].join('/');
    const issue = issues.get(key);
    if (!issue) issues.set(key, { group, factor, source, level, start, end, frame });
    else {
      issue.end = Math.max(end, issue.end);
      if (start < issue.start) { issue.start = start; issue.frame = frame; }
    }
  }
  function forcing(reading: ParentReading, frame: string, atM: number) {
    const { assessment: hour, interval } = reading;
    const period = interval?.assessment;
    const check = (group: Group, id: string, level?: number, time: string | number | null = frame) =>
      add(group, id, time, atM, atM, level, reading.model);
    if (reading.state === 'unknown' || !hour) check('unchecked', 'parent');
    else if (hour.missing.length || hour.boundaryIncomplete || interval?.snapshotComplete === false) check('unchecked', 'hazard-checks');
    if (reading.cycle && !reading.exactForcing) check('unchecked', 'forcing-cycle');
    const intervalMissing = interval && (!period || period.factor === null || period.factor === 'hazard-data-missing'
      || period.hazardInputs === 'missing' || (period.status === 'hazard' && !period.hazards.length)
      || (interval.gustTrailing && period.gust.state !== 'value') || (interval.precipTrailing && period.rain.state !== 'value'));
    if (intervalMissing) check('unchecked', 'parent-interval', undefined, interval.validMs);
    const hazards = [];
    for (const sample of [hour, period]) {
      if (!sample) continue;
      const trailing = sample === period;
      const time = trailing ? interval!.validMs : frame;
      const applies = (h: Parameters<typeof isTrailingHazard>[0]) => !interval || isTrailingHazard(h, interval) === trailing;
      for (const h of sample.hazards) if (applies(h.id)) {
        hazards.push(h);
        check('hazards', h.id === 'storm-ring' ? 'storm-nearby' : h.id, h.id === 'storm' ? h.level ?? undefined : undefined, time);
      }
      for (const id of sample.cautions ?? []) if (applies(id)) check('cautions', id, undefined, time);
      for (const id of sample.advisories) if (applies(id === 'wet' ? 'rain' : null)) check('advisories', id, undefined, time);
    }
    if (!hour) return reading;
    const unnamed = !hour.hazards.length && reading.state === 'warning';
    if (unnamed) check('hazards', parentHazard(reading) ?? 'unknown');
    if (hour.lowCloud) check('cautions', 'low-cloud');
    if (!interval) return reading;
    const state: ParentReading['state'] = hazards.length || unnamed ? 'warning'
      : intervalMissing || !interval.snapshotComplete || hour.boundaryIncomplete ? 'unknown' : 'clear';
    return { ...reading, state, assessment: { ...hour, hazards } };
  }
  function result() {
    const ordered = [...issues.values()].sort((a, b) => a.start - b.start);
    const first = ordered.find(i => i.group === 'hazards' || i.group === 'unchecked' || i.factor === 'night' || i.factor === 'no-lift');
    const format = (i: Issue) => {
      const ms = typeof i.frame === 'number' ? i.frame : frameMs(i.frame);
      return {
        factor: i.factor, source: i.source, level: i.level, first_km: km(i.start), last_km: km(i.end),
        first_valid_utc: ms === null ? null : utcMinute(ms),
        first_valid_local: ms === null ? null : localDateTime(ms, timeZone)
      };
    };
    const group = (g: Group) => ordered.filter(i => i.group === g).map(format);
    return {
      firstM: first?.start ?? Infinity,
      first_issue: first && { ...format(first), group: first.group },
      hazards: group('hazards'), unchecked: group('unchecked'), cautions: group('cautions'), advisories: group('advisories')
    };
  }
  return { add, forcing, result };
}

async function analyze(
  api: LaunchClient, build: PinnedBuild, input: Route, { signal, now }: Options,
  forecast: RouteForecast, frames: ReturnType<typeof mappedFrames>, lost: Set<string>, corridor = false
) {
  const { points, startMs, fixed } = input;
  const timeZone = input.timeZone ?? resolveSiteTimeZone(points[0]!.lat, points[0]!.lon).timeZone;
  const local = (ms: number) => localDateTime(ms, timeZone);
  const cumulative = cumulativeM(points), length = cumulative.at(-1)!;
  const byId = new Map(frames.map(f => [f.id, f.validMs]));
  const frameMs = (id: string | null) => id ? byId.get(id)! : null;
  const validTime = (id: string | null) => { const ms = frameMs(id); return ms === null ? null : utcMinute(ms); };
  const validLocal = (id: string | null) => { const ms = frameMs(id); return ms === null ? null : local(ms); };
  const issues = warnings(frameMs, timeZone);
  const plan = planFlight(build, points, frames, startMs, input.speedKmh / KPH_PER_MPS,
    fixed || input.legSpeedsKmh || input.speedBasis === 'ground' ? 'ground' : 'air',
    input.legSpeedsKmh?.map(v => v / KPH_PER_MPS), (input.dwellS ?? 0) * 1000);
  const flight = await readFlight(forecast, build, points, plan, signal, lost, undefined, undefined, { fixed, emit: issues.add });
  signal.throwIfAborted();
  const { samples, values, speedSpans, unforecastFromM } = flight;
  const blockedM = speedSpans.find(s => s.speedMps === null)?.startM;
  if (blockedM !== undefined) issues.add('unchecked', 'no-progress', flight.blockedFrame, blockedM, length);
  const eta = (m: number) => fixed || (blockedM !== undefined && m >= blockedM) ? null
    : etaAt(samples, m, speedSpans, startMs, flight.blockedAtM, plan.launchDwellMs);
  if (unforecastFromM !== null) issues.add('unchecked', 'wind', nearestFrame(frames, eta(unforecastFromM) ?? startMs), unforecastFromM);
  const parent = build.manifest.source?.forcingModel ? await readParentAtEta(api, build, samples.map(s => ({
    lat: s.lat, lon: s.lon, etaMs: s.etaMs, validMs: s.frame && Number.isFinite(s.etaMs) ? byId.get(s.frame)! : NaN
  })), signal, now) : undefined;
  const comparisons = new Map<string, Pick<ParentReading, 'model'> & { cycle_utc: string | null; run?: string; exact_forcing: boolean }>();
  samples.forEach((s, i) => {
    if (!Number.isFinite(s.etaMs)) return;
    const value = values[i], reading = parent?.[i];
    if (fixed && (value?.windMps == null || (value.windMps > 0 && value.windFromDeg == null))) issues.add('unchecked', 'wind', s.frame, s.atM);
    if (value?.night || !solarPosition(s.lat, s.lon, fixed ? startMs : s.etaMs).isDaylight) issues.add('advisories', 'night', s.frame, s.atM);
    if (value?.noLift) issues.add('advisories', 'no-lift', s.frame, s.atM);
    if (!s.frame) issues.add('unchecked', 'forecast-hour', null, s.atM);
    else if (parent) {
      if (!reading) issues.add('unchecked', 'parent', s.frame, s.atM);
      else {
        parent[i] = issues.forcing(reading, s.frame, s.atM);
        comparisons.set(reading.buildId ?? '', { model: reading.model, cycle_utc: reading.cycle, run: reading.buildId, exact_forcing: reading.exactForcing });
      }
    }
  });
  const profile = { ...flight, points, cumulative, weatherOnly: true as const, startMs, parent,
    speedMps: plan.speedMps, speedMode: plan.speedMode, scheduledLegSpeedsMps: plan.legSpeedsMps, launchDwellMs: plan.launchDwellMs };
  const { shown, blocked } = flightVerdict(profile, profile, plan.speedMps, plan.speedMode);
  const { firstM, ...summary } = issues.result();
  const turnpoints = points.map(({ lat, lon }, i) => {
    const m = cumulative[i]!, ms = eta(m);
    const frame = fixed ? samples[0]?.frame ?? null : ms === null ? null : nearestFrame(frames, ms);
    const j = input.detail === 'legs' ? samples.findIndex(s => s.frame && Number.isFinite(s.etaMs) && Math.abs(s.atM - m) < 1e-6) : -1;
    const sampled = samples[j], value = values[j];
    const ceiling = value ? pilotCeiling(value.liftMslM, value.cloudBaseM) : null;
    const weather = sampled && value?.covered ? {
      lat: sampled.lat, lon: sampled.lon, valid_utc: validTime(sampled.frame), valid_local: validLocal(sampled.frame),
      lift_top_msl_m: round(ceiling?.m), ceiling_is_cloudbase: ceiling?.cloudBase, cloudbase_msl_m: round(value.cloudBaseM),
      lift_agl_m: round(ceilingAgl(value, ceiling)), climb_mps: round(value.climbMps, 1), no_lift: value.noLift, night: value.night,
      bl_mean_wind: { from_deg: degrees(value.windFromDeg), mps: round(value.windMps, 1) }
    } : undefined;
    const supportedEta = ms !== null && frame && m < firstM;
    const assumedEta = ms !== null && (!frame || m >= firstM);
    return {
      lat, lon, at_km: km(m), valid_utc: validTime(frame), valid_local: validLocal(frame), weather,
      eta_utc: supportedEta ? utcMinute(ms) : undefined,
      eta_local: supportedEta ? local(ms) : undefined,
      assumed_eta_utc: assumedEta ? utcMinute(ms) : undefined,
      assumed_eta_local: assumedEta ? local(ms) : undefined
    };
  });
  const finish = turnpoints.at(-1)!, finishMs = eta(length);
  const arrivalMs = finish.eta_utc && finishMs !== null ? finishMs : undefined;
  const last = corridor ? samples.findLast(s => s.frame && Number.isFinite(s.etaMs) && s.atM < firstM) : undefined;
  const lastChecked = last && {
    lat: last.lat, lon: last.lon, at_km: km(last.atM),
    eta_utc: utcMinute(last.etaMs), eta_local: local(last.etaMs),
    valid_utc: validTime(last.frame), valid_local: validLocal(last.frame)
  };
  const legs = input.detail === 'legs' ? flight.legs.map((wind, i) => {
    const start = cumulative[i]!, end = cumulative[i + 1]!;
    let ceiling = Infinity, lift = Infinity, climb = Infinity;
    for (const [j, s] of samples.entries()) {
      if (s.atM < start) continue;
      if (s.atM > end) break;
      const row = values[j];
      if (!row?.covered || row.noLift || row.night || !Number.isFinite(s.etaMs)) {
        ceiling = NaN; lift = NaN; climb = NaN;
        break;
      }
      const top = pilotCeiling(row.liftMslM, row.cloudBaseM);
      ceiling = Math.min(ceiling, top?.m ?? NaN);
      lift = Math.min(lift, ceilingAgl(row, top) ?? NaN);
      climb = Math.min(climb, row.climbMps ?? NaN);
    }
    return {
      leg: i + 1, distance_km: km(end - start), tailwind_mps: round(wind.along, 1), crosswind_mps: round(wind.cross, 1),
      ground_kmh: fixed || (blockedM !== undefined && end > blockedM) ? undefined : round(flight.legSpeedMps[i]! * KPH_PER_MPS, 1),
      min_ceiling_msl_m: round(ceiling), min_lift_agl_m: round(lift), min_peak_pg_climb_mps: round(climb, 1)
    };
  }) : undefined;
  const previews = !fixed && !corridor ? evaluateSensitivity(forecast, build, profile, frames, lost).map(s => s.available ? {
    id: s.id, available: true, verdict: verdict(s.verdict),
    start_utc: utcMinute(s.startMs), start_local: local(s.startMs),
    assumed_arrival_utc: Number.isFinite(s.arrivalMs) ? utcMinute(s.arrivalMs) : undefined,
    assumed_arrival_local: Number.isFinite(s.arrivalMs) ? local(s.arrivalMs) : undefined, blocked: s.blocked,
    focus_km: s.focusAtM === null ? null : km(s.focusAtM),
    valid_utc: validTime(s.focusFrame), valid_local: validLocal(s.focusFrame),
    leg: s.limitingLeg === null ? null : s.limitingLeg + 1, unforecast_km: km(s.unforecastM),
    parent_rechecked: parent ? false : undefined
  } : s) : undefined;
  return {
    distance_km: km(length), supported: firstM > length && !blocked && !!(fixed ? finish.valid_utc : finish.eta_utc),
    timing_basis: fixed ? 'fixed' : input.legSpeedsKmh ? 'ground_schedule' : input.speedBasis,
    start_utc: utcMinute(startMs), start_local: local(startMs),
    arrival_utc: finish.eta_utc, arrival_local: finish.eta_local,
    assumed_arrival_utc: finish.assumed_eta_utc, assumed_arrival_local: finish.assumed_eta_local, arrivalMs,
    land_by_margin_min: input.landByMs !== undefined && arrivalMs !== undefined ? Math.floor((input.landByMs - arrivalMs) / MINUTE_MS) : undefined,
    blocked_km: blockedM === undefined ? undefined : km(blockedM),
    unforecast_km: km(flight.unforecastM), unforecast_from_km: unforecastFromM === null ? undefined : km(unforecastFromM),
    verdict: verdict(shown), ...summary, turnpoints, last_checked: lastChecked, legs, previews, forcing: parent && [...comparisons.values()],
    not_assessed: ['terrain', 'glide', 'landing', 'airspace', 'lee', 'foehn', 'valley-wind']
  };
}

export function readRoute(api: LaunchClient, build: PinnedBuild, input: Route, options: Options) {
  return withForecast(api, build, options.signal, (forecast, frames, lost) => analyze(api, build, input, options, forecast, frames, lost));
}

export function readCorridor(api: LaunchClient, build: PinnedBuild, input: Pace & { origin: Place; bearing: number | 'downwind' }, options: Options) {
  return withForecast(api, build, options.signal, async (forecast, frames, lost) => {
    const { origin, startMs } = input;
    let bearing = input.bearing;
    if (bearing === 'downwind') {
      const frame = nearestFrame(frames, startMs);
      if (!frame) return { available: false, reason: 'forecast-hour' };
      const [wind] = await forecast.read(build, [{ ...origin, frame, atM: 0, etaMs: startMs, leg: 0 }], options.signal, 'foreground', undefined, lost);
      if (wind?.windFromDeg == null || !wind.windMps) return { available: false, reason: 'no-direction' };
      bearing = (wind.windFromDeg + 180) % 360;
    }
    const points = [origin, destinationPoint(origin, bearing, 150000)];
    const route = await analyze(api, build, { ...input, points }, options, forecast, frames, lost, true);
    const unavailable = route.first_issue?.group === 'unchecked' && route.first_issue.factor !== 'no-progress' && route.first_issue.first_km === 0;
    return {
      available: !unavailable, reason: unavailable ? route.first_issue?.factor : undefined, bearing_deg: degrees(bearing), scan_limit_km: 150, checked_km: route.last_checked?.at_km ?? 0,
      first_issue: route.first_issue ?? { factor: 'scan-limit' }, last_checked: route.last_checked ?? null,
      hazards: route.hazards, cautions: route.cautions, advisories: route.advisories, unchecked: route.unchecked,
      forcing: route.forcing, not_assessed: route.not_assessed
    };
  });
}
