import * as z from 'zod';

const KMH_PER_MPS = 3.6;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/**
 * Gust taper constants mirrored from `packages/soaring/src/parameters.ts` and
 * `packages/soaring/src/star-rating.ts:224-230` (kept local so `@av/archive` avoids
 * altering workspace lockfile/producer hashes).
 */
const STAR_GUST_ANCHORS: readonly (readonly [number, number])[] = [[24, 5], [30, 3], [36, 1], [40, 0.5]];
const STAR_GUST_SUPPORT_ANCHORS: readonly (readonly [number, number])[] = [[0, 0], [1, 3], [3, 6]];
const CONVECTIVE_GUST_KMH_PER_MPS = 4.3;
const MAXIMUM_CONVECTIVE_GUST_KMH = 8;
const STAR_GUST_TAPER_START_KMH = 24;
const STAR_GUST_TAPER_OFF_KMH = 36;
const STAR_GUST_HAZARD_KMH = 44;

/** @internal */
export const BASELINE_IFS_GUST_COEFF = 7.71;
const DEFAULT_IFS_GUST_COEFF_CANDIDATES: readonly number[] = [4.5, 5.0, 5.5, 6.0, 6.5, 7.0, 7.25, 7.5, 7.71];
const DEFAULT_TAIL_THRESHOLD_MPS = STAR_GUST_TAPER_OFF_KMH / KMH_PER_MPS; // 10 m/s = 36 km/h

const gustStudySampleSchema = z.strictObject({
  stationId: z.string().min(1),
  validUtc: z.string().datetime(),
  observedGustMps: z.number().finite().nonnegative(),
  forecastWind10mMps: z.number().finite().nonnegative(),
  forecastGustMps: z.number().finite().nonnegative(),
  uStarMps: z.number().finite().nonnegative().nullable().optional(),
  convectiveGustMps: z.number().finite().nonnegative().nullable().optional(),
  wStarMps: z.number().finite().nonnegative().nullable().optional(),
  elevationM: z.number().finite().nullable().optional(),
  gustWindowH: z.number().finite().nonnegative().optional(),
  regime: z.string().min(1).max(64).optional(),
  gustComparable: z.boolean().optional()
});
export type GustStudySample = z.infer<typeof gustStudySampleSchema>;

interface StarGustImpactMetrics {
  readonly starCapMae: number;
  readonly starCapBias: number;
  readonly taperZoneCount: number;
  readonly falseAlarm36Kmh: number;
  readonly missedExceedance36Kmh: number;
  readonly missedHazard44Kmh: number;
}

interface GustMetricsSummary {
  readonly count: number;
  readonly biasMps: number;
  readonly maeMps: number;
  readonly rmseMps: number;
  readonly p90AbsErrorMps: number;
  readonly p95AbsErrorMps: number;
  readonly tailCount: number;
  readonly tailBiasMps: number | null;
  readonly tailMaeMps: number | null;
  readonly starImpact: StarGustImpactMetrics;
}

interface CandidateSplitMetrics {
  readonly overall: GustMetricsSummary | null;
  readonly byRegime: Readonly<Record<string, GustMetricsSummary>>;
}

interface GustCoeffCandidateResult {
  readonly coeff: number;
  readonly calibration: CandidateSplitMetrics;
  readonly holdout: CandidateSplitMetrics;
}

interface GustStudyReport {
  readonly version: 1;
  readonly baselineCoeff: number;
  readonly tailThresholdMps: number;
  readonly totalInputSamples: number;
  readonly excludedNonComparable: number;
  readonly excludedEmbargo: number;
  readonly calibrationCount: number;
  readonly holdoutCount: number;
  readonly holdoutStartUtc: string;
  readonly recommendedCoeff: number;
  readonly candidates: readonly GustCoeffCandidateResult[];
  readonly baselineHoldoutComparison: {
    readonly baselineCoeff: number;
    readonly recommendedCoeff: number;
    readonly deltaRmseMps: number | null;
    readonly deltaMaeMps: number | null;
    readonly deltaBiasMps: number | null;
    readonly deltaMissedExceedance36Kmh: number | null;
    readonly deltaFalseAlarm36Kmh: number | null;
  };
}

interface RunIfsGustCoeffSweepOptions {
  readonly samples: readonly GustStudySample[];
  readonly candidates?: readonly number[];
  readonly baselineCoeff?: number;
  readonly holdoutStartUtc?: string;
  readonly embargoHours?: number;
  readonly tailThresholdMps?: number;
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function lerpAnchors(x: number, anchors: readonly (readonly [number, number])[]): number {
  if (x <= anchors[0]![0]) return anchors[0]![1];
  for (let i = 1; i < anchors.length; i++) {
    const [x0, y0] = anchors[i - 1]!;
    const [x1, y1] = anchors[i]!;
    if (x <= x1) {
      return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return anchors[anchors.length - 1]![1];
}

function round(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  const out = Math.round(value * factor) / factor;
  return Object.is(out, -0) ? 0 : out;
}

/**
 * Evaluates the star-rating gust cap (`capB`) using the linear 24–36 km/h taper from
 * `packages/soaring/src/star-rating.ts:224-230`.
 * @internal
 */
export function evaluateStarGustCap(
  wind10mMps: number,
  rawGustMps: number,
  wStarMps = 0,
  gustWindowH = 0
): { effectiveGustKmh: number; taper: number; starCap: number } {
  const gustKmh = rawGustMps * KMH_PER_MPS;
  const windKmh = wind10mMps * KMH_PER_MPS;
  const excess = lerpAnchors(gustWindowH, STAR_GUST_SUPPORT_ANCHORS);
  const convective = Math.min(CONVECTIVE_GUST_KMH_PER_MPS * Math.max(0, wStarMps), MAXIMUM_CONVECTIVE_GUST_KMH);
  const taper = clamp01((STAR_GUST_TAPER_OFF_KMH - gustKmh) / (STAR_GUST_TAPER_OFF_KMH - STAR_GUST_TAPER_START_KMH));
  const effectiveGustKmh = Math.max(windKmh, gustKmh - taper * (excess + convective));
  const starCap = lerpAnchors(effectiveGustKmh, STAR_GUST_ANCHORS);
  return { effectiveGustKmh, taper, starCap };
}

/**
 * Projects a matched WRF gust to candidate `IFS_GUST_COEFF`. Uses explicit `uStarMps` when
 * available (`U10 + coeff * u* + G_conv`), otherwise rescales the baseline mechanical excess.
 * @internal
 */
export function predictGustMps(sample: GustStudySample, coeff: number, baselineCoeff = BASELINE_IFS_GUST_COEFF): number {
  const conv = sample.convectiveGustMps ?? 0;
  if (typeof sample.uStarMps === 'number' && Number.isFinite(sample.uStarMps)) {
    return sample.forecastWind10mMps + coeff * sample.uStarMps + conv;
  }
  const mechanicalExcess = Math.max(0, sample.forecastGustMps - sample.forecastWind10mMps - conv);
  return sample.forecastWind10mMps + (coeff / baselineCoeff) * mechanicalExcess + conv;
}

function classifyRegime(sample: GustStudySample): string {
  if (sample.regime) return sample.regime;
  if ((sample.elevationM ?? 0) >= 1200) return 'mountain-ridge';
  if ((sample.wStarMps ?? 0) >= 1.5) return 'convective';
  if (sample.forecastWind10mMps >= 7) return 'strong-mechanical';
  return 'light-wind';
}

function quantile(sortedValues: readonly number[], q: number): number {
  if (sortedValues.length === 0) return 0;
  const pos = (sortedValues.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sortedValues[lo]!;
  return sortedValues[lo]! + (sortedValues[hi]! - sortedValues[lo]!) * (pos - lo);
}

function summarizeSamples(
  samples: readonly GustStudySample[],
  coeff: number,
  baselineCoeff: number,
  tailThresholdMps: number
): GustMetricsSummary | null {
  if (samples.length === 0) return null;

  let sumErr = 0;
  let sumAbsErr = 0;
  let sumSqErr = 0;
  const absErrors: number[] = [];

  let tailCount = 0;
  let tailSumErr = 0;
  let tailSumAbsErr = 0;

  let sumStarCapAbsErr = 0;
  let sumStarCapBias = 0;
  let taperZoneCount = 0;
  let falseAlarm36Kmh = 0;
  let missedExceedance36Kmh = 0;
  let missedHazard44Kmh = 0;

  for (const s of samples) {
    const predMps = predictGustMps(s, coeff, baselineCoeff);
    const err = predMps - s.observedGustMps;
    const absErr = Math.abs(err);
    sumErr += err;
    sumAbsErr += absErr;
    sumSqErr += err * err;
    absErrors.push(absErr);

    if (s.observedGustMps >= tailThresholdMps) {
      tailCount++;
      tailSumErr += err;
      tailSumAbsErr += absErr;
    }

    const wStar = s.wStarMps ?? 0;
    const gustWindowH = s.gustWindowH ?? 0;
    const fcstStar = evaluateStarGustCap(s.forecastWind10mMps, predMps, wStar, gustWindowH);
    const obsStar = evaluateStarGustCap(s.forecastWind10mMps, s.observedGustMps, wStar, 0);
    const capDiff = fcstStar.starCap - obsStar.starCap;
    sumStarCapBias += capDiff;
    sumStarCapAbsErr += Math.abs(capDiff);

    const predKmh = predMps * KMH_PER_MPS;
    const obsKmh = s.observedGustMps * KMH_PER_MPS;
    if (predKmh >= STAR_GUST_TAPER_START_KMH && predKmh < STAR_GUST_TAPER_OFF_KMH) {
      taperZoneCount++;
    }
    if (predKmh >= STAR_GUST_TAPER_OFF_KMH && obsKmh < STAR_GUST_TAPER_OFF_KMH) {
      falseAlarm36Kmh++;
    }
    if (predKmh < STAR_GUST_TAPER_OFF_KMH && obsKmh >= STAR_GUST_TAPER_OFF_KMH) {
      missedExceedance36Kmh++;
    }
    if (predKmh < STAR_GUST_HAZARD_KMH && obsKmh >= STAR_GUST_HAZARD_KMH) {
      missedHazard44Kmh++;
    }
  }

  absErrors.sort((a, b) => a - b);
  const n = samples.length;
  return {
    count: n,
    biasMps: round(sumErr / n),
    maeMps: round(sumAbsErr / n),
    rmseMps: round(Math.sqrt(sumSqErr / n)),
    p90AbsErrorMps: round(quantile(absErrors, 0.9)),
    p95AbsErrorMps: round(quantile(absErrors, 0.95)),
    tailCount,
    tailBiasMps: tailCount > 0 ? round(tailSumErr / tailCount) : null,
    tailMaeMps: tailCount > 0 ? round(tailSumAbsErr / tailCount) : null,
    starImpact: {
      starCapMae: round(sumStarCapAbsErr / n),
      starCapBias: round(sumStarCapBias / n),
      taperZoneCount,
      falseAlarm36Kmh,
      missedExceedance36Kmh,
      missedHazard44Kmh
    }
  };
}

function summarizeSplit(
  samples: readonly GustStudySample[],
  coeff: number,
  baselineCoeff: number,
  tailThresholdMps: number
): CandidateSplitMetrics {
  const grouped = new Map<string, GustStudySample[]>();
  for (const s of samples) {
    const regime = classifyRegime(s);
    const list = grouped.get(regime) ?? [];
    list.push(s);
    grouped.set(regime, list);
  }
  const byRegime: Record<string, GustMetricsSummary> = {};
  for (const [regime, list] of [...grouped.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const summary = summarizeSamples(list, coeff, baselineCoeff, tailThresholdMps);
    if (summary) byRegime[regime] = summary;
  }
  return {
    overall: summarizeSamples(samples, coeff, baselineCoeff, tailThresholdMps),
    byRegime
  };
}

/**
 * Runs a reproducible stratified `IFS_GUST_COEFF` residual sweep (4.5–7.71 by default)
 * with week-4 temporal holdout and `star-rating.ts:224-230` gust taper impact evaluation.
 */
export function runIfsGustCoeffSweep(options: RunIfsGustCoeffSweepOptions): GustStudyReport {
  const baselineCoeff = options.baselineCoeff ?? BASELINE_IFS_GUST_COEFF;
  const tailThresholdMps = options.tailThresholdMps ?? DEFAULT_TAIL_THRESHOLD_MPS;
  const embargoHours = options.embargoHours ?? 0;
  if (!Number.isFinite(baselineCoeff) || baselineCoeff <= 0) {
    throw new RangeError(`Invalid baselineCoeff: ${baselineCoeff}`);
  }
  if (!Number.isFinite(embargoHours) || embargoHours < 0) {
    throw new RangeError(`Invalid embargoHours: ${embargoHours}`);
  }
  if (!Number.isFinite(tailThresholdMps) || tailThresholdMps < 0) {
    throw new RangeError(`Invalid tailThresholdMps: ${tailThresholdMps}`);
  }

  const rawCandidates = options.candidates ?? DEFAULT_IFS_GUST_COEFF_CANDIDATES;
  if (rawCandidates.length === 0) {
    throw new RangeError('At least one IFS_GUST_COEFF candidate is required');
  }
  const candidates = [...new Set(rawCandidates)].sort((a, b) => a - b);
  for (const c of candidates) {
    if (!Number.isFinite(c) || c <= 0) {
      throw new RangeError(`Invalid IFS_GUST_COEFF candidate: ${c}`);
    }
  }

  const comparable: GustStudySample[] = [];
  let excludedNonComparable = 0;
  for (const raw of options.samples) {
    const sample = gustStudySampleSchema.parse(raw);
    if (sample.gustComparable === false) {
      excludedNonComparable++;
      continue;
    }
    comparable.push(sample);
  }
  if (comparable.length === 0) {
    throw new Error('No comparable gust matchup samples available for sweep');
  }

  let minMs = Number.POSITIVE_INFINITY;
  let maxMs = Number.NEGATIVE_INFINITY;
  for (const s of comparable) {
    const ms = Date.parse(s.validUtc);
    if (ms < minMs) minMs = ms;
    if (ms > maxMs) maxMs = ms;
  }

  let holdoutStartMs: number;
  if (options.holdoutStartUtc !== undefined) {
    holdoutStartMs = Date.parse(options.holdoutStartUtc);
    if (!Number.isFinite(holdoutStartMs)) {
      throw new RangeError(`Invalid holdoutStartUtc: ${options.holdoutStartUtc}`);
    }
  } else {
    const spanMs = maxMs - minMs;
    holdoutStartMs = spanMs >= 21 * DAY_MS ? minMs + 21 * DAY_MS : minMs + Math.floor(spanMs * 0.75);
  }

  const embargoStartMs = holdoutStartMs - embargoHours * HOUR_MS;
  const calibration: GustStudySample[] = [];
  const holdout: GustStudySample[] = [];
  let excludedEmbargo = 0;
  for (const s of comparable) {
    const ms = Date.parse(s.validUtc);
    if (ms >= holdoutStartMs) {
      holdout.push(s);
    } else if (ms >= embargoStartMs) {
      excludedEmbargo++;
    } else {
      calibration.push(s);
    }
  }
  if (calibration.length === 0) {
    throw new Error('Calibration split is empty before holdoutStartUtc');
  }

  const results: GustCoeffCandidateResult[] = candidates.map(coeff => ({
    coeff,
    calibration: summarizeSplit(calibration, coeff, baselineCoeff, tailThresholdMps),
    holdout: summarizeSplit(holdout, coeff, baselineCoeff, tailThresholdMps)
  }));

  let best = results[0]!;
  for (const r of results.slice(1)) {
    const bestCal = best.calibration.overall!;
    const currCal = r.calibration.overall!;
    if (
      currCal.rmseMps < bestCal.rmseMps
      || (currCal.rmseMps === bestCal.rmseMps && currCal.maeMps < bestCal.maeMps)
      || (currCal.rmseMps === bestCal.rmseMps && currCal.maeMps === bestCal.maeMps
        && Math.abs(r.coeff - baselineCoeff) < Math.abs(best.coeff - baselineCoeff))
    ) {
      best = r;
    }
  }

  const baselineHoldout = summarizeSamples(holdout, baselineCoeff, baselineCoeff, tailThresholdMps);
  const bestHoldout = best.holdout.overall;

  return {
    version: 1,
    baselineCoeff,
    tailThresholdMps: round(tailThresholdMps),
    totalInputSamples: options.samples.length,
    excludedNonComparable,
    excludedEmbargo,
    calibrationCount: calibration.length,
    holdoutCount: holdout.length,
    holdoutStartUtc: new Date(holdoutStartMs).toISOString(),
    recommendedCoeff: best.coeff,
    candidates: results,
    baselineHoldoutComparison: {
      baselineCoeff,
      recommendedCoeff: best.coeff,
      deltaRmseMps: baselineHoldout && bestHoldout ? round(bestHoldout.rmseMps - baselineHoldout.rmseMps) : null,
      deltaMaeMps: baselineHoldout && bestHoldout ? round(bestHoldout.maeMps - baselineHoldout.maeMps) : null,
      deltaBiasMps: baselineHoldout && bestHoldout ? round(bestHoldout.biasMps - baselineHoldout.biasMps) : null,
      deltaMissedExceedance36Kmh: baselineHoldout && bestHoldout
        ? bestHoldout.starImpact.missedExceedance36Kmh - baselineHoldout.starImpact.missedExceedance36Kmh
        : null,
      deltaFalseAlarm36Kmh: baselineHoldout && bestHoldout
        ? bestHoldout.starImpact.falseAlarm36Kmh - baselineHoldout.starImpact.falseAlarm36Kmh
        : null
    }
  };
}
