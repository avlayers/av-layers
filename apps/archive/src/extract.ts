import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import {
  assertSampleLayoutBindingV5, buildIdSchema, CELL_BYTES, decodeSparseCoverage, encodeBoundedJson,
  getProvenanceReference, manifestV5Schema, MAX_COVERAGE_DESCRIPTOR_BYTES, MAX_MANIFEST_BYTES,
  MAX_MANIFEST_JSON_TOKENS, MAX_PROVENANCE_BYTES, MAX_PROVENANCE_JSON_TOKENS, MAX_SPARSE_COVERAGE_BYTES,
  modelIdSchema, parseBoundedJson, parseFrameProvenance, parseProvenance, sameGrid,
  sparseCoverageDescriptorSchema, sparseCoverageLookup, STATUS_OUTSIDE, STATUS_UNAVAILABLE,
  surfaceFrameCount, type ForecastSurfaceV5, type LayerId, type ManifestV5, type ModelId, type SparseCoverageMask
} from '@av/contracts';
import type { Environment } from '@av/contracts/models';
import {
  packedChannelCellsFromRange, planSample, planShardedPackedSample, prepareShardedSamplePackLayout,
  publishedReduction, sampleCells, samplingCovered, type Cell, type SamplePlan
} from '@av/forecast';
import * as z from 'zod';
import { putImmutableVerified, sha256Hex, type ArchiveReadStore, type ArchiveWriteStore } from './storage.js';

const EXTRACTOR_VERSION = '1';
const SCHEMA_VERSION = '1';
const DEFAULT_MAX_POINTS_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_PART_UNCOMPRESSED_BYTES = 48 * 1024 * 1024;
const MAX_ADDITIONAL_POINT_PARTS = 2048;
const DEFAULT_MAX_READ_GENERATION_ROWS = 500_000;
const ARCHIVE_GEN_MANIFEST_JSON_TOKENS = Math.max(MAX_MANIFEST_JSON_TOKENS, 131_072);
const ARCHIVE_GEN_MANIFEST_CONTAINER_ENTRIES = 4_096;
const RANGE_COALESCE_GAP_BYTES = 65_536;
const RANGE_MAX_SPAN_BYTES = 4 * 1024 * 1024;
const RANGE_CONCURRENCY = 16;

const environmentSchema = z.enum(['staging', 'production']);
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export interface RosterCoordinate {
  /** Lossless 64-bit coordinate identifier serialized as decimal/hex string at JSON boundaries. */
  readonly coordId: string;
  readonly latE5: number;
  readonly lonE5: number;
  readonly s2CellId?: string;
}

export interface PointSampleRow {
  readonly coordId: string;
  readonly frameIndex: number;
  readonly frameId: string;
  readonly validTime: string;
  readonly donorCellIndex: number | null;
  readonly values: Record<string, number | null>;
  /** Per-layer u16 state: bits 0-7 raw wire flags, bit 8 interpolated, bit 9 retainedNoLiftValue. */
  readonly states: Record<string, number>;
}

const fileDigestSchema = z.strictObject({
  key: z.string().min(1),
  sha256: sha256Schema,
  bytes: z.number().int().nonnegative()
});

const archiveGenerationManifestSchema = z.strictObject({
  version: z.literal(1),
  environment: environmentSchema,
  model: modelIdSchema,
  buildId: buildIdSchema,
  generationHash: sha256Schema,
  sourceManifestSha256: sha256Schema,
  sourceCreatedAt: z.string().datetime(),
  rosterHash: sha256Schema,
  schemaVersion: z.string().min(1),
  extractorVersion: z.string().min(1),
  omitUncoveredPoints: z.boolean().optional(),
  rowCount: z.number().int().nonnegative(),
  pointCount: z.number().int().nonnegative(),
  frameCount: z.number().int().positive(),
  inputIntegrity: z.enum(['object-sha256', 'etag-and-bounds']),
  surfaces: z.array(z.strictObject({ id: z.string().min(1), kind: z.enum(['fine', 'native']), coveredPoints: z.number().int().nonnegative() })),
  files: z.strictObject({
    points: fileDigestSchema,
    additionalPoints: z.array(fileDigestSchema).max(MAX_ADDITIONAL_POINT_PARTS).optional(),
    descriptors: fileDigestSchema
  })
});
export type ArchiveGenerationManifest = z.infer<typeof archiveGenerationManifestSchema>;

export function parseArchiveGenerationManifest(bytes: Uint8Array): ArchiveGenerationManifest {
  return archiveGenerationManifestSchema.parse(
    parseBoundedJson(bytes, ARCHIVE_GEN_MANIFEST_JSON_TOKENS, ARCHIVE_GEN_MANIFEST_CONTAINER_ENTRIES)
  );
}

const STATE_INTERPOLATED_BIT = 1 << 8;
const STATE_RETAINED_NO_LIFT_BIT = 1 << 9;

export function encodeLayerState(rawFlags: number, interpolated: boolean, retainedNoLift: boolean): number {
  return (rawFlags & 0xff) | (interpolated ? STATE_INTERPOLATED_BIT : 0) | (retainedNoLift ? STATE_RETAINED_NO_LIFT_BIT : 0);
}

export function decodeLayerState(state: number): { status: number; support: number; interpolated: boolean; retainedNoLift: boolean } {
  return {
    status: state & 0x03,
    support: state & 0xfc,
    interpolated: (state & STATE_INTERPOLATED_BIT) !== 0,
    retainedNoLift: (state & STATE_RETAINED_NO_LIFT_BIT) !== 0
  };
}

export function computeGenerationHash(input: {
  sourceManifestSha256: string;
  rosterHash: string;
  inputIntegrity?: 'object-sha256' | 'etag-and-bounds';
  schemaVersion?: string;
  extractorVersion?: string;
  omitUncoveredPoints?: boolean;
}): string {
  return sha256Hex(Buffer.from(JSON.stringify({
    sourceManifestSha256: input.sourceManifestSha256,
    rosterHash: input.rosterHash,
    inputIntegrity: input.inputIntegrity ?? 'object-sha256',
    schemaVersion: input.schemaVersion ?? SCHEMA_VERSION,
    extractorVersion: input.extractorVersion ?? EXTRACTOR_VERSION,
    ...(input.omitUncoveredPoints ? { omitUncoveredPoints: true } : {})
  })));
}

/** Exact output-filtered highest-weight native donor selection matching `apps/api/src/profile.ts`. */
function selectProfileDonor(
  surface: ForecastSurfaceV5,
  mask: SparseCoverageMask,
  lat: number,
  lon: number
): number | null {
  if (!samplingCovered(mask, lat, lon)) return null;
  const neighborhood = planSample(surface.grid, lat, lon);
  const donor = neighborhood?.contributors
    .filter(cell => sparseCoverageLookup(mask.coverage, cell.column, cell.row)?.output)
    .sort((a, b) => b.weight - a.weight)[0];
  return donor ? donor.index : null;
}

function groupShards(surface: ForecastSurfaceV5) {
  const groups = new Map<number, { firstFrame: number; frameCount: number; shards: ForecastSurfaceV5['samples']['shards'][number][] }>();
  for (const shard of surface.samples.shards) {
    const existing = groups.get(shard.group);
    if (existing) existing.shards.push(shard);
    else groups.set(shard.group, { firstFrame: shard.firstFrame, frameCount: shard.frameCount, shards: [shard] });
  }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([, group]) => ({
    ...group,
    shards: group.shards.sort((a, b) => a.blockShard - b.blockShard)
  }));
}

function assertByteRangeBounds(offset: number, length: number, shardBytes: number, key: string): void {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length)
      || offset < 0 || length <= 0 || offset + length > shardBytes) {
    throw new RangeError(`Sample range out of bounds for ${key}: [${offset}, ${offset + length}) > ${shardBytes}`);
  }
}

interface CoalescedRangeSpan<T> {
  readonly offset: number;
  readonly length: number;
  readonly items: readonly T[];
}

/** Coalesce sorted/unsorted byte ranges separated by <= maxGapBytes up to maxSpanBytes. */
export function coalesceByteRanges<T extends { readonly byteRange: { readonly offset: number; readonly length: number } }>(
  items: readonly T[],
  maxGapBytes = RANGE_COALESCE_GAP_BYTES,
  maxSpanBytes = RANGE_MAX_SPAN_BYTES
): CoalescedRangeSpan<T>[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => a.byteRange.offset - b.byteRange.offset || a.byteRange.length - b.byteRange.length);
  const spans: { offset: number; end: number; items: T[] }[] = [];
  for (const item of sorted) {
    const start = item.byteRange.offset;
    const end = start + item.byteRange.length;
    const prev = spans[spans.length - 1];
    if (prev && start <= prev.end + maxGapBytes && Math.max(prev.end, end) - prev.offset <= maxSpanBytes) {
      prev.end = Math.max(prev.end, end);
      prev.items.push(item);
    } else {
      spans.push({ offset: start, end, items: [item] });
    }
  }
  return spans.map(s => ({ offset: s.offset, length: s.end - s.offset, items: s.items }));
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    for (;;) {
      const idx = next++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx]!, idx);
    }
  }));
  return results;
}

/**
 * Extracts immutable generation-scoped point forecasts from a live build without modifying any live asset.
 * Uses flat TypedArrays during shard scans and bounded Zstd JSON parts so large global rosters stay under
 * 150 MiB RAM and never hit V8 string limits or 128 MiB decompression budgets.
 */
export async function extractBuildPoints(options: {
  liveStore: ArchiveReadStore;
  archiveStore: ArchiveWriteStore;
  environment: Environment;
  model: ModelId;
  buildId: string;
  roster: readonly RosterCoordinate[];
  rosterHash: string;
  readMode?: 'whole-shard' | 'range';
  omitUncoveredPoints?: boolean;
  maxPartUncompressedBytes?: number;
  now?: number;
  signal?: AbortSignal;
}): Promise<ArchiveGenerationManifest> {
  const {
    liveStore, archiveStore, environment, model, buildId, roster, rosterHash,
    omitUncoveredPoints = false,
    maxPartUncompressedBytes = DEFAULT_MAX_PART_UNCOMPRESSED_BYTES,
    signal
  } = options;
  environmentSchema.parse(environment);
  modelIdSchema.parse(model);
  buildIdSchema.parse(buildId);
  sha256Schema.parse(rosterHash);
  if (!Number.isSafeInteger(maxPartUncompressedBytes) || maxPartUncompressedBytes < 256 || maxPartUncompressedBytes > DEFAULT_MAX_POINTS_DECOMPRESSED_BYTES) {
    throw new RangeError(`maxPartUncompressedBytes must be in [256, ${DEFAULT_MAX_POINTS_DECOMPRESSED_BYTES}]`);
  }
  const seenCoords = new Set<string>();
  for (const point of roster) {
    if (!point.coordId || seenCoords.has(point.coordId)) throw new RangeError(`Empty or duplicate roster coordId: ${point.coordId}`);
    if (!Number.isSafeInteger(point.latE5) || point.latE5 < -9_000_000 || point.latE5 > 9_000_000
        || !Number.isSafeInteger(point.lonE5) || point.lonE5 < -18_000_000 || point.lonE5 > 18_000_000) {
      throw new RangeError(`Invalid roster coordinates for ${point.coordId}`);
    }
    seenCoords.add(point.coordId);
  }
  const readMode = options.readMode ?? 'whole-shard';
  const inputIntegrity = readMode === 'whole-shard' ? 'object-sha256' : 'etag-and-bounds';
  const now = options.now ?? Date.now();
  const manifestObj = await liveStore.get(`builds/${model}/${buildId}/manifest.json`, undefined, MAX_MANIFEST_BYTES, signal);
  if (!manifestObj) throw new Error(`Missing build manifest: builds/${model}/${buildId}/manifest.json`);
  const sourceManifestSha256 = sha256Hex(manifestObj.bytes);
  const manifest: ManifestV5 = manifestV5Schema.parse(parseBoundedJson(manifestObj.bytes, MAX_MANIFEST_JSON_TOKENS));
  if (manifest.model !== model || manifest.buildId !== buildId) throw new Error('Build manifest identity mismatch');

  const generationHash = computeGenerationHash({ sourceManifestSha256, rosterHash, inputIntegrity, omitUncoveredPoints });
  const prefix = `runs/${environment}/${model}/${buildId}/${generationHash}`;
  const manifestOutKey = `${prefix}/manifest.json`;
  const existingManifestObj = await archiveStore.get(manifestOutKey, undefined, MAX_MANIFEST_BYTES, signal);
  if (existingManifestObj) {
    const parsed = parseArchiveGenerationManifest(existingManifestObj.bytes);
    if (parsed.environment !== environment || parsed.model !== model || parsed.buildId !== buildId
        || parsed.generationHash !== generationHash || parsed.sourceManifestSha256 !== sourceManifestSha256
        || parsed.rosterHash !== rosterHash || parsed.schemaVersion !== SCHEMA_VERSION
        || parsed.extractorVersion !== EXTRACTOR_VERSION || parsed.inputIntegrity !== inputIntegrity
        || Boolean(parsed.omitUncoveredPoints) !== omitUncoveredPoints
        || parsed.files.points.key !== `${prefix}/points.json.zst`
        || parsed.files.descriptors.key !== `${prefix}/descriptors.json`) {
      throw new Error(`Existing archive generation manifest identity mismatch: ${manifestOutKey}`);
    }
    const existingAdditional = parsed.files.additionalPoints ?? [];
    for (let i = 0; i < existingAdditional.length; i++) {
      const expectedPartKey = `${prefix}/points-part-${String(i + 1).padStart(4, '0')}.json.zst`;
      if (existingAdditional[i]!.key !== expectedPartKey) {
        throw new Error(`Existing archive generation manifest additionalPoints key mismatch: ${manifestOutKey}`);
      }
    }
    return parsed;
  }

  // Pass 1: Load surface coverages, evaluate point coverage/plans, and identify covered points.
  interface PreparedSurface {
    readonly surface: ForecastSurfaceV5;
    readonly blockIds: Uint32Array;
    readonly availFrames: number;
    readonly plans: (SamplePlan | null)[];
    readonly layerGlobalIndices: Int32Array;
  }

  const allLayers = manifest.layers;
  const layerToGlobal = new Map<LayerId, number>();
  for (let i = 0; i < allLayers.length; i++) layerToGlobal.set(allLayers[i]!, i);

  const anyCovered = new Uint8Array(roster.length);
  const pointDonors = new Float64Array(roster.length).fill(-1);
  const surfaceStats: { id: string; kind: 'fine' | 'native'; coveredPoints: number }[] = [];
  const preparedSurfaces: PreparedSurface[] = [];

  for (const surface of manifest.surfaces) {
    const descObj = await liveStore.get(surface.coverage.maskKey, undefined, MAX_COVERAGE_DESCRIPTOR_BYTES, signal);
    if (!descObj || sha256Hex(descObj.bytes) !== surface.coverage.hash) throw new Error(`Coverage descriptor missing or corrupt: ${surface.coverage.maskKey}`);
    const desc = sparseCoverageDescriptorSchema.parse(parseBoundedJson(descObj.bytes));
    if (desc.gridHash !== surface.gridHash || !sameGrid(desc.grid, surface.grid)) {
      throw new Error(`Coverage descriptor grid mismatch: ${surface.coverage.maskKey}`);
    }
    const sparseKey = surface.coverage.maskKey.replace(/\/manifest\.json$/, '/sparse.bin');
    const sparseObj = await liveStore.get(sparseKey, undefined, MAX_SPARSE_COVERAGE_BYTES, signal);
    if (!sparseObj || sparseObj.bytes.byteLength !== desc.files.sparse.bytes || sha256Hex(sparseObj.bytes) !== desc.files.sparse.sha256) {
      throw new Error(`Sparse coverage missing or corrupt: ${sparseKey}`);
    }
    const coverage = decodeSparseCoverage(sparseObj.bytes, surface.gridHash);
    assertSampleLayoutBindingV5(surface, { grid: desc.grid, gridHash: desc.gridHash, coverageHash: surface.coverage.hash, blockIds: coverage.blockIds });
    const mask: SparseCoverageMask = { grid: surface.grid, bounds: desc.bounds, coverage, tiles: new Uint8Array(0), maxZoom: desc.maxZoom };

    const availFrames = surfaceFrameCount(manifest, surface);
    const plans = new Array<SamplePlan | null>(roster.length);
    let coveredPoints = 0;
    for (let p = 0; p < roster.length; p++) {
      const point = roster[p]!;
      const lat = point.latE5 / 1e5, lon = point.lonE5 / 1e5;
      const covered = samplingCovered(mask, lat, lon);
      const plan = covered ? planSample(surface.grid, lat, lon) : null;
      if (covered && !plan) throw new Error(`Surface coverage lacks sample support for ${surface.id} at (${lat}, ${lon})`);
      if (covered) {
        coveredPoints++;
        anyCovered[p] = 1;
      }
      if (surface.kind === 'native') {
        const donor = selectProfileDonor(surface, mask, lat, lon);
        pointDonors[p] = donor ?? -1;
      }
      plans[p] = plan;
    }
    surfaceStats.push({ id: surface.id, kind: surface.kind, coveredPoints });
    const layerGlobalIndices = Int32Array.from(surface.layers, l => layerToGlobal.get(l)!);
    preparedSurfaces.push({ surface, blockIds: coverage.blockIds, availFrames, plans, layerGlobalIndices });
  }

  // Build emitted slot mapping (either all roster points or covered-only).
  const emittedRosterIndices: number[] = [];
  const rosterToSlot = new Int32Array(roster.length).fill(-1);
  for (let p = 0; p < roster.length; p++) {
    if (!omitUncoveredPoints || anyCovered[p] === 1) {
      rosterToSlot[p] = emittedRosterIndices.length;
      emittedRosterIndices.push(p);
    }
  }

  const emittedPoints = emittedRosterIndices.length;
  const frameCount = manifest.frames.length;
  const layerCount = allLayers.length;
  const totalCells = emittedPoints * frameCount * layerCount;
  const flatValues = new Float32Array(totalCells).fill(Number.NaN);
  const flatStates = new Uint16Array(totalCells);

  // Initialize outside-domain and past-horizon layer states in flat arrays.
  const unavailableState = encodeLayerState(STATUS_UNAVAILABLE, false, false);
  const outsideState = encodeLayerState(STATUS_OUTSIDE, false, false);
  for (const prep of preparedSurfaces) {
    const { availFrames, plans, layerGlobalIndices } = prep;
    for (let slot = 0; slot < emittedPoints; slot++) {
      const p = emittedRosterIndices[slot]!;
      const plan = plans[p];
      const slotBase = slot * frameCount * layerCount;
      for (let f = availFrames; f < frameCount; f++) {
        const fBase = slotBase + f * layerCount;
        for (let l = 0; l < layerGlobalIndices.length; l++) {
          flatStates[fBase + layerGlobalIndices[l]!] = unavailableState;
        }
      }
      if (!plan) {
        for (let f = 0; f < availFrames; f++) {
          const fBase = slotBase + f * layerCount;
          for (let l = 0; l < layerGlobalIndices.length; l++) {
            flatStates[fBase + layerGlobalIndices[l]!] = outsideState;
          }
        }
      }
    }
  }

  // Pass 2: Scan shards (whole-shard or coalesced concurrent range reads) into flat TypedArrays.
  for (const prep of preparedSurfaces) {
    const { surface, blockIds, availFrames, plans, layerGlobalIndices } = prep;
    const reductions = surface.layers.map(layer => publishedReduction(layer, manifest.descriptors.layers[layer]!));
    const groups = groupShards(surface);

    for (const group of groups) {
      const channelCount = group.frameCount * surface.layers.length;
      const layout = prepareShardedSamplePackLayout(surface.grid, blockIds, channelCount, undefined, CELL_BYTES);
      const allChannels = Array.from({ length: channelCount }, (_, i) => i);
      type ShardWorkItem = {
        readonly slot: number;
        readonly plan: SamplePlan;
        readonly packed: ReturnType<typeof planShardedPackedSample>;
        readonly byteRange: { readonly offset: number; readonly length: number };
      };
      const byShard = new Map<number, ShardWorkItem[]>();
      for (let slot = 0; slot < emittedPoints; slot++) {
        const p = emittedRosterIndices[slot]!;
        const plan = plans[p];
        if (!plan) continue;
        const packed = planShardedPackedSample(layout, plan, allChannels, group.shards);
        let list = byShard.get(packed.shard);
        if (!list) {
          list = [];
          byShard.set(packed.shard, list);
        }
        list.push({ slot, plan, packed, byteRange: packed.byteRange });
      }

      const applyItem = (item: ShardWorkItem, rangeBytes: Uint8Array): void => {
        const decoded: Cell[][] = packedChannelCellsFromRange(item.packed, rangeBytes);
        const slotBase = item.slot * frameCount * layerCount;
        for (let localFrame = 0; localFrame < group.frameCount; localFrame++) {
          const frameIndex = group.firstFrame + localFrame;
          if (frameIndex >= availFrames) continue;
          const fBase = slotBase + frameIndex * layerCount;
          for (let layerIndex = 0; layerIndex < surface.layers.length; layerIndex++) {
            const channel = localFrame * surface.layers.length + layerIndex;
            const sample = sampleCells(item.plan, decoded[channel]!, reductions[layerIndex]!, true);
            const cellIdx = fBase + layerGlobalIndices[layerIndex]!;
            flatValues[cellIdx] = sample.value === null ? Number.NaN : Math.fround(sample.value);
            flatStates[cellIdx] = encodeLayerState((sample.support & 0xfc) | (sample.status & 0x03), sample.interpolated, true);
          }
        }
      };

      for (const [shardIndex, items] of byShard.entries()) {
        const shard = group.shards[shardIndex]!;
        for (const item of items) {
          assertByteRangeBounds(item.byteRange.offset, item.byteRange.length, shard.bytes, shard.key);
        }

        if (readMode === 'whole-shard') {
          const obj = await liveStore.get(shard.key, undefined, shard.bytes, signal);
          if (!obj || obj.bytes.byteLength !== shard.bytes || sha256Hex(obj.bytes) !== shard.sha256) {
            throw new Error(`Sample shard missing or hash mismatch: ${shard.key}`);
          }
          const wholeBytes = obj.bytes;
          for (const item of items) {
            applyItem(item, wholeBytes.subarray(item.byteRange.offset, item.byteRange.offset + item.byteRange.length));
          }
        } else {
          const head = await liveStore.head(shard.key, signal);
          if (!head || head.size !== shard.bytes || !head.etag || (head.metadata?.sha256 !== undefined && head.metadata.sha256 !== shard.sha256)) {
            throw new Error(`Sample shard header missing or mismatch: ${shard.key}`);
          }
          const expectedEtag = head.etag;
          const spans = coalesceByteRanges(items);
          await mapConcurrent(spans, RANGE_CONCURRENCY, async span => {
            assertByteRangeBounds(span.offset, span.length, shard.bytes, shard.key);
            const obj = await liveStore.get(shard.key, { offset: span.offset, length: span.length }, span.length, signal);
            if (!obj || obj.bytes.byteLength !== span.length || obj.etag !== expectedEtag) {
              throw new Error(`Sample range missing, truncated, or ETag changed: ${shard.key}`);
            }
            for (const item of span.items) {
              const relStart = item.byteRange.offset - span.offset;
              applyItem(item, obj.bytes.subarray(relStart, relStart + item.byteRange.length));
            }
          });
        }
      }
    }
  }

  // Pass 3: Serialize rows in bounded uncompressed JSON parts (<= maxPartUncompressedBytes) + Zstd.
  // Maintain deterministic surface-declaration layer order matching earlier object property order.
  const orderedLayers: LayerId[] = [];
  for (const surface of manifest.surfaces) {
    for (const l of surface.layers) orderedLayers.push(l);
  }
  const orderedGlobalIndices = Int32Array.from(orderedLayers, l => layerToGlobal.get(l)!);

  const partDigests: { key: string; sha256: string; bytes: number }[] = [];
  let partRowsJson: string[] = [];
  let partUncompressedBytes = 2; // '[' + ']'
  let totalRowsEmitted = 0;

  const flushPointsPart = async (forceEmpty = false): Promise<void> => {
    if (partRowsJson.length === 0 && !forceEmpty) return;
    const partIdx = partDigests.length;
    if (partIdx > MAX_ADDITIONAL_POINT_PARTS) {
      throw new RangeError(`Point generation exceeds maximum part count (${MAX_ADDITIONAL_POINT_PARTS + 1})`);
    }
    const partKey = partIdx === 0
      ? `${prefix}/points.json.zst`
      : `${prefix}/points-part-${String(partIdx).padStart(4, '0')}.json.zst`;
    const rawJson = Buffer.from(`[${partRowsJson.join(',')}]`, 'utf8');
    const compressed = new Uint8Array(zstdCompressSync(rawJson));
    const res = await putImmutableVerified(archiveStore, partKey, compressed, 'application/zstd', signal);
    partDigests.push({ key: partKey, sha256: res.sha256, bytes: res.bytes });
    partRowsJson = [];
    partUncompressedBytes = 2;
  };

  for (let slot = 0; slot < emittedPoints; slot++) {
    const p = emittedRosterIndices[slot]!;
    const point = roster[p]!;
    const donor = pointDonors[p]!;
    const donorCellIndex = donor >= 0 ? donor : null;
    const slotBase = slot * frameCount * layerCount;

    for (let f = 0; f < frameCount; f++) {
      const frame = manifest.frames[f]!;
      const fBase = slotBase + f * layerCount;
      const values: Record<string, number | null> = {};
      const states: Record<string, number> = {};
      for (let li = 0; li < orderedLayers.length; li++) {
        const layer = orderedLayers[li]!;
        const gIdx = orderedGlobalIndices[li]!;
        const v = flatValues[fBase + gIdx]!;
        values[layer] = Number.isNaN(v) ? null : v;
        states[layer] = flatStates[fBase + gIdx]!;
      }
      const rowObj: PointSampleRow = {
        coordId: point.coordId,
        frameIndex: f,
        frameId: frame.id,
        validTime: frame.validTime,
        donorCellIndex,
        values,
        states
      };
      const rowJson = JSON.stringify(rowObj);
      const rowBytes = Buffer.byteLength(rowJson, 'utf8');
      if (rowBytes + 2 > maxPartUncompressedBytes) {
        throw new RangeError(`Single point sample row (${rowBytes + 2} bytes) exceeds maxPartUncompressedBytes (${maxPartUncompressedBytes})`);
      }
      const sep = partRowsJson.length > 0 ? 1 : 0;
      if (partRowsJson.length > 0 && partUncompressedBytes + sep + rowBytes > maxPartUncompressedBytes) {
        await flushPointsPart();
      }
      partRowsJson.push(rowJson);
      partUncompressedBytes += (partRowsJson.length > 1 ? 1 : 0) + rowBytes;
      totalRowsEmitted++;
    }
  }
  await flushPointsPart(partDigests.length === 0);

  // Verify and archive mandatory provenance index, per-frame source intervals, and forcingCycle.
  const provenanceRef = getProvenanceReference(manifest);
  const provObj = await liveStore.get(provenanceRef.key, undefined, MAX_PROVENANCE_BYTES, signal);
  if (!provObj) {
    throw new Error(`Provenance index missing: ${provenanceRef.key}`);
  }
  if (sha256Hex(provObj.bytes) !== provenanceRef.sha256) {
    throw new Error(`Provenance index hash mismatch: ${provenanceRef.key}`);
  }
  const provenanceSha256 = provenanceRef.sha256;
  const frameIntervals: Record<string, unknown> = {};
  const prov = parseProvenance(parseBoundedJson(provObj.bytes, MAX_PROVENANCE_JSON_TOKENS), manifest);
  for (let i = 0; i < prov.frames.length; i++) {
    const ref = prov.frames[i]!;
    const frameObj = await liveStore.get(ref.key, undefined, Math.min(ref.bytes, MAX_PROVENANCE_BYTES), signal);
    if (!frameObj || frameObj.bytes.byteLength !== ref.bytes || sha256Hex(frameObj.bytes) !== ref.sha256) {
      throw new Error(`Frame provenance missing or hash mismatch: ${ref.key}`);
    }
    const parsedFrame = parseFrameProvenance(parseBoundedJson(frameObj.bytes, MAX_PROVENANCE_JSON_TOKENS), manifest, manifest.frames[i]!);
    frameIntervals[ref.frame] = parsedFrame.intervals;
  }
  const forcingCycle = typeof manifest.source.forcingCycle === 'string' ? manifest.source.forcingCycle : undefined;

  const descriptorsPayload = encodeBoundedJson({
    version: 1,
    model: manifest.model,
    buildId: manifest.buildId,
    cycle: manifest.cycle,
    ...(forcingCycle ? { forcingCycle } : {}),
    createdAt: manifest.createdAt,
    expiresAt: manifest.expiresAt,
    recipe: manifest.recipe,
    method: manifest.method,
    frames: manifest.frames,
    provenanceSha256,
    frameIntervals,
    descriptors: manifest.descriptors
  }, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS);
  const descriptorsKey = `${prefix}/descriptors.json`;
  const descRes = await putImmutableVerified(archiveStore, descriptorsKey, descriptorsPayload, 'application/json', signal);

  // Verify sibling existence before committing manifest last.
  const siblingTargets = [...partDigests, { key: descriptorsKey, bytes: descRes.bytes, sha256: descRes.sha256 }];
  const heads = await Promise.all(siblingTargets.map(t => archiveStore.head(t.key, signal)));
  for (let i = 0; i < siblingTargets.length; i++) {
    const h = heads[i];
    if (!h || (h.size >= 0 && h.size !== siblingTargets[i]!.bytes)) {
      throw new Error('Archive sibling verification failed prior to manifest commit');
    }
  }

  const primaryPoints = partDigests[0]!;
  const additionalPoints = partDigests.length > 1 ? partDigests.slice(1) : undefined;
  const outManifest: ArchiveGenerationManifest = archiveGenerationManifestSchema.parse({
    version: 1,
    environment,
    model,
    buildId,
    generationHash,
    sourceManifestSha256,
    sourceCreatedAt: manifest.createdAt,
    rosterHash,
    schemaVersion: SCHEMA_VERSION,
    extractorVersion: EXTRACTOR_VERSION,
    ...(omitUncoveredPoints ? { omitUncoveredPoints: true } : {}),
    rowCount: totalRowsEmitted,
    pointCount: emittedPoints,
    frameCount: manifest.frames.length,
    inputIntegrity,
    surfaces: surfaceStats,
    files: {
      points: primaryPoints,
      ...(additionalPoints ? { additionalPoints } : {}),
      descriptors: { key: descriptorsKey, sha256: descRes.sha256, bytes: descRes.bytes }
    }
  });
  await putImmutableVerified(
    archiveStore,
    manifestOutKey,
    encodeBoundedJson(outManifest, MAX_MANIFEST_BYTES, ARCHIVE_GEN_MANIFEST_JSON_TOKENS, ARCHIVE_GEN_MANIFEST_CONTAINER_ENTRIES),
    'application/json',
    signal,
    { extractedAt: new Date(now).toISOString() }
  );
  return outManifest;
}

/** Decode compressed generation points back into rows with a bounded output cap. */
export function decodePointsZst(bytes: Uint8Array, maxOutputLength = DEFAULT_MAX_POINTS_DECOMPRESSED_BYTES): PointSampleRow[] {
  return JSON.parse(zstdDecompressSync(bytes, { maxOutputLength }).toString('utf8')) as PointSampleRow[];
}

/**
 * Stream and verify each compressed point part (`files.points` + `files.additionalPoints`) one part at a time
 * so multi-part global extractions stay bounded to a single 48 MiB decompressed part in memory.
 */
export async function forEachGenerationPointsPart(
  archiveStore: ArchiveReadStore,
  genMan: ArchiveGenerationManifest,
  onPart: (rows: PointSampleRow[], partIndex: number) => Promise<void> | void,
  signal?: AbortSignal
): Promise<void> {
  const expectedPrefix = `runs/${genMan.environment}/${genMan.model}/${genMan.buildId}/${genMan.generationHash}/`;
  const parts = [genMan.files.points, ...(genMan.files.additionalPoints ?? [])];
  let observedRows = 0;
  for (let i = 0; i < parts.length; i++) {
    signal?.throwIfAborted();
    const part = parts[i]!;
    const expectedKey = i === 0
      ? `${expectedPrefix}points.json.zst`
      : `${expectedPrefix}points-part-${String(i).padStart(4, '0')}.json.zst`;
    if (part.key !== expectedKey) {
      throw new Error(`Point generation part key outside prefix: ${part.key}`);
    }
    if (part.bytes > DEFAULT_MAX_POINTS_DECOMPRESSED_BYTES) {
      throw new Error(`Point generation part exceeds size budget: ${part.bytes}`);
    }
    const obj = await archiveStore.get(part.key, undefined, part.bytes, signal);
    if (!obj || obj.bytes.byteLength !== part.bytes || sha256Hex(obj.bytes) !== part.sha256) {
      throw new Error(`Points missing or corrupt: ${part.key}`);
    }
    const decoded = decodePointsZst(obj.bytes);
    observedRows += decoded.length;
    await onPart(decoded, i);
  }
  if (observedRows !== genMan.rowCount) {
    throw new Error(`Point generation rowCount mismatch: expected ${genMan.rowCount}, got ${observedRows}`);
  }
}

/** Verify and read all point parts for bounded-size generations; use `forEachGenerationPointsPart` for million-row streams. */
export async function readGenerationPoints(
  archiveStore: ArchiveReadStore,
  genMan: ArchiveGenerationManifest,
  signal?: AbortSignal,
  maxTotalRows = DEFAULT_MAX_READ_GENERATION_ROWS
): Promise<PointSampleRow[]> {
  if (!Number.isSafeInteger(maxTotalRows) || maxTotalRows < 0) {
    throw new RangeError(`Invalid maxTotalRows: ${maxTotalRows}`);
  }
  if (genMan.rowCount > maxTotalRows) {
    throw new RangeError(
      `Point generation rowCount (${genMan.rowCount}) exceeds in-memory readGenerationPoints cap (${maxTotalRows}); stream via forEachGenerationPointsPart`
    );
  }
  const allRows: PointSampleRow[] = [];
  await forEachGenerationPointsPart(archiveStore, genMan, rows => {
    for (const row of rows) allRows.push(row);
  }, signal);
  return allRows;
}
