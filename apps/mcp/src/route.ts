import {
  frameStepMs, isHazard, localMs, nextDay, resolveAutoBuild, routePackReads, zoneClock, type PinnedBuild, type RouteSampleValues
} from '@av/client';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { RouteForecast } from '@av/client/route/forecast';
import { departure, flightScore, planFlight, readFlight, type Flight } from '@av/client/route/hours';
import { bearingDeg, cumulativeM, encodeRoute, etaAt, pointAlong, type RouteSample, type SpeedMode, type SpeedSpan, type Turnpoint } from '@av/client/route/model';
import { readParent } from '@av/client/route/parent';
import { clearedGround, condition, conditionRuns, crux, LOW_CLEARANCE_M, NAMED_MIN_M, NAMED_SHARE, parentHazard, unforecastM, weatherAdvisory, type Condition, type GroundLine, type Verdict } from '@av/client/route/reading';
import { darkAt, firstStop, type Stop } from '@av/client/route/stop';
import { withinGeographicBounds } from '@av/contracts/geometry';
import { routePackSurface } from '@av/contracts/route-pack';
import { PRODUCTS } from '@av/contracts/models';
import { renderedFrames, type ModelId } from '@av/contracts/publication';
import { pilotCeiling } from '@av/contracts/units';
import { basis, LIFT_LAYERS, pinnedBuild, weekday, type Options } from './forecast.ts';
import { localTime, round } from './hours.ts';
import type { LaunchClient } from './upstream.ts';

/** Reads one route call may plan (packs, parent pages, metadata); the meter stops at `ROUTE_UNITS`, which the gate reserves. */
const MAX_ROUTE_READS = 44;
export const ROUTE_UNITS = 50;
/** Above this many packs, Auto tries the next coarser model that covers the line. */
const FALLBACK_PACKS = 40;
const CUT_OFF_TEXT = 'The forecast took longer than 20 s to read: try a shorter line or call again';
const PACK_TIMEOUT_MS = 15_000, CUT_OFF_MS = 20_000, HOUR_MS = 3_600_000, GROUND_SAMPLES = 200;
/** Reads the forcing model's check takes on a nested run besides one sample page per frame: its latest build and run. */
const PARENT_BASE_READS = 2;
/** At most this many route calls at once in one isolate: each holds up to 44 packs of about 276 KB. */
const SLOTS = 3;
const PRODUCT = new Map(PRODUCTS.map(product => [product.modelId, product]));
const BY_GRID = [...PRODUCTS].sort((a, b) => a.nominalDxMeters - b.nominalDxMeters);

interface RouteRequest {
  readonly points: readonly { readonly lat: number; readonly lon: number }[];
  /** Local `YYYY-MM-DDTHH:MM` at the first point, or UTC with `Z`. */
  readonly start?: string;
  readonly speed_kmh: number;
  readonly speed_basis: 'still_air' | 'ground_average';
  readonly model?: ModelId | 'auto';
  readonly run?: string;
}

/** A route the tool will not fly as asked; the text says what to change. */
export class RouteRefusal extends Error {}

let slots = 0;
/** Takes one of the isolate's route slots, or null when all are busy; the release runs once. */
export function routeSlot(): (() => void) | null {
  if (slots >= SLOTS) return null;
  slots++;
  let held = true;
  return () => { if (held) { held = false; slots--; } };
}

/** The default start: the later of the next whole local hour and 11:00, if before 15:00 today there, else 11:00 tomorrow. */
export function defaultStart(now: number, timeZone: string): number {
  const zone = zoneClock(now, timeZone) ?? { day: new Date(now).toISOString().slice(0, 10), minute: new Date(now).getUTCHours() * 60 + new Date(now).getUTCMinutes() };
  const minute = Math.max(Math.ceil((zone.minute + 1) / 60) * 60, 11 * 60);
  return minute < 15 * 60 ? localMs(zone.day, minute, timeZone) : localMs(nextDay(zone.day), 11 * 60, timeZone);
}

/** The asked start as an instant; NaN for a date the calendar does not hold (30 February), which the parser would roll over. */
function instant(time: string, timeZone: string): number {
  const [day, clock] = time.split('T') as [string, string], date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) return NaN;
  if (time.endsWith('Z')) return Date.parse(`${time.slice(0, 16)}:00Z`);
  const [hour, minute] = clock.split(':').map(Number) as [number, number];
  return localMs(day, hour * 60 + minute, timeZone);
}

const coversAll = (build: PinnedBuild, points: readonly Turnpoint[]) =>
  points.every(point => withinGeographicBounds(point.lat, point.lon, build.manifest.descriptors.bounds));
const hasPacks = (build: PinnedBuild) => routePackSurface(build.manifest.surfaces) !== undefined;
const coarser = (model: string, points: readonly Turnpoint[]) => {
  const spacing = PRODUCT.get(model as ModelId)?.nominalDxMeters ?? -Infinity;
  return BY_GRID.filter(product => product.nominalDxMeters > spacing && points.every(p => withinGeographicBounds(p.lat, p.lon, product.bounds)));
};

/** The finest model coarser than `model` that covers every point and has route packs. */
async function coarserBuild(api: LaunchClient, model: string, points: readonly Turnpoint[], signal: AbortSignal) {
  for (const product of coarser(model, points)) {
    const build = await api.latest(product.modelId, { signal }).catch(() => null);
    if (build && coversAll(build, points) && hasPacks(build)) return build;
  }
  return null;
}

/** Auto's model for the line: the app's pick at the first point and start, or the finest coarser one covering every point. */
async function autoBuild(api: LaunchClient, points: readonly Turnpoint[], startMs: number, options: Options) {
  const pick = (await resolveAutoBuild(api, { ...points[0]!, validTimeMs: startMs, now: options.now, layers: LIFT_LAYERS, signal: options.signal }))?.build ?? null;
  return pick && coversAll(pick, points) && hasPacks(pick) ? pick : await coarserBuild(api, pick?.manifest.model ?? '', points, options.signal) ?? pick;
}

const frameList = (build: PinnedBuild) => renderedFrames(build.manifest)
  .flatMap(item => item.id ? [{ id: item.id, validMs: Date.parse(item.validTime), stepMs: frameStepMs(build.manifest, item) }] : []);

/** Samples the forcing model's check reads: those arrived at in daylight; from the first after dark nothing more is judged. */
const daylit = (samples: readonly RouteSample[]) => {
  const dusk = samples.findIndex(sample => darkAt(sample));
  return (_: RouteSample, i: number) => dusk < 0 || i < dusk;
};
const litHours = (samples: readonly RouteSample[]) => new Set(samples.filter(daylit(samples)).flatMap(sample => sample.frame ? [sample.frame] : [])).size;

const packKey = (block: readonly [number, number], day: number) => `${block[0]},${block[1]},${day}`;

/** The base flight's plan on a build: the packs it plans to read (its still-air samples' blocks and days) and the hours the forcing model's check reads. */
const planned = (build: PinnedBuild, points: readonly Turnpoint[], startMs: number, speedMps: number, mode: SpeedMode) => {
  const frames = frameList(build), plan = planFlight(build, points, frames, startMs, speedMps, mode);
  return { build, frames, plan, packs: routePackReads(build, plan.samples).packs.length, hours: litHours(plan.samples) };
};

/** The `route` tool: a line flown at the pilot's speed, each sample read at the hour they arrive. */
export async function routeForecast(api: LaunchClient, request: RouteRequest, options: Options) {
  // The gate's client carries its meter; an unmetered one (a script) counts nothing.
  const meter = api.meter ?? { units: 0, closed: false, limit: ROUTE_UNITS };
  const began = Date.now(), points: Turnpoint[] = request.points.map(({ lat, lon }) => ({ lat, lon }));
  const { timeZone, isUtcFallback } = resolveSiteTimeZone(points[0]!.lat, points[0]!.lon), now = options.now();
  const startMs = request.start ? instant(request.start, timeZone) : defaultStart(now, timeZone);
  if (!Number.isFinite(startMs)) throw new RouteRefusal('start is not a date on the calendar');
  const speedMps = request.speed_kmh / 3.6, mode: SpeedMode = request.speed_basis === 'ground_average' ? 'ground' : 'air';
  const asked = request.model && request.model !== 'auto' ? request.model : null;
  if ((cumulativeM(points).at(-1) ?? 0) < 1000) throw new RouteRefusal('The line is under 1 km: give at least two different points');
  const first = asked ? await pinnedBuild(api, asked, request.run, options.signal) : await autoBuild(api, points, startMs, options);
  if (!first || !hasPacks(first)) throw new RouteRefusal(asked ? `${asked} has no route data for this line` : 'No model with route data covers this line at that start');
  // A model that reaches no turnpoint is the wrong one, not a line with no forecast.
  if (asked && !points.some(point => withinGeographicBounds(point.lat, point.lon, first.manifest.descriptors.bounds))) {
    throw new RouteRefusal(`${asked} does not cover this line: call without model, or with one that covers it`);
  }
  let base = planned(first, points, startMs, speedMps, mode), fallback: { from: string } | null = null;
  if (!asked && base.packs > FALLBACK_PACKS) {
    const next = await coarserBuild(api, first.manifest.model, points, options.signal);
    if (next) { fallback = { from: first.manifest.model }; base = planned(next, points, startMs, speedMps, mode); }
  }
  const { build, frames, plan, packs, hours } = base;
  const parentReads = build.manifest.source?.forcingModel && hours ? PARENT_BASE_READS + hours : 0;
  if (meter.units + packs + parentReads > MAX_ROUTE_READS) {
    throw new RouteRefusal(`This line needs about ${packs + parentReads} forecast reads, more than one call may make: split it at a turnpoint and start the next call at its arrival`);
  }
  const start = departure(frames, startMs, timeZone);
  if (!start?.covered) {
    const hint = start ? ` A start this run holds is ${localDay(start.suggested.ms, timeZone)} ${localTime(start.suggested.ms, timeZone)}.` : '';
    const passed = startMs < now ? 'That start has passed: route flies the coming hours of a run, not past days. ' : '';
    throw new RouteRefusal(`${passed}${request.run ? 'That' : 'The latest'} ${build.manifest.model} run holds no forecast at that start.${hint}${startMs < now ? '' : ' For later days use find with goal xc, or point'}`);
  }

  const cut = AbortSignal.any([options.signal, AbortSignal.timeout(CUT_OFF_MS)]), failed = new Set<string>();
  // Packs start together and the meter counts each only once its request is sent, so the budget counts them as asked.
  const before = meter.units, refused = new Set<string>();
  // Reads still held back for the forcing model's check, until it has read.
  let sent = before, parentLeft = parentReads;
  const forecast = new RouteForecast({
    // A failed or timed-out pack stays unread for the call; past the budget, packs are unread too, never a pass.
    routePack: (pinned, block, day, signal, priority) => {
      const key = packKey(block, day);
      if (failed.has(key)) return Promise.reject(new Error('route pack not read'));
      if (Math.max(sent, meter.units) + parentLeft >= MAX_ROUTE_READS) { refused.add(key); return Promise.reject(new Error('route pack over budget')); }
      sent++;
      refused.delete(key);
      return api.routePack(pinned, block, day, AbortSignal.any([...(signal ? [signal] : []), cut, AbortSignal.timeout(PACK_TIMEOUT_MS)]), priority)
        .catch((error: unknown) => { failed.add(key); throw error; });
    }
  });
  const lost = new Set<string>();
  try {
    const read = await readFlight(forecast, build, points, plan, cut, lost);
    // The forcing model's check reads each flight's own arrivals; one past the budget, or failed, reads unknown everywhere, so rule (a) holds.
    const forcing = async (flown: Flight) => {
      if (!build.manifest.source?.forcingModel) return undefined;
      const unread = flown.samples.map(() => undefined), hours = litHours(flown.samples);
      if (!hours || meter.units + PARENT_BASE_READS + hours > MAX_ROUTE_READS) return unread;
      const lit = daylit(flown.samples), valid = new Map(frames.map(frame => [frame.id, frame.validMs]));
      const reachedAt = flown.samples.map((sample, i) => ({ lat: sample.lat, lon: sample.lon,
        validMs: sample.frame && Number.isFinite(sample.etaMs) && lit(sample, i) ? valid.get(sample.frame) ?? NaN : NaN }));
      return readParent(api, build, reachedAt, cut).catch(() => unread);
    };
    const parent = await forcing(read);
    if (cut.aborted && !options.signal.aborted) throw new RouteRefusal(CUT_OFF_TEXT);
    parentLeft = 0;
    const flight: Flown = { ...read, parent };
    const baseFrames = new Set(read.samples.map(sample => sample.frame));
    // Each alternative is flown in turn on the packs held, reading the hours it reaches within the budget.
    const fly = async (at: number, mps: number) => {
      // Not a speed under 10 km/h, nor a start already past or before the run.
      if (mps * 3.6 < 10 - 1e-6 || cut.aborted || (at < startMs && at < now) || !departure(frames, at, timeZone)?.covered) return null;
      const flown = await readFlight(forecast, build, points, planFlight(build, points, frames, at, mps, mode), cut, lost)
        .catch((error: unknown) => { if (cut.aborted) return null; throw error; });
      if (!flown || routePackReads(build, flown.samples).packs.some(({ block, day }) => refused.has(packKey(block, day)))) return null;
      return { at, mps, flown: { ...flown, parent: await forcing(flown) } };
    };
    // The earlier start is flown last, so the later starts and the slower wing read first within the budget; the answer lists it first.
    const later = { start_plus_30_min: await fly(startMs + 1_800_000, speedMps), start_plus_60_min: await fly(startMs + HOUR_MS, speedMps), speed_minus_5_kmh: await fly(startMs, speedMps - 5 / 3.6) };
    const cases = { start_minus_60_min: await fly(startMs - HOUR_MS, speedMps), ...later };
    // The ground holds at every hour: it comes from every reading of the call, so all flights stand on the same one.
    const flights = [read, ...Object.values(cases).flatMap(item => item ? [item.flown] : [])];
    const line = modelGround(points, flights.flatMap(item => item.samples), flights.flatMap(item => item.values));
    const alternatives = Object.fromEntries(Object.entries(cases).map(([name, item]) => {
      if (!item) return [name, 'not_available'];
      const judged = judge(points, line, item.flown, item.at, item.mps, mode, frames, timeZone);
      const { unforecast_km, ...verdict } = judged.verdict;
      return [name, { ...verdict, ...(unforecast_km ? { unforecast_km } : {}), ...judged.end, ...judged.flags,
        ...(item.flown.samples.every(sample => baseFrames.has(sample.frame)) ? { same_hours_read: true } : {}) }];
    }));
    const judged = judge(points, line, flight, startMs, speedMps, mode, frames, timeZone);
    return answer({ build, points, line, flight, judged, startMs, request, timeZone, isUtcFallback, now, fallback, options, alternatives });
  } catch (error) {
    if (cut.aborted && !options.signal.aborted) throw new RouteRefusal(CUT_OFF_TEXT);
    throw error;
  } finally {
    forecast.dispose();
    console.log('MCP route', { model: build.manifest.model, units: meter.units, packs, asked: sent - before, unread: lost.size, wall_ms: Date.now() - began });
  }
}

type Flown = Flight & { readonly speedSpans: readonly SpeedSpan[] };

/**
 * The model's ground under the line (packs hold no terrain): lift MSL minus lift AGL at the nearest sample with lift,
 * on an even ground line, as `groundOver` expects; NaN without lift anywhere.
 */
export function modelGround(points: readonly Turnpoint[], samples: readonly RouteSample[], values: readonly (RouteSampleValues | null)[]): GroundLine {
  const cumulative = cumulativeM(points), length = cumulative.at(-1) ?? 0;
  const known = samples.flatMap((sample, i) => {
    const value = values[i];
    return value?.liftMslM != null && value.liftAglM != null ? [[sample.atM, value.liftMslM - value.liftAglM] as const] : [];
  });
  const near = (atM: number) => known.length ? known.reduce((best, item) => Math.abs(item[0] - atM) < Math.abs(best[0] - atM) ? item : best)[1] : NaN;
  const groundAt = Array.from({ length: GROUND_SAMPLES }, (_, i) => length * (i / (GROUND_SAMPLES - 1)));
  return { groundAt, ground: Float32Array.from(groundAt, near), cumulative, turnpointGround: cumulative.map(near) };
}

/** Verdict kinds as the answer names them, worst first, as the app ranks them. */
const KINDS = {
  hazard: 'hazard', 'parent-hazard': 'parent_hazard', nolift: 'no_lift', low: 'low_lift_top', headwind: 'headwind', crosswind: 'crosswind',
  unstable: 'unstable', advisory: 'advisory', partial: 'partial', weak: 'weak', unchecked: 'unchecked', ceiling: 'ceiling', none: 'no_forecast'
} as const satisfies Record<Verdict['kind'], string>;
const RANK = Object.keys(KINDS) as Verdict['kind'][];
const STRETCH: Record<Exclude<Kind, 'past'>, string> = {
  hazard: 'hazard', nolift: 'no_lift', low: 'low_lift_top', unstable: 'unstable', advisory: 'advisory', weak: 'weak', good: 'good', unchecked: 'unchecked', none: 'unknown'
};
/** A stretch's condition, `unchecked` where rules (a) or (b) hold a good or weak one, `past` beyond the stop's own stretch. */
type Kind = Condition | 'unchecked' | 'past';

const km = (m: number) => Math.round(m / 1000);
const kmh = (mps: number | null | undefined) => mps == null ? null : Math.round(mps * 3.6) + 0;
const localDay = (ms: number, timeZone: string) => zoneClock(ms, timeZone)?.day ?? new Date(ms).toISOString().slice(0, 10);

/** The lowest usable ceiling (m MSL) over the samples `within` holds, or null. */
const lowestTop = (values: readonly (RouteSampleValues | null)[], within: (i: number) => boolean): number | null =>
  values.reduce<number | null>((low, value, i) => {
    const top = within(i) && value ? pilotCeiling(value.liftMslM, value.cloudBaseM)?.m ?? null : null;
    return top !== null && (low === null || top < low) ? top : low;
  }, null);

/** The last sample sits a rounding error past the line's length: comparisons with a stretch's or the line's end allow it. */
const EDGE_M = 1e-3;

/** Unforecast metres up to `end`, counting only the samples reached. */
const unforecastFor = (flight: Flown, end: number) => {
  const past = flight.samples.findIndex(sample => sample.atM > end + EDGE_M), n = past < 0 ? flight.samples.length : past;
  return unforecastM(flight.samples.slice(0, n), flight.values.slice(0, n), end);
};

/**
 * One flight's verdict, stop and arrivals, with the server's rules on the app's verdict: (a) incomplete checks or an
 * unread parent leave at best `unchecked`; (b) 3-hourly frames too, flagged; (c) an arrival in the dark has no lift;
 * (d) the first joined no-lift or unknown stretch of 2 km stops the flight and sets the verdict it implies.
 */
export function judge(points: readonly Turnpoint[], line: GroundLine, flight: Flown, startMs: number, speedMps: number, mode: SpeedMode, frames: readonly { id: string; stepMs?: number }[], timeZone: string) {
  const length = line.cumulative.at(-1) ?? 0;
  // (c): the app's own night flag, set by the sun where and when the pilot arrives.
  const values = flight.values.map((value, i) => value && darkAt(flight.samples[i]!) ? { ...value, night: true, noLift: true } : value);
  const lit = { ...flight, values };
  const ground = clearedGround(line, flight.samples.map(sample => sample.atM));
  const conditions = values.map((value, i) => condition(value, ground[i] === undefined ? NaN : ground[i]!));
  // A leg the wind blocks from part-way has no `blockedAtM`: its first span without progress is where it stops.
  let stop: Stop | null = firstStop(flight.samples, conditions, length, { blockedAtM: flight.blockedAtM ?? flight.speedSpans.find(span => span.speedMps === null)?.startM ?? null });
  let end = stop?.atM ?? Infinity;
  const reached = (i: number) => flight.samples[i]!.atM <= end && Number.isFinite(flight.samples[i]!.etaMs);
  // The verdict reads only what the pilot reaches, up to and at the stop, and the leg the stop is on.
  const cut = (): Flown => !stop ? lit : {
    ...lit,
    samples: lit.samples.map((sample, i) => reached(i) ? sample : { ...sample, etaMs: NaN }),
    values: values.map((value, i) => reached(i) ? value : null),
    hazardSpans: lit.hazardSpans?.filter(span => span.startM <= end),
    // A leg past the stop has no wind; the stop's own leg keeps the parts up to it, the one that blocks included.
    legs: lit.legs.map((leg, i) => {
      if (line.cumulative[i]! > end) return { ...leg, along: null, cross: null };
      const flownParts = leg.partBounds?.flatMap(([from], j) => from <= end ? [j] : []);
      return flownParts && leg.parts ? { ...leg, parts: flownParts.map(j => leg.parts![j]!), partBounds: flownParts.map(j => leg.partBounds![j]!) } : leg;
    })
  };
  let scored = cut(), shown: Verdict = flightScore(line, scored, speedMps, mode).shown;
  const nightM = flight.samples.find(sample => darkAt(sample))?.atM ?? Infinity;
  // The app names a line no_lift once short no-lift runs add up to its share: the flight lands where they do, before dark.
  if (shown.kind === 'nolift' && stop?.why !== 'no_lift') {
    let sum = 0;
    const atM = conditionRuns(flight.samples, conditions.map((kind, i) => reached(i) && flight.samples[i]!.atM < nightM ? kind : 'none'), length)
      .find(([from, to, kind]) => kind === 'nolift' && (sum += to - from) >= Math.max(NAMED_MIN_M, NAMED_SHARE * length))?.[0];
    if (atM !== undefined && atM < end) {
      stop = { atM, why: 'no_lift' };
      end = atM;
      scored = cut();
      shown = flightScore(line, scored, speedMps, mode).shown;
    }
  }
  // Past a gap stop, nothing from the first arrival after dark on is an arrival either.
  const whole = flightScore(line, {
    ...lit, samples: lit.samples.map(sample => sample.atM >= nightM ? { ...sample, etaMs: NaN } : sample), hazardSpans: lit.hazardSpans?.filter(span => span.startM < nightM)
  }, speedMps, mode).shown;
  const extra: Record<string, unknown> = {};
  // A stop for missing data is no landing: a hazard read past it still wins, flagged.
  const gap = stop?.why === 'unknown' || stop?.why === 'past_run';
  const named = (verdict: Verdict) => verdict.kind === 'hazard' || verdict.kind === 'parent-hazard';
  const beyond = gap && named(whole) && !named(shown);
  if (beyond) { shown = whole; extra.beyond_stop = true; }
  // The forcing model is not read after dark (rule (c) holds those arrivals) or past the run (the stop is partial).
  const parentGap = (i: number) => !!flight.parent && !darkAt(flight.samples[i]!) && !!flight.samples[i]!.frame && !['clear', 'warning'].includes(flight.parent[i]?.state ?? 'unknown');
  const sampleIncomplete = (i: number) => !!(values[i]?.hazardChecksIncomplete || values[i]?.boundaryIncomplete || values[i]?.trailingChecksIncomplete);
  const steps = new Map(frames.map(frame => [frame.id, frame.stepMs ?? HOUR_MS]));
  const sampleCoarse = (i: number) => (steps.get(flight.samples[i]!.frame ?? '') ?? HOUR_MS) > HOUR_MS;
  const parentUnread = flight.samples.some((_, i) => reached(i) && parentGap(i));
  const incomplete = !!flight.crossedChecksIncomplete || flight.samples.some((_, i) => reached(i) && sampleIncomplete(i));
  const threeHourly = flight.samples.some((_, i) => reached(i) && sampleCoarse(i));
  /** Whether a good or weak reading at sample `i` stands unchecked under (a) or (b). */
  const unchecked = (i: number) => !!flight.crossedChecksIncomplete || parentGap(i) || sampleIncomplete(i) || sampleCoarse(i);
  // (a) and (b); 3-hourly frames are flagged whatever the verdict, since their times are coarse.
  if ((incomplete || parentUnread || threeHourly) && (shown.kind === 'ceiling' || shown.kind === 'weak')) {
    if (shown.kind === 'weak') extra.weak = true;
    shown = { kind: 'unchecked', m: lowestTop(values, reached) };
  }
  if (threeHourly) extra.three_hourly = true;
  // (d); after dark there is no lift either.
  if ((stop?.why === 'no_lift' || stop?.why === 'night') && RANK.indexOf(shown.kind) > RANK.indexOf('nolift')) shown = { kind: 'nolift' };
  const when = arrivalClock(flight, startMs, timeZone);
  /** Metres up to the stop over reached samples whose condition passes `test`. */
  const reachedM = (test: (kind: Condition) => boolean) => conditionRuns(flight.samples, conditions.map((kind, i) => reached(i) && test(kind) ? 'in' : 'out'), length, 'out')
    .reduce((sum, [from, to, kind]) => kind === 'in' && from < end ? sum + Math.min(to, end) - from : sum, 0);
  const coveredM = reachedM(kind => kind !== 'none');
  // A stop for missing data leaves the app's own partial verdict; weak by the app's rule, half of what was read.
  if (gap && shown.kind === 'partial' && reachedM(kind => kind === 'weak') * 2 > coveredM) extra.weak = true;
  // A ground average the wind on the part flown equals or beats will not hold, and that mode applies no wind.
  const against = mode === 'ground' ? flight.legs.flatMap(leg => (leg.parts ?? []).map((part, i) => ({ part, fromM: leg.partBounds?.[i]?.[0] ?? Infinity })))
    .find(({ part, fromM }) => fromM <= end && (-part[0] >= speedMps || Math.abs(part[1]) >= speedMps)) : undefined;
  return {
    stop, conditions, reached, unchecked, gap, nightM,
    verdict: { verdict: { kind: KINDS[shown.kind], ...verdictFacts(shown, line, beyond ? lit : scored, when, stop), ...extra }, covered_km: km(coveredM), unforecast_km: km(unforecastFor(flight, stop?.atM ?? length)) },
    end: stop ? { stop: stopFacts(stop, points, line, when, flight.legs) } : { goal: { local_time: when(length) } },
    flags: {
      ...(incomplete ? { checks_incomplete: true } : {}), ...(parentUnread ? { parent_unread: true } : {}),
      ...(against ? { ground_average_unlikely: { km: km(against.fromM), tailwind_kmh: kmh(against.part[0]), crosswind_kmh: kmh(Math.abs(against.part[1])) } } : {})
    }
  };
}

/** When the pilot reaches `atM`, up to where the wind stops progress (that point included); null past it. */
const arrival = (flight: Flown, startMs: number) => (atM: number): number | null => {
  if (!flight.speedSpans.length || (flight.blockedAtM != null && atM > flight.blockedAtM)) return etaAt(flight.samples, atM, flight.speedSpans, startMs, flight.blockedAtM);
  let ms = startMs;
  for (const span of flight.speedSpans) {
    if (span.startM >= atM) return ms;
    if (span.speedMps === null) return null;
    ms += (Math.min(atM, span.endM) - span.startM) / span.speedMps * 1000;
    if (atM <= span.endM) return ms;
  }
  return atM <= (flight.speedSpans.at(-1)?.endM ?? 0) ? ms : null;
};

/** The local clock at which the pilot reaches `atM`: HH:MM rounded to 5 min, with the date on another local day than the start. */
const arrivalClock = (flight: Flown, startMs: number, timeZone: string) => {
  const at = arrival(flight, startMs);
  return (atM: number): string | null => {
    const ms = at(atM);
    if (ms === null) return null;
    const rounded = Math.round(ms / 300_000) * 300_000, text = localTime(rounded, timeZone);
    return text && localDay(rounded, timeZone) !== localDay(startMs, timeZone) ? `${localDay(rounded, timeZone)} ${text}` : text;
  };
};
type When = ReturnType<typeof arrivalClock>;

function stopFacts(stop: Stop, points: readonly Turnpoint[], line: GroundLine, when: When, legs: Flown['legs']) {
  const place = pointAlong(points, line.cumulative, stop.atM);
  // A leg's mean can be light where the wind that blocks is strong: name the wind at the block, the part that starts there
  // (the one before ends at the same metre).
  const part = stop.why === 'wind_blocks' ? legs.flatMap(leg => (leg.parts ?? []).map((wind, i) => ({ wind, bounds: leg.partBounds?.[i] })))
    .findLast(({ bounds }) => bounds && bounds[0] <= stop.atM && stop.atM <= bounds[1])?.wind : undefined;
  return { lat: round(place.lat, 4), lon: round(place.lon, 4), km: km(stop.atM), local_time: when(stop.atM), why: stop.why,
    ...(part ? { tailwind_kmh: kmh(part[0]), crosswind_kmh: kmh(Math.abs(part[1])) } : {}) };
}

function verdictFacts(shown: Verdict, line: GroundLine, flight: Flown, when: When, stop: Stop | null) {
  // Where a sample's stretch starts, halfway back to the one before, as hazards_on_arrival lists it.
  const first = (test: (i: number) => boolean) => {
    const i = flight.samples.findIndex((sample, j) => Number.isFinite(sample.etaMs) && test(j));
    return i < 0 ? undefined : i ? (flight.samples[i - 1]!.atM + flight.samples[i]!.atM) / 2 : flight.samples[0]!.atM;
  };
  switch (shown.kind) {
    case 'hazard': {
      const fromSpans = flight.hazardSpans?.find(span => span.hazard === shown.factor)?.startM;
      const atM = Math.min(fromSpans ?? Infinity, first(i => flight.values[i]?.hazard === shown.factor) ?? Infinity);
      return { factor: shown.factor, ...(Number.isFinite(atM) ? { km: km(atM), local_time: when(atM) } : {}) };
    }
    case 'parent-hazard': {
      const atM = first(i => parentHazard(flight.parent?.[i]) === shown.factor);
      return { forcing_model: shown.model, factor: shown.factor, ...(atM === undefined ? {} : { km: km(atM), local_time: when(atM) }) };
    }
    case 'low': {
      // Rounded down, so a top under 500 m never reads 500.
      const low = (m: number, atM: number) => ({ lift_top_above_model_ground_m: Math.floor(m / 10) * 10, km: km(atM) });
      // The app's crux, between samples too, where that names the line low; else the lowest sample `condition` named low.
      const drawn = crux(line, flight.samples, flight.values);
      if (shown.clearanceM !== null && drawn) return low(shown.clearanceM, drawn.atM);
      const ground = clearedGround(line, flight.samples.map(sample => sample.atM));
      const least = flight.samples.reduce<{ m: number; atM: number } | null>((low, sample, i) => {
        const top = Number.isFinite(sample.etaMs) && flight.values[i] ? pilotCeiling(flight.values[i]!.liftMslM, flight.values[i]!.cloudBaseM)?.m : undefined;
        const m = top === undefined || ground[i] == null ? NaN : top - ground[i]!;
        return m < LOW_CLEARANCE_M && (!low || m < low.m) ? { m, atM: sample.atM } : low;
      }, null);
      return least ? low(least.m, least.atM) : {};
    }
    case 'headwind': case 'crosswind':
      return { leg: [shown.leg + 1, shown.leg + 2], [shown.kind === 'headwind' ? 'headwind_kmh' : 'wind_kmh']: Math.abs(kmh(shown.mps) ?? 0) };
    case 'unstable': return { factor: shown.advisory };
    case 'advisory': return { factor: shown.factor };
    case 'partial': return { covered_to_km: km(stop?.why === 'unknown' || stop?.why === 'past_run' ? stop.atM : shown.coveredM) };
    case 'unchecked': return shown.m === null ? {} : { lift_top_msl_m: round(shown.m, -1) };
    case 'ceiling': return { lift_top_msl_m: round(shown.m, -1), ceiling_is_cloudbase: shown.cloudBase };
    default: return {};
  }
}

interface Answer {
  readonly build: PinnedBuild; readonly points: readonly Turnpoint[]; readonly line: GroundLine; readonly flight: Flown; readonly judged: ReturnType<typeof judge>;
  readonly startMs: number; readonly request: RouteRequest; readonly timeZone: string; readonly isUtcFallback: boolean; readonly now: number;
  readonly fallback: { from: string } | null; readonly options: Options; readonly alternatives: Record<string, unknown>;
}

const NOT_ASSESSED = ['true-terrain', 'glide', 'landing', 'airspace', 'valley-wind', 'lee', 'launch-wind', 'retrieve'] as const;
const MAX_LISTED = 12;

function answer({ build, points, line, flight, judged, startMs, request, timeZone, isUtcFallback, now, fallback, options, alternatives }: Answer) {
  const length = line.cumulative.at(-1) ?? 0, { stop } = judged;
  const when = arrivalClock(flight, startMs, timeZone);
  const gridKm = (PRODUCT.get(build.manifest.model)?.nominalDxMeters ?? 0) / 1000;
  const zone = zoneClock(startMs, timeZone);
  const offsetMin = zone ? Math.round((localMs(zone.day, zone.minute, 'UTC') - startMs) / 60_000) : 0;
  const offset = `${offsetMin < 0 ? '-' : '+'}${String(Math.floor(Math.abs(offsetMin) / 60)).padStart(2, '0')}:${String(Math.abs(offsetMin) % 60).padStart(2, '0')}`;
  const params = new URLSearchParams({ model: build.manifest.model, run: build.manifest.buildId, route: encodeRoute(points), routeAt: new Date(startMs).toISOString(),
    routeSpeed: String(request.speed_kmh), ...(request.speed_basis === 'ground_average' ? { routeMode: 'ground' } : {}), routeFit: '1' });
  return {
    now_utc: new Date(now).toISOString(),
    basis: { ...basis(build, now, line.turnpointGround[0]), ground: 'model', ...(gridKm > 3 ? { terrain_unseen: true } : {}), ...(fallback ? { model_fallback: fallback.from } : {}) },
    time_zone: timeZone, ...(isUtcFallback ? { time_zone_is_utc_fallback: true } : {}),
    length_km: km(length),
    start_local: { date: localDay(startMs, timeZone), weekday: weekday(localDay(startMs, timeZone)), time: localTime(startMs, timeZone), utc_offset: offset,
      ...(request.start ? {} : { start_defaulted: true }), ...(startMs < now ? { in_past: true } : {}) },
    speed_kmh: request.speed_kmh, speed_basis: request.speed_basis,
    ...judged.verdict,
    turnpoints: line.cumulative.map(atM => ({ km: km(atM), arrival: stop && atM > stop.atM ? null : when(atM) })),
    ...judged.end,
    legs: flight.legs.map((leg, i) => ({
      course_deg: Math.round(bearingDeg(points[i]!, points[i + 1]!)) % 360, km: km(line.cumulative[i + 1]! - line.cumulative[i]!),
      ground_speed_kmh: kmh(flight.legSpeedMps[i]), tailwind_kmh: kmh(leg.along), crosswind_kmh: kmh(leg.cross)
    })),
    ...listed('stretches', stretches(flight, judged, length, when)),
    ...listed('hazards_on_arrival', hazardsOnArrival(flight, judged, when)),
    alternatives,
    ...judged.flags,
    app_url: `${options.appOrigin}/?${params}`,
    not_assessed: NOT_ASSESSED
  };
}

function listed<T>(name: string, items: readonly T[]) {
  return items.length > MAX_LISTED ? { [name]: items.slice(0, MAX_LISTED), [`more_${name}`]: items.length - MAX_LISTED } : { [name]: items };
}

/** Runs of one condition along the reached line, short ones merged into a neighbour unless they matter. */
export function stretches({ samples, values }: Flown, judged: ReturnType<typeof judge>, length: number, when: When) {
  const { stop } = judged, end = stop?.atM ?? length;
  // Past the stop only its own no-lift or unknown stretch goes on; what follows is dropped.
  const kinds = judged.conditions.map((kind, i): Kind => {
    if (stop && samples[i]!.atM >= stop.atM && kind !== 'nolift' && kind !== 'none') return 'past';
    // Behind a wind stop a sample is never reached, which is no missing reading.
    if (!Number.isFinite(samples[i]!.etaMs)) return 'past';
    return (kind === 'good' || kind === 'weak') && judged.unchecked(i) ? 'unchecked' : kind;
  });
  // The joined no-lift or unknown stretch the flight stops on is listed whole: it says why. Wind, dark or the run's end stop the list.
  const whole = stop?.why === 'no_lift' || stop?.why === 'unknown';
  const all = conditionRuns(samples, kinds, length), after = all.findIndex(([from, , kind]) => from >= end && kind === 'past');
  const runs = all.slice(0, after < 0 ? all.length : after)
    .filter(([from, , kind]) => kind !== 'past' && (whole ? true : from < end) && from < length)
    .filter(([from]) => from < judged.nightM)
    // Past the stop its stretch goes on only until dark, where rule (c) alone would make it no-lift.
    .map(([from, to, kind]) => ({ from, to: whole && from >= end ? Math.min(to, judged.nightM) : Math.min(to, end), kind }));
  const keep = (run: { from: number; kind: Kind }) => run.kind === 'hazard' || run.kind === 'none' || run.kind === 'unchecked' || (whole && run.from >= end);
  for (let i = 0; i < runs.length;) {
    const run = runs[i]!;
    if (run.to - run.from >= 2000 || keep(run) || runs.length === 1) { i++; continue; }
    const into = i > 0 && !keep(runs[i - 1]!) ? i - 1 : i + 1 < runs.length && !keep(runs[i + 1]!) ? i + 1 : -1;
    if (into < 0) { i++; continue; }
    runs[into] = { ...runs[into]!, from: Math.min(runs[into]!.from, run.from), to: Math.max(runs[into]!.to, run.to) };
    runs.splice(i, 1);
    // Neighbours of one kind join.
    for (let j = 1; j < runs.length; j++) if (runs[j]!.kind === runs[j - 1]!.kind) { runs[j - 1]!.to = runs[j]!.to; runs.splice(j--, 1); }
    i = 0;
  }
  return runs.map(run => {
    // What the pilot meets on the stretch: its lowest top, its middle climb and, for a hazard or advisory, which one.
    const within = samples.flatMap((sample, i) => sample.atM >= run.from && sample.atM <= Math.min(run.to, end) + EDGE_M && sample.atM < judged.nightM && values[i] ? [values[i]!] : []);
    const top = lowestTop(within, () => true), climbs = within.flatMap(value => value.climbMps === null ? [] : [value.climbMps]).sort((a, b) => a - b);
    const factor = run.kind === 'hazard' ? within.find(isHazard)?.hazard
      : run.kind === 'unstable' ? within.some(value => value.advisories.includes('storm-risk')) ? 'storm-risk' : 'unstable'
      : run.kind === 'advisory' ? within.map(weatherAdvisory).find(Boolean)
      : run.kind === 'weak' && within.some(value => value.overdeveloped) ? 'overdeveloped' : undefined;
    const lift = run.kind === 'none' || run.kind === 'nolift' ? {} : { ...(top === null ? {} : { lift_top_msl_m: round(top, -1) }), ...(climbs.length ? { climb_mps: round(climbs[(climbs.length - 1) >> 1]!, 1) } : {}) };
    return { kind: STRETCH[run.kind as Exclude<Kind, 'past'>], ...(factor ? { factor } : {}), from_km: km(run.from), to_km: km(run.to), local_time: when(run.from), ...lift };
  });
}

/** Hazards met on arrival: at samples, in crossed native cells and in the forcing model's check; same-factor neighbours merged. */
function hazardsOnArrival(flight: Flown, judged: ReturnType<typeof judge>, when: When) {
  const found: { from: number; to: number; factor: string; forcing?: string; beyond?: true; advisory?: true }[] = [];
  const end = judged.stop?.atM ?? Infinity;
  // Past a stop for missing data, hazards read are still listed, flagged.
  const inList = (i: number) => judged.reached(i) || (judged.gap && Number.isFinite(flight.samples[i]!.etaMs) && flight.samples[i]!.frame !== null && flight.samples[i]!.atM < judged.nightM);
  const spans = flight.samples.map((sample, i, all) => [i ? (all[i - 1]!.atM + sample.atM) / 2 : sample.atM, i + 1 < all.length ? (sample.atM + all[i + 1]!.atM) / 2 : sample.atM] as const);
  flight.samples.forEach((_, i) => {
    if (!inList(i)) return;
    const value = flight.values[i], beyond = judged.reached(i) ? {} : { beyond: true as const };
    if (isHazard(value)) found.push({ from: spans[i]![0], to: spans[i]![1], factor: value!.hazard!, ...beyond });
    // Storm risk is an advisory, not a hazard, but a line's storms are asked for: it is listed whatever the verdict.
    else if (value?.advisories.includes('storm-risk')) found.push({ from: spans[i]![0], to: spans[i]![1], factor: 'storm-risk', advisory: true, ...beyond });
    const warned = parentHazard(flight.parent?.[i]);
    if (warned && warned !== 'hazard-data-missing') found.push({ from: spans[i]![0], to: spans[i]![1], factor: warned, forcing: flight.parent![i]!.model, ...beyond });
  });
  for (const span of flight.hazardSpans ?? []) {
    if (span.hazard === 'hazard-data-missing') continue;
    // One met at the stop itself keeps its length: clipped, it would be none.
    if (span.startM <= end) found.push({ from: span.startM, to: judged.gap || span.startM === end ? span.endM : Math.min(span.endM, end), factor: span.hazard });
    else if (judged.gap && span.startM < judged.nightM) found.push({ from: span.startM, to: span.endM, factor: span.hazard, beyond: true });
  }
  found.sort((a, b) => a.from - b.from);
  const merged: typeof found = [];
  for (const item of found) {
    const last = merged.findLast(other => other.factor === item.factor && other.forcing === item.forcing && other.beyond === item.beyond && other.advisory === item.advisory);
    if (last && item.from <= last.to + 1) last.to = Math.max(last.to, item.to); else merged.push({ ...item });
  }
  return merged.map(item => ({ from_km: km(item.from), to_km: km(item.to), factor: item.factor, local_time: when(item.from), ...(item.forcing ? { forcing_model: item.forcing } : {}), ...(item.beyond ? { beyond_stop: true } : {}), ...(item.advisory ? { advisory: true } : {}) }));
}
