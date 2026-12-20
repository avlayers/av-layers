import { STATUS_OUTSIDE, STATUS_VALID, type ActivationConfirmation } from '@av/contracts';
import * as z from 'zod';
import { decodeLayerState, type PointSampleRow } from './extract.js';
import { resolveAsOf, type LedgerSegment } from './ledger.js';
import type { StationEpochMapping } from './roster.js';

export const observationRecordSchema = z.strictObject({
  stationId: z.string().min(1),
  epochId: z.string().min(1),
  observedAt: z.string().datetime(),
  windowSeconds: z.number().int().nonnegative(),
  receivedAt: z.string().datetime(),
  revision: z.number().int().positive(),
  retracted: z.boolean().optional(),
  qcPassed: z.boolean(),
  windUMps: z.number().finite().nullable().optional(),
  windVMps: z.number().finite().nullable().optional(),
  gustMps: z.number().finite().nullable().optional(),
  gustWindowSeconds: z.number().int().nonnegative().nullable().optional(),
  tempC: z.number().finite().nullable().optional(),
  dewpointC: z.number().finite().nullable().optional()
});
export type ObservationRecord = z.infer<typeof observationRecordSchema>;

export interface ForecastDescriptorsSnapshot {
  readonly model: string;
  readonly buildId: string;
  readonly cycle: string;
  readonly forcingCycle?: string;
  readonly frames?: readonly { readonly id: string; readonly validTime: string }[];
  readonly descriptors: {
    readonly layers: Readonly<Record<string, { readonly timeSupport?: string; readonly definition?: unknown }>>;
  };
}

export interface MatchupBuildInput {
  readonly descriptors: ForecastDescriptorsSnapshot;
  readonly rows: readonly PointSampleRow[];
  readonly omitUncoveredPoints?: boolean;
  readonly rosterCoordIds?: ReadonlySet<string>;
}

const VERIFICATION_LAYERS = ['wind-10m-u', 'wind-10m-v', 'wind-gust-10m', 'sfc-temp-c', 'sfc-dewpoint-c'] as const;

export type MatchupMode = 'evaluation' | 'retrospective';

interface MatchupResult {
  readonly mode: MatchupMode;
  readonly decisionUtc: string;
  readonly validUtc: string;
  readonly truthCutoffUtc: string;
  readonly stationId: string;
  readonly epochId: string;
  readonly coordId: string;
  readonly status:
    | 'matched'
    | 'sensor-silent'
    | 'decision-after-valid'
    | 'forecast-unconfirmed'
    | 'forecast-insufficient-lead'
    | 'forecast-unarchived'
    | 'forecast-gap'
    | 'forecast-missing-lead'
    | 'outside-domain'
    | 'epoch-inactive'
    | 'license-disallowed';
  readonly buildId: string | null;
  readonly cycle: string | null;
  readonly forcingCycle: string | null;
  readonly confirmedAt: string | null;
  readonly effectiveLeadMs: number | null;
  readonly forecast: {
    readonly wind10mU: number | null;
    readonly wind10mV: number | null;
    readonly windGust10m: number | null;
    readonly sfcTempC: number | null;
    readonly sfcDewpointC: number | null;
  } | null;
  readonly observation: {
    readonly observedAt: string;
    readonly revision: number;
    readonly windUMps: number | null;
    readonly windVMps: number | null;
    readonly gustMps: number | null;
    readonly tempC: number | null;
    readonly dewpointC: number | null;
  } | null;
  readonly gustComparable: boolean;
  readonly gustExclusionReason: string | null;
}

const DEFAULT_TIME_TOLERANCE_MS = 10 * 60_000;

function validValue(row: PointSampleRow, layer: string): number | null {
  const state = row.states[layer];
  if (state === undefined || decodeLayerState(state).status !== STATUS_VALID) return null;
  const value = row.values[layer];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Archive reads and direct matchups select the same correction regardless of input order. */
export function compareObservationRevision(a: ObservationRecord, b: ObservationRecord): number {
  const order = a.revision - b.revision || Date.parse(a.receivedAt) - Date.parse(b.receivedAt);
  if (order) return order;
  const left = JSON.stringify(a), right = JSON.stringify(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

function selectObservation(
  observations: readonly ObservationRecord[],
  stationId: string,
  epochId: string,
  validMs: number,
  truthCutoffMs: number,
  toleranceMs: number
): ObservationRecord | null {
  // Key by numeric observedMs so differing ISO-8601 formatting (e.g. Z vs .000Z) merges revisions cleanly.
  const latestByTime = new Map<number, ObservationRecord>();
  for (const raw of observations) {
    const obs = observationRecordSchema.parse(raw);
    if (obs.stationId !== stationId || obs.epochId !== epochId) continue;
    const observedMs = Date.parse(obs.observedAt);
    if (Date.parse(obs.receivedAt) > truthCutoffMs || observedMs > truthCutoffMs) continue;
    const prev = latestByTime.get(observedMs);
    if (!prev || compareObservationRevision(obs, prev) > 0) latestByTime.set(observedMs, obs);
  }
  let best: ObservationRecord | null = null;
  let bestMs = Number.POSITIVE_INFINITY;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const [observedMs, obs] of latestByTime.entries()) {
    if (obs.retracted || !obs.qcPassed) continue;
    const delta = Math.abs(observedMs - validMs);
    if (delta > toleranceMs) continue;
    if (delta < bestDelta || (delta === bestDelta && observedMs < bestMs)) {
      best = obs;
      bestMs = observedMs;
      bestDelta = delta;
    }
  }
  return best;
}

function classifyGustComparability(
  modelLayerDef: { readonly timeSupport?: string; readonly definition?: unknown } | undefined,
  obsGustMps: number | null,
  obsGustWindowSeconds: number | null
): { comparable: boolean; reason: string | null } {
  if (obsGustMps === null) return { comparable: false, reason: 'missing-observed-gust' };
  if (!modelLayerDef) return { comparable: false, reason: 'unknown-forecast-gust-support' };
  const defText = typeof modelLayerDef.definition === 'string'
    ? modelLayerDef.definition.toLowerCase()
    : modelLayerDef.definition && typeof modelLayerDef.definition === 'object'
      ? JSON.stringify(modelLayerDef.definition).toLowerCase()
      : '';
  const isIntervalMax = modelLayerDef.timeSupport === 'interval-maximum' || defText.includes('vmax') || defText.includes('interval-max');
  const isInstantaneous = !isIntervalMax && modelLayerDef.timeSupport === 'valid-time';
  if (!isIntervalMax && !isInstantaneous) return { comparable: false, reason: 'unknown-forecast-gust-support' };
  if (obsGustWindowSeconds === null) return { comparable: false, reason: 'unknown-observed-gust-window' };
  if (isIntervalMax && (obsGustWindowSeconds < 1800 || obsGustWindowSeconds > 3600)) {
    return { comparable: false, reason: 'incompatible-gust-window' };
  }
  if (isInstantaneous && obsGustWindowSeconds >= 1800) {
    return { comparable: false, reason: 'incompatible-gust-window' };
  }
  return { comparable: true, reason: null };
}

/**
 * Joins a vetted station epoch and its observations (at `truthCutoffUtc`) to the as-issued forecast confirmed by
 * `decisionUtc`. Defaults to `mode: 'evaluation'`, requiring `decisionMs <= validMs`, `confirmedMs <= decisionMs`,
 * and `validMs - confirmedMs >= minLeadMs`; pass `mode: 'retrospective'` to inspect post-valid decisions.
 */
export function joinAsIssuedStationForecast(options: {
  decisionUtc: string;
  validUtc: string;
  truthCutoffUtc: string;
  epoch: number;
  stationEpoch: StationEpochMapping;
  observations: readonly ObservationRecord[];
  segments: readonly LedgerSegment[];
  confirmations: readonly ActivationConfirmation[];
  builds: ReadonlyMap<string, MatchupBuildInput>;
  timeToleranceMs?: number;
  mode?: MatchupMode;
  minLeadMs?: number;
}): MatchupResult {
  const { decisionUtc, validUtc, truthCutoffUtc, epoch, stationEpoch, observations, segments, confirmations, builds } = options;
  const mode: MatchupMode = options.mode ?? 'evaluation';
  const minLeadMs = options.minLeadMs ?? 0;
  const decisionMs = Date.parse(decisionUtc);
  const validMs = Date.parse(validUtc);
  const truthCutoffMs = Date.parse(truthCutoffUtc);
  const toleranceMs = options.timeToleranceMs ?? DEFAULT_TIME_TOLERANCE_MS;
  if (mode !== 'evaluation' && mode !== 'retrospective') {
    throw new RangeError('Invalid matchup mode');
  }
  if (!Number.isFinite(decisionMs)) {
    throw new RangeError('Invalid decisionUtc');
  }
  if (!Number.isFinite(validMs) || !Number.isFinite(truthCutoffMs) || truthCutoffMs < validMs) {
    throw new RangeError('Invalid validUtc or truthCutoffUtc (truthCutoffUtc must be >= validUtc)');
  }
  if (!Number.isFinite(toleranceMs) || toleranceMs < 0) {
    throw new RangeError('Invalid timeToleranceMs');
  }
  if (!Number.isFinite(minLeadMs) || minLeadMs < 0) {
    throw new RangeError('Invalid minLeadMs');
  }

  if (!stationEpoch.license.allowRetention || !stationEpoch.license.allowEvaluation) {
    return {
      mode, decisionUtc, validUtc, truthCutoffUtc,
      stationId: stationEpoch.stationId, epochId: stationEpoch.epochId, coordId: stationEpoch.coordId,
      status: 'license-disallowed', buildId: null, cycle: null, forcingCycle: null, confirmedAt: null, effectiveLeadMs: null,
      forecast: null, observation: null, gustComparable: false, gustExclusionReason: 'license-disallowed'
    };
  }

  const obs = selectObservation(observations, stationEpoch.stationId, stationEpoch.epochId, validMs, truthCutoffMs, toleranceMs);
  const obsOut = obs ? {
    observedAt: obs.observedAt,
    revision: obs.revision,
    windUMps: obs.windUMps ?? null,
    windVMps: obs.windVMps ?? null,
    gustMps: obs.gustMps ?? null,
    tempC: obs.tempC ?? null,
    dewpointC: obs.dewpointC ?? null
  } : null;

  const base = {
    mode, decisionUtc, validUtc, truthCutoffUtc,
    stationId: stationEpoch.stationId, epochId: stationEpoch.epochId, coordId: stationEpoch.coordId,
    observation: obsOut
  };

  if (validMs < Date.parse(stationEpoch.effectiveFrom)
      || (stationEpoch.effectiveTo !== null && validMs >= Date.parse(stationEpoch.effectiveTo))) {
    return { ...base, status: 'epoch-inactive', buildId: null, cycle: null, forcingCycle: null, confirmedAt: null, effectiveLeadMs: null, forecast: null, gustComparable: false, gustExclusionReason: 'epoch-inactive' };
  }

  if (mode === 'evaluation' && decisionMs > validMs) {
    return { ...base, status: 'decision-after-valid', buildId: null, cycle: null, forcingCycle: null, confirmedAt: null, effectiveLeadMs: null, forecast: null, gustComparable: false, gustExclusionReason: 'decision-after-valid' };
  }

  const active = resolveAsOf(segments, confirmations, epoch, decisionUtc);
  if (active.status === 'gap') {
    return { ...base, status: 'forecast-gap', buildId: null, cycle: null, forcingCycle: null, confirmedAt: null, effectiveLeadMs: null, forecast: null, gustComparable: false, gustExclusionReason: 'forecast-gap' };
  }
  if (active.status !== 'confirmed') {
    return { ...base, status: 'forecast-unconfirmed', buildId: active.status === 'unconfirmed' ? active.buildId : null, cycle: null, forcingCycle: null, confirmedAt: null, effectiveLeadMs: null, forecast: null, gustComparable: false, gustExclusionReason: 'forecast-unconfirmed' };
  }

  const confirmedMs = Date.parse(active.confirmedAt);
  if (!Number.isFinite(confirmedMs) || (mode === 'evaluation' && confirmedMs > decisionMs)) {
    return { ...base, status: 'forecast-unconfirmed', buildId: active.buildId, cycle: null, forcingCycle: null, confirmedAt: null, effectiveLeadMs: null, forecast: null, gustComparable: false, gustExclusionReason: 'forecast-unconfirmed' };
  }

  const effectiveLeadMs = validMs - confirmedMs;
  const build = builds.get(active.buildId);
  if (mode === 'evaluation' && effectiveLeadMs < minLeadMs) {
    return { ...base, status: 'forecast-insufficient-lead', buildId: active.buildId, cycle: build?.descriptors.cycle ?? null, forcingCycle: build?.descriptors.forcingCycle ?? null, confirmedAt: active.confirmedAt, effectiveLeadMs, forecast: null, gustComparable: false, gustExclusionReason: 'forecast-insufficient-lead' };
  }

  if (!build) {
    return { ...base, status: 'forecast-unarchived', buildId: active.buildId, cycle: null, forcingCycle: null, confirmedAt: active.confirmedAt, effectiveLeadMs, forecast: null, gustComparable: false, gustExclusionReason: 'forecast-unarchived' };
  }
  const hasFrameInManifest = build.descriptors.frames
    ? build.descriptors.frames.some(f => Date.parse(f.validTime) === validMs)
    : undefined;
  const row = build.rows.find(r => r.coordId === stationEpoch.coordId && Date.parse(r.validTime) === validMs);
  if (!row) {
    let missingStatus: 'forecast-missing-lead' | 'outside-domain' | 'forecast-unarchived';
    if (hasFrameInManifest === false || hasFrameInManifest === undefined) {
      missingStatus = 'forecast-missing-lead';
    } else if (
      build.omitUncoveredPoints === true
      && build.rosterCoordIds !== undefined
      && build.rosterCoordIds.has(stationEpoch.coordId)
    ) {
      missingStatus = 'outside-domain';
    } else {
      missingStatus = 'forecast-unarchived';
    }
    return { ...base, status: missingStatus, buildId: active.buildId, cycle: build.descriptors.cycle, forcingCycle: build.descriptors.forcingCycle ?? null, confirmedAt: active.confirmedAt, effectiveLeadMs, forecast: null, gustComparable: false, gustExclusionReason: missingStatus };
  }
  const evalStates = VERIFICATION_LAYERS.map(l => row.states[l]).filter((s): s is number => s !== undefined);
  const statesToCheck = evalStates.length > 0 ? evalStates : Object.values(row.states);
  if (statesToCheck.length > 0 && statesToCheck.every(s => decodeLayerState(s).status === STATUS_OUTSIDE)) {
    return { ...base, status: 'outside-domain', buildId: active.buildId, cycle: build.descriptors.cycle, forcingCycle: build.descriptors.forcingCycle ?? null, confirmedAt: active.confirmedAt, effectiveLeadMs, forecast: null, gustComparable: false, gustExclusionReason: 'outside-domain' };
  }

  const forecast = {
    wind10mU: validValue(row, 'wind-10m-u'),
    wind10mV: validValue(row, 'wind-10m-v'),
    windGust10m: validValue(row, 'wind-gust-10m'),
    sfcTempC: validValue(row, 'sfc-temp-c'),
    sfcDewpointC: validValue(row, 'sfc-dewpoint-c')
  };

  if (!obsOut) {
    return { ...base, status: 'sensor-silent', buildId: active.buildId, cycle: build.descriptors.cycle, forcingCycle: build.descriptors.forcingCycle ?? null, confirmedAt: active.confirmedAt, effectiveLeadMs, forecast, gustComparable: false, gustExclusionReason: 'sensor-silent' };
  }

  const gustWindow = obs?.gustWindowSeconds ?? stationEpoch.gustWindowSeconds;
  const gustCheck = forecast.windGust10m === null
    ? { comparable: false, reason: 'missing-forecast-gust' }
    : classifyGustComparability(build.descriptors.descriptors.layers['wind-gust-10m'], obsOut.gustMps, gustWindow);

  return {
    ...base,
    status: 'matched',
    buildId: active.buildId,
    cycle: build.descriptors.cycle,
    forcingCycle: build.descriptors.forcingCycle ?? null,
    confirmedAt: active.confirmedAt,
    effectiveLeadMs,
    forecast,
    gustComparable: gustCheck.comparable,
    gustExclusionReason: gustCheck.reason
  };
}
