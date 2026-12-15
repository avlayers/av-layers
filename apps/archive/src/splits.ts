import * as z from 'zod';
import { layerSurface } from '@av/contracts';
import { getProduct, PRODUCTS, type ModelDefinition } from '@av/contracts/models';
import { sha256Hex } from './storage.js';

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const taskTrackSchema = z.enum(['observation-calibration', 'revision-prediction']);

interface ModelEligibilityRow {
  readonly modelId: string;
  readonly expectedRunsPerDay: number;
  readonly cycleSpacingHours: number | null;
  readonly fineMaxLeadHour: number | null;
  readonly nativeMaxLeadHour: number;
  readonly hourlyMaxLeadHour: number;
  readonly hasThreeHourlyTail: boolean;
  readonly overlappingCycles: boolean;
  readonly observationCalibrationEligible: boolean;
  readonly revisionPredictionEligible: boolean;
  readonly notes: readonly string[];
}

interface VerificationEligibilityMatrix {
  readonly version: 1;
  readonly generatedFrom: 'packages/contracts/config/models.json';
  readonly models: readonly ModelEligibilityRow[];
}

/**
 * Derive a manifest-driven verification eligibility matrix directly from the model registry,
 * separating observation-verified calibration from overlapping-cycle revision prediction.
 */
export function buildVerificationEligibilityMatrix(modelIds?: readonly string[]): VerificationEligibilityMatrix {
  const products: ModelDefinition[] = modelIds && modelIds.length > 0
    ? modelIds.map(id => {
        const p = getProduct(id);
        if (!p) throw new Error(`Unknown model ID in eligibility matrix: ${id}`);
        return p;
      })
    : [...PRODUCTS];

  const models: ModelEligibilityRow[] = products.map(product => {
    const hours = product.forecast.hours;
    if (hours.length === 0) {
      throw new Error(`Model ${product.modelId} has no forecast hours`);
    }
    const expectedRunsPerDay = product.expectedRunsPerDay;
    const cycleSpacingHours = expectedRunsPerDay > 0 ? 24 / expectedRunsPerDay : null;
    const nativeMaxLeadHour = hours[hours.length - 1]!;
    const mapEndHour = product.forecast.mapEndHour ?? nativeMaxLeadHour;
    const hasFineSurface = product.layers.some(l => layerSurface(l) === 'fine');
    const fineMaxLeadHour = hasFineSurface ? mapEndHour : null;

    let hourlyMaxLeadHour = hours[0]!;
    let hasThreeHourlyTail = false;
    for (let i = 1; i < hours.length; i++) {
      const step = hours[i]! - hours[i - 1]!;
      if (step === 1 && !hasThreeHourlyTail) {
        hourlyMaxLeadHour = hours[i]!;
      } else if (step > 1) {
        hasThreeHourlyTail = true;
      }
    }

    // Exact discrete schedule overlap check across consecutive cycles.
    const hourSet = new Set(hours);
    const overlappingCycles = cycleSpacingHours !== null && hours.some(h => hourSet.has(h + cycleSpacingHours));

    const notes: string[] = [];
    if (!overlappingCycles) {
      notes.push('Non-overlapping cycles: excluded from revision-prediction track.');
    }
    if (fineMaxLeadHour !== null && fineMaxLeadHour < nativeMaxLeadHour) {
      notes.push(`Fine-surface layers end at +${fineMaxLeadHour}h; native outlook continues to +${nativeMaxLeadHour}h.`);
    }
    if (hasThreeHourlyTail) {
      notes.push(`Hourly cadence ends at +${hourlyMaxLeadHour}h; coarser tail extends to +${nativeMaxLeadHour}h.`);
    }

    return {
      modelId: product.modelId,
      expectedRunsPerDay,
      cycleSpacingHours,
      fineMaxLeadHour,
      nativeMaxLeadHour,
      hourlyMaxLeadHour,
      hasThreeHourlyTail,
      overlappingCycles,
      observationCalibrationEligible: true,
      revisionPredictionEligible: overlappingCycles,
      notes
    };
  });

  return {
    version: 1,
    generatedFrom: 'packages/contracts/config/models.json',
    models
  };
}

const stationSplitInputSchema = z.strictObject({
  stationId: z.string().min(1),
  epochId: z.string().min(1),
  coordId: z.string().min(1),
  latE5: z.number().int().min(-9_000_000).max(9_000_000),
  lonE5: z.number().int().min(-18_000_000).max(18_000_000),
  allowRetention: z.boolean(),
  allowEvaluation: z.boolean()
});

type StationSplitInput = z.infer<typeof stationSplitInputSchema>;

export interface GenerateHoldoutSplitsOptions {
  readonly splitVersion: string;
  readonly seed: string;
  readonly taskTrack: 'observation-calibration' | 'revision-prediction';
  readonly stations: readonly StationSplitInput[];
  readonly trainEndUtc: string;
  readonly valEndUtc: string;
  readonly testEndUtc: string;
  readonly embargoHours?: number;
  readonly spatialValFraction?: number;
  readonly spatialTestFraction?: number;
}

interface SpatialClusterAssignment {
  readonly clusterId: string;
  readonly fold: 'train' | 'val' | 'test';
  readonly stationIds: readonly string[];
  readonly coarseGfsCellIds: readonly string[];
  readonly epochIds: readonly string[];
}

interface HoldoutSplitArtifact {
  readonly version: 1;
  readonly splitVersion: string;
  readonly seed: string;
  readonly taskTrack: 'observation-calibration' | 'revision-prediction';
  readonly temporal: {
    readonly trainEndUtc: string;
    readonly valStartUtc: string;
    readonly valEndUtc: string;
    readonly testStartUtc: string;
    readonly testEndUtc: string;
    readonly embargoHours: number;
  };
  readonly spatialClusters: readonly SpatialClusterAssignment[];
  readonly stationEpochFold: Readonly<Record<string, 'train' | 'val' | 'test'>>;
  readonly contentSha256: string;
}

/** Format a single GFS 0.25° grid node `(row, col)` key (`row ∈ [0, 720]`, `col ∈ [0, 1439]`). */
function formatGfsNodeId(row: number, col: number): string {
  return `gfs025_${String(row).padStart(3, '0')}_${String(col).padStart(4, '0')}`;
}

/**
 * Coarse 0.25° GFS lower-left donor footprint key (matching GFS 0.25° native grid spacing).
 * @internal
 */
export function coarseGfsFootprintId(latE5: number, lonE5: number): string {
  const lat = latE5 / 1e5;
  const lon = lonE5 / 1e5;
  const row = Math.min(719, Math.max(0, Math.floor((lat + 90) / 0.25)));
  const normLon = ((lon + 180) % 360 + 360) % 360;
  const col = Math.min(1439, Math.max(0, Math.floor(normLon / 0.25)));
  return formatGfsNodeId(row, col);
}

/**
 * All 1–4 bilinear GFS 0.25° donor grid nodes contributing to `(latE5, lonE5)` (wrapping longitude at 360°).
 * @internal
 */
export function coarseGfsDonorIds(latE5: number, lonE5: number): readonly string[] {
  const lat = Math.min(90, Math.max(-90, latE5 / 1e5));
  const lon = lonE5 / 1e5;
  const rFloat = (lat + 90) / 0.25;
  const r0 = Math.min(720, Math.max(0, Math.floor(rFloat)));
  const r1 = Math.min(720, Math.max(0, Math.ceil(rFloat)));
  const normLon = ((lon + 180) % 360 + 360) % 360;
  const cFloat = normLon / 0.25;
  const c0 = Math.floor(cFloat) % 1440;
  const c1 = Math.ceil(cFloat) % 1440;
  const ids = new Set<string>();
  for (const r of [r0, r1]) {
    for (const c of [c0, c1]) {
      ids.add(formatGfsNodeId(r, c));
    }
  }
  return [...ids].sort();
}

/**
 * Generate a deterministic, leakage-free external versioned spatial + temporal holdout split:
 * - Merges all epochs of a stationId and all stations sharing a 0.25° GFS donor footprint into one atomic cluster.
 * - Enforces an explicit embargo gap between train, validation, and test weather episodes.
 * - Strictly separates observation-calibration and revision-prediction tracks.
 */
export function generateHoldoutSplits(options: GenerateHoldoutSplitsOptions): HoldoutSplitArtifact {
  const {
    splitVersion,
    seed,
    taskTrack,
    stations,
    trainEndUtc,
    valEndUtc,
    testEndUtc,
    embargoHours = 24,
    spatialValFraction = 0.15,
    spatialTestFraction = 0.15
  } = options;

  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(splitVersion)) {
    throw new Error(`Invalid splitVersion: ${splitVersion}`);
  }
  if (typeof seed !== 'string' || seed.length === 0) {
    throw new Error('Split seed must be non-empty');
  }
  taskTrackSchema.parse(taskTrack);
  if (!Number.isSafeInteger(embargoHours) || embargoHours < 0 || embargoHours > 168) {
    throw new RangeError(`embargoHours must be an integer in [0, 168], got ${embargoHours}`);
  }
  if (
    !Number.isFinite(spatialValFraction)
    || !Number.isFinite(spatialTestFraction)
    || spatialValFraction < 0
    || spatialTestFraction < 0
    || spatialValFraction + spatialTestFraction >= 1
  ) {
    throw new RangeError('spatialValFraction + spatialTestFraction must be finite and in [0, 1)');
  }

  const trainEndMs = Date.parse(trainEndUtc);
  const valEndMs = Date.parse(valEndUtc);
  const testEndMs = Date.parse(testEndUtc);
  const embargoMs = embargoHours * 3_600_000;
  if (!Number.isFinite(trainEndMs) || !Number.isFinite(valEndMs) || !Number.isFinite(testEndMs)) {
    throw new RangeError('Temporal split boundaries must be valid ISO-8601 timestamps');
  }
  const valStartMs = trainEndMs + embargoMs;
  const testStartMs = valEndMs + embargoMs;
  if (valStartMs >= valEndMs || testStartMs >= testEndMs) {
    throw new RangeError('Temporal split windows collapse after applying embargoHours');
  }

  // Validate all input rows and reject duplicate epochIds before rights filtering.
  const seenEpochIds = new Set<string>();
  const eligible: StationSplitInput[] = [];
  for (const raw of stations) {
    const parsed = stationSplitInputSchema.parse(raw);
    if (seenEpochIds.has(parsed.epochId)) {
      throw new Error(`Duplicate epochId in split input: ${parsed.epochId}`);
    }
    seenEpochIds.add(parsed.epochId);
    if (!parsed.allowRetention || !parsed.allowEvaluation) continue;
    eligible.push(parsed);
  }

  // Union-Find over stationIds + coarse 0.25° GFS donor footprints so neither stations nor footprints split across folds.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let cur = x;
    while (cur !== root) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a: string, b: string): void => {
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      if (ra < rb) parent.set(rb, ra);
      else parent.set(ra, rb);
    }
  };

  for (const s of eligible) {
    const stationNode = `st:${s.stationId}`;
    for (const donorId of coarseGfsDonorIds(s.latE5, s.lonE5)) {
      union(stationNode, `cell:${donorId}`);
    }
  }

  const clusterMembers = new Map<string, { stations: Set<string>; cells: Set<string>; epochs: Set<string> }>();
  for (const s of eligible) {
    const root = find(`st:${s.stationId}`);
    let bucket = clusterMembers.get(root);
    if (!bucket) {
      bucket = { stations: new Set(), cells: new Set(), epochs: new Set() };
      clusterMembers.set(root, bucket);
    }
    bucket.stations.add(s.stationId);
    for (const donorId of coarseGfsDonorIds(s.latE5, s.lonE5)) {
      bucket.cells.add(donorId);
    }
    bucket.epochs.add(s.epochId);
  }

  // Deterministic seeded hash assignment per atomic spatial cluster.
  const spatialClusters: SpatialClusterAssignment[] = [];
  const stationEpochFold: Record<string, 'train' | 'val' | 'test'> = {};

  const sortedRoots = [...clusterMembers.keys()].sort();
  for (const root of sortedRoots) {
    const bucket = clusterMembers.get(root)!;
    const stationIds = [...bucket.stations].sort();
    const coarseGfsCellIds = [...bucket.cells].sort();
    const epochIds = [...bucket.epochs].sort();
    const clusterId = sha256Hex(Buffer.from(`${taskTrack}:${stationIds.join(',')}:${coarseGfsCellIds.join(',')}`)).slice(0, 16);
    const hashHex = sha256Hex(Buffer.from(`${seed}:${splitVersion}:${taskTrack}:${clusterId}`));
    // Uniform [0, 1) from top 32 bits of SHA-256.
    const u = Number.parseInt(hashHex.slice(0, 8), 16) / 0x1_0000_0000;
    const fold: 'train' | 'val' | 'test' = u < spatialTestFraction
      ? 'test'
      : u < spatialTestFraction + spatialValFraction
        ? 'val'
        : 'train';

    spatialClusters.push({ clusterId, fold, stationIds, coarseGfsCellIds, epochIds });
    for (const epochId of epochIds) {
      stationEpochFold[epochId] = fold;
    }
  }

  const body = {
    version: 1 as const,
    splitVersion,
    seed,
    taskTrack,
    temporal: {
      trainEndUtc: new Date(trainEndMs).toISOString(),
      valStartUtc: new Date(valStartMs).toISOString(),
      valEndUtc: new Date(valEndMs).toISOString(),
      testStartUtc: new Date(testStartMs).toISOString(),
      testEndUtc: new Date(testEndMs).toISOString(),
      embargoHours
    },
    spatialClusters,
    stationEpochFold
  };
  const contentSha256 = sha256Schema.parse(sha256Hex(Buffer.from(JSON.stringify(body))));
  const artifact: HoldoutSplitArtifact = { ...body, contentSha256 };
  assertNoSplitLeakage(artifact);
  return artifact;
}

/** Verify zero stationId/epochId/footprint overlap across folds, 1:1 fold map agreement, and strict temporal embargo separation. */
export function assertNoSplitLeakage(artifact: HoldoutSplitArtifact): void {
  const stationFold = new Map<string, string>();
  const cellFold = new Map<string, string>();
  const epochFold = new Map<string, string>();

  for (const cluster of artifact.spatialClusters) {
    for (const st of cluster.stationIds) {
      const prev = stationFold.get(st);
      if (prev && prev !== cluster.fold) {
        throw new Error(`Spatial leakage: stationId ${st} appears in both ${prev} and ${cluster.fold}`);
      }
      stationFold.set(st, cluster.fold);
    }
    for (const cell of cluster.coarseGfsCellIds) {
      const prev = cellFold.get(cell);
      if (prev && prev !== cluster.fold) {
        throw new Error(`Spatial leakage: coarse GFS cell ${cell} appears in both ${prev} and ${cluster.fold}`);
      }
      cellFold.set(cell, cluster.fold);
    }
    for (const ep of cluster.epochIds) {
      const prev = epochFold.get(ep);
      if (prev) {
        throw new Error(`Spatial leakage: duplicate epochId ${ep} across clusters`);
      }
      if (artifact.stationEpochFold[ep] !== cluster.fold) {
        throw new Error(`Split map mismatch for epochId ${ep}`);
      }
      epochFold.set(ep, cluster.fold);
    }
  }

  if (Object.keys(artifact.stationEpochFold).length !== epochFold.size) {
    throw new Error('Split map contains orphaned epochIds not present in spatialClusters');
  }

  if (!Number.isFinite(artifact.temporal.embargoHours) || artifact.temporal.embargoHours < 0) {
    throw new Error('Temporal leakage: embargoHours must be finite and non-negative');
  }
  const embargoMs = artifact.temporal.embargoHours * 3_600_000;
  const trainEnd = Date.parse(artifact.temporal.trainEndUtc);
  const valStart = Date.parse(artifact.temporal.valStartUtc);
  const valEnd = Date.parse(artifact.temporal.valEndUtc);
  const testStart = Date.parse(artifact.temporal.testStartUtc);
  const testEnd = Date.parse(artifact.temporal.testEndUtc);
  if (
    !Number.isFinite(trainEnd)
    || !Number.isFinite(valStart)
    || !Number.isFinite(valEnd)
    || !Number.isFinite(testStart)
    || !Number.isFinite(testEnd)
  ) {
    throw new Error('Temporal leakage: invalid non-finite split timestamp');
  }
  if (valStart - trainEnd < embargoMs || testStart - valEnd < embargoMs || valStart >= valEnd || testStart >= testEnd) {
    throw new Error('Temporal leakage: embargo gap or window ordering violated');
  }
}
