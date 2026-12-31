import { MINUTE_MS } from '@av/contracts/time';
import { SPLIT_GRIB_USER_AGENT, type SplitSource } from './source.js';
import { recentSourceCycles } from '../source.js';
import { DEFAULT_PROBE_TIMEOUT_MS } from '@av/contracts';
import { splitGribFieldUrl, validateSplitGribCycle } from './fields.js';
import pRetry, { AbortError } from 'p-retry';
import { connectFailure } from '../retriable.js';
import { stacCycleMissing, StacUnavailableError } from './stac.js';


const PROBE_CONCURRENCY = 4;
const PROBE_ATTEMPTS = 3;
const ADMISSION_WAIT_MINUTES = 40;
const UNREACHABLE_WAIT_MINUTES = 3;
const ADMISSION_POLL_MS = MINUTE_MS;

export function candidateSplitGribCycles(source: SplitSource, now = new Date(), lag = source.upstream.discoveryLagHours, count = source.upstream.discoveryCandidates): string[] {
  return recentSourceCycles(now, source.model.forecast.cycleHoursUtc, lag, count);
}

/**
 * Sentinel URLs that must be present on DWD Open Data before a 00/06/12/18 UTC
 * Split GRIB main run is admitted. Probes cover field families and profile endpoints;
 * acquisition still checks every required object.
 */
export function splitGribRunSentinelUrls(source: SplitSource,
  cycleIso: string,
  options: {
    readonly lastForecastHour?: number;
    readonly baseUrl?: string;
    readonly urlTemplate?: string;
  } = {}
): string[] {
  const cycle = validateSplitGribCycle(source, cycleIso);
  const lastHour = options.lastForecastHour ?? source.model.forecast.hours.at(-1)!;
  const firstHour = source.model.forecast.hours[0]!;
  const lowestLevel = source.levels[0]!;
  const highestLevel = source.levels.at(-1)!;
  const target = { baseUrl: options.baseUrl, urlTemplate: options.urlTemplate };
  // Surface and auxiliary fields at the first frame as well as the last, so a run whose early hours are missing
  // (posted out of order, or a post-processed field such as ICON-EU MH still absent) is not admitted. Middle hours
  // are not probed; the trigger checks them, and acquisition still reads every object.
  const surfaceAt = (hour: number) => [
    ...[source.fields.surfacePressure, source.fields.temperature2m, source.fields.specificHumidity2m, source.fields.sensibleHeatFlux, source.fields.latentHeatFlux]
      .map(field => splitGribFieldUrl(source, field, cycle, { hour, ...target })),
    ...(source.model.layers.includes('precip-rate') ? [splitGribFieldUrl(source, source.fields.precipitation!, cycle, { hour, ...target })] : []),
    ...Object.values(source.upstream.auxSurface ?? {}).map(spec => splitGribFieldUrl(source, spec.field, cycle, { hour, ...target })),
    ...Object.values(source.upstream.auxLevels ?? {}).flatMap(spec => [lowestLevel, highestLevel].map(level => splitGribFieldUrl(source, spec.field, cycle, { hour, level, ...target })))
  ];
  const surfaceTail = [...new Set([...surfaceAt(lastHour), ...(firstHour === lastHour ? [] : surfaceAt(firstHour))])];
  const coordinateSentinels = source.upstream.nativeGrid
    ? [source.upstream.nativeGrid.latitude.field, source.upstream.nativeGrid.longitude.field]
        .map(field => splitGribFieldUrl(source, field, cycle, target))
    : [];
  if (source.model.capabilities.verticalCoordinate === 'isobaric') {
    return [
      ...coordinateSentinels,
      splitGribFieldUrl(source, source.fields.staticTerrain, cycle, target),
      ...surfaceTail,
      ...[source.fields.height!, source.fields.temperature].flatMap(field => [lowestLevel, highestLevel].map(level => splitGribFieldUrl(source, field, cycle, { hour: lastHour, level, ...target })))
    ];
  }
  const topHalfLevel = source.halfLevels[0]!;
  const bottomHalfLevel = source.halfLevels.at(-1)!;
  return [
    ...coordinateSentinels,
    splitGribFieldUrl(source, source.fields.staticTerrain, cycle, target),
    ...[topHalfLevel, bottomHalfLevel].map(level => splitGribFieldUrl(source, source.fields.halfLevelHeight!, cycle, { level, ...target })),
    ...surfaceTail,
    ...[source.fields.temperature, source.fields.pressure!].flatMap(field => [lowestLevel, highestLevel].map(level => splitGribFieldUrl(source, field, cycle, { hour: lastHour, level, ...target })))
  ];
}

function probeFailure(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  const code = cause && typeof cause === 'object' && 'code' in cause ? ` (${String(cause.code)})` : '';
  return `${error instanceof Error ? error.message : String(error)}${code}`.slice(0, 256);
}

interface ProbeResult {
  readonly reason: string | undefined;
  readonly answered: boolean;
  readonly connectFailed: boolean;
}

class ProbeFailure extends Error {
  constructor(message: string, readonly final = false, readonly connectFailed = false) { super(message); }
}

async function probeSentinel(url: string, fetchFn: typeof fetch, signal: AbortSignal): Promise<ProbeResult> {
  let answered = false;
  try {
    await pRetry(async () => {
      let response: Response;
      try { response = await fetchFn(url, { headers: { Range: 'bytes=0-0', 'User-Agent': SPLIT_GRIB_USER_AGENT }, signal: AbortSignal.any([signal, AbortSignal.timeout(DEFAULT_PROBE_TIMEOUT_MS)]) }); }
      catch (error) { signal.throwIfAborted(); throw new ProbeFailure(probeFailure(error), false, connectFailure(error)); }
      answered = true;
      try {
        if (response.ok) return;
        const failure = `HTTP ${response.status}`;
        throw response.status !== 408 && response.status !== 429 && response.status < 500 ? new AbortError(new ProbeFailure(failure, true)) : new ProbeFailure(failure);
      } finally { await response.body?.cancel(); }
    }, { retries: PROBE_ATTEMPTS - 1, minTimeout: 250, signal });
    return { reason: undefined, answered: true, connectFailed: false };
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof ProbeFailure)) throw error;
    return { reason: error.final ? error.message : `${error.message} after ${PROBE_ATTEMPTS} attempts`, answered, connectFailed: !answered && error.connectFailed };
  }
}

interface CycleProbeResult {
  readonly failed: string[];
  readonly answered: boolean;
  readonly unreachable: boolean;
}

/** Probes one cycle's sentinels on `signal`; throws only when `cancel` aborts. Returns the failures, empty when the cycle is complete. */
async function probeSplitGribCycle(sentinelUrls: readonly string[], fetchFn: typeof fetch, signal: AbortSignal, cancel?: AbortSignal): Promise<CycleProbeResult> {
  let answered = false;
  let connectFailed = false;
  for (let offset = 0; offset < sentinelUrls.length; offset += PROBE_CONCURRENCY) {
    cancel?.throwIfAborted();
    const urls = sentinelUrls.slice(offset, offset + PROBE_CONCURRENCY);
    const probes = await Promise.allSettled(urls.map(url => probeSentinel(url, fetchFn, signal)));
    cancel?.throwIfAborted();
    const failed: string[] = [];
    for (let index = 0; index < probes.length; index++) {
      const probe = probes[index]!;
      if (probe.status === 'rejected') {
        if (connectFailure(probe.reason)) connectFailed = true;
        failed.push(`${urls[index]}: ${probeFailure(probe.reason)}`);
      } else {
        if (probe.value.answered) answered = true;
        if (probe.value.connectFailed) connectFailed = true;
        if (probe.value.reason) failed.push(`${urls[index]}: ${probe.value.reason}`);
      }
    }
    if (failed.length || signal.aborted) return { failed, answered, unreachable: !answered && connectFailed };
  }
  return { failed: [], answered: true, unreachable: false };
}

interface MissingObjectsResult extends CycleProbeResult {
  readonly hosts: readonly string[];
}

/**
 * What a cycle still lacks: failed sentinel probes, or for a STAC source every needed field step not yet listed. A
 * search the transport kept failing counts as missing; any other STAC error (schema, identity, 4xx) fails at once.
 */
async function missingObjects(source: SplitSource, cycle: string, fetchFn: typeof fetch, signal: AbortSignal, outer: AbortSignal | undefined, baseUrl?: string): Promise<MissingObjectsResult> {
  if (!source.upstream.stac) {
    const primaryUrls = splitGribRunSentinelUrls(source, cycle, { baseUrl });
    const hosts = primaryUrls[0] ? [new URL(primaryUrls[0]).host] : [];
    const primary = await probeSplitGribCycle(primaryUrls, fetchFn, signal, outer);
    if (primary.unreachable && !signal.aborted && !baseUrl && source.upstream.mirrorUrlTemplates?.length) {
      for (const urlTemplate of source.upstream.mirrorUrlTemplates) {
        if (signal.aborted) break;
        const mirrorUrls = splitGribRunSentinelUrls(source, cycle, { urlTemplate });
        if (mirrorUrls[0]) hosts.push(new URL(mirrorUrls[0]).host);
        const mirror = await probeSplitGribCycle(mirrorUrls, fetchFn, signal, outer);
        if (!mirror.failed.length || mirror.answered) return { ...mirror, hosts };
      }
    }
    return { ...primary, hosts };
  }
  try { return { failed: await stacCycleMissing(source, cycle, { fetchImpl: fetchFn, signal, stopOnMissing: true }), answered: true, unreachable: false, hosts: [] }; } catch (error) {
    outer?.throwIfAborted();
    // A search cut off by the discovery deadline reports as missing, so the per-cycle summary survives.
    if (!(error instanceof StacUnavailableError) && !signal.aborted) throw error;
    return { failed: [error instanceof Error ? error.message : String(error)], answered: true, unreachable: false, hosts: [] };
  }
}

export async function discoverSplitGribRun(source: SplitSource,
  options: { readonly now?: Date; readonly baseUrl?: string; readonly fetchImpl?: typeof fetch; readonly signal?: AbortSignal } = {}
): Promise<string> {
  options.signal?.throwIfAborted();
  // Fake timers drive this deadline in tests, so it uses setTimeout rather than AbortSignal.timeout.
  const deadline = new AbortController(), expired = deadline.signal;
  const timer = setTimeout(() => deadline.abort(new Error('Split GRIB discovery deadline exceeded')), source.upstream.discoveryCandidates * DEFAULT_PROBE_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, expired]) : expired;
  const failures: string[] = [];
  try {
    for (const cycle of candidateSplitGribCycles(source, options.now)) {
      if (expired.aborted) break;
      const { failed } = await missingObjects(source, cycle, options.fetchImpl ?? fetch, signal, options.signal, options.baseUrl);
      if (!failed.length && !expired.aborted) return cycle;
      failures.push(`${cycle}: ${failed.join(', ') || 'discovery deadline exceeded'}`);
    }
    throw new Error(`No complete ${source.upstream.provider} Split GRIB main run found across candidate cycles${expired.aborted ? '; discovery deadline exceeded' : ''}: ${failures.join('; ')}`);
  } finally { clearTimeout(timer); }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Admits a pinned cycle with the discovery sentinels, waiting up to 40 min for late objects: a trigger can fire
 * before the provider has posted every field. Fails after 3 min when no configured host answers at all.
 */
export async function admitSplitGribRun(source: SplitSource, cycleIso: string,
  options: { readonly baseUrl?: string; readonly fetchImpl?: typeof fetch; readonly signal?: AbortSignal } = {}
): Promise<string> {
  const cycle = validateSplitGribCycle(source, cycleIso);
  const fetchFn = options.fetchImpl ?? fetch;
  const waitMs = ADMISSION_WAIT_MINUTES * MINUTE_MS;
  const startedAt = Date.now();
  const deadline = startedAt + waitMs;
  const unreachableDeadline = startedAt + UNREACHABLE_WAIT_MINUTES * MINUTE_MS;
  // A hanging upstream cannot stretch the wait past the job: probes stop a few minutes after the deadline.
  const bound = AbortSignal.timeout(waitMs + 5 * MINUTE_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, bound]) : bound;
  let everAnswered = false;
  for (;;) {
    const { failed, answered, unreachable, hosts } = await missingObjects(source, cycle, fetchFn, signal, signal, options.baseUrl);
    if (!failed.length) return cycle;
    if (answered) everAnswered = true;
    const error = `sentinel unavailable: ${failed.slice(0, 2).join(', ')}`;
    if (!everAnswered && unreachable && Date.now() + ADMISSION_POLL_MS > unreachableDeadline) {
      throw new Error(`Pinned ${source.upstream.provider} Split GRIB cycle ${cycle}: this machine cannot reach ${hosts.join(', ')}: ${error}`);
    }
    if (Date.now() + ADMISSION_POLL_MS > deadline) throw new Error(`Pinned ${source.upstream.provider} Split GRIB cycle ${cycle} is incomplete after ${ADMISSION_WAIT_MINUTES} min: ${error}`);
    console.error(JSON.stringify({ phase: 'cycle-admission', cycle, state: 'waiting', error }));
    await pause(ADMISSION_POLL_MS, signal);
  }
}
