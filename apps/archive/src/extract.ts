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

export const archiveGenerationManifestSchema = z.strictObject({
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
  rowCount: z.number().int().nonnegative(),
  pointCount: z.number().int().nonnegative(),
  frameCount: z.number().int().positive(),
  inputIntegrity: z.enum(['object-sha256', 'etag-and-bounds']),
  surfaces: z.array(z.strictObject({ id: z.string().min(1), kind: z.enum(['fine', 'native']), coveredPoints: z.number().int().nonnegative() })),
  files: z.strictObject({ points: fileDigestSchema, descriptors: fileDigestSchema })
});
type ArchiveGenerationManifest = z.infer<typeof archiveGenerationManifestSchema>;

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
}): string {
  return sha256Hex(Buffer.from(JSON.stringify({
    sourceManifestSha256: input.sourceManifestSha256,
    rosterHash: input.rosterHash,
    inputIntegrity: input.inputIntegrity ?? 'object-sha256',
    schemaVersion: input.schemaVersion ?? SCHEMA_VERSION,
    extractorVersion: input.extractorVersion ?? EXTRACTOR_VERSION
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

/**
 * Extracts immutable generation-scoped point forecasts from a live build without modifying any live asset.
 * Writes `points.json.zst` and `descriptors.json` first, verifies their presence/digests, and commits `manifest.json` last.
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
  now?: number;
  signal?: AbortSignal;
}): Promise<ArchiveGenerationManifest> {
  const { liveStore, archiveStore, environment, model, buildId, roster, rosterHash, signal } = options;
  environmentSchema.parse(environment);
  modelIdSchema.parse(model);
  buildIdSchema.parse(buildId);
  sha256Schema.parse(rosterHash);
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

  const generationHash = computeGenerationHash({ sourceManifestSha256, rosterHash, inputIntegrity });
  const prefix = `runs/${environment}/${model}/${buildId}/${generationHash}`;
  const manifestOutKey = `${prefix}/manifest.json`;
  const existingManifestObj = await archiveStore.get(manifestOutKey, undefined, MAX_MANIFEST_BYTES, signal);
  if (existingManifestObj) {
    const parsed = archiveGenerationManifestSchema.parse(parseBoundedJson(existingManifestObj.bytes));
    if (parsed.environment !== environment || parsed.model !== model || parsed.buildId !== buildId
        || parsed.generationHash !== generationHash || parsed.sourceManifestSha256 !== sourceManifestSha256
        || parsed.rosterHash !== rosterHash || parsed.schemaVersion !== SCHEMA_VERSION
        || parsed.extractorVersion !== EXTRACTOR_VERSION || parsed.inputIntegrity !== inputIntegrity
        || parsed.files.points.key !== `${prefix}/points.json.zst`
        || parsed.files.descriptors.key !== `${prefix}/descriptors.json`) {
      throw new Error(`Existing archive generation manifest identity mismatch: ${manifestOutKey}`);
    }
    return parsed;
  }

  const rows: PointSampleRow[] = [];
  const rowIndex = new Map<string, PointSampleRow>();
  for (const point of roster) {
    for (let frameIndex = 0; frameIndex < manifest.frames.length; frameIndex++) {
      const frame = manifest.frames[frameIndex]!;
      const row: PointSampleRow = {
        coordId: point.coordId,
        frameIndex,
        frameId: frame.id,
        validTime: frame.validTime,
        donorCellIndex: null,
        values: {},
        states: {}
      };
      rows.push(row);
      rowIndex.set(`${point.coordId}:${frameIndex}`, row);
    }
  }

  const surfaceStats: { id: string; kind: 'fine' | 'native'; coveredPoints: number }[] = [];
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
    const pointPlans: { point: RosterCoordinate; plan: SamplePlan | null }[] = [];
    let coveredPoints = 0;
    for (const point of roster) {
      const lat = point.latE5 / 1e5, lon = point.lonE5 / 1e5;
      const covered = samplingCovered(mask, lat, lon);
      const plan = covered ? planSample(surface.grid, lat, lon) : null;
      if (covered && !plan) throw new Error(`Surface coverage lacks sample support for ${surface.id} at (${lat}, ${lon})`);
      if (covered) coveredPoints++;
      if (surface.kind === 'native') {
        const donor = selectProfileDonor(surface, mask, lat, lon);
        for (let f = 0; f < manifest.frames.length; f++) {
          (rowIndex.get(`${point.coordId}:${f}`) as { donorCellIndex: number | null }).donorCellIndex = donor;
        }
      }
      pointPlans.push({ point, plan });
      // Frames past the surface horizon are always STATUS_UNAVAILABLE (matching apps/api/src/sample.ts:155).
      for (let f = availFrames; f < manifest.frames.length; f++) {
        const row = rowIndex.get(`${point.coordId}:${f}`)!;
        for (const layer of surface.layers) {
          row.values[layer] = null;
          row.states[layer] = encodeLayerState(STATUS_UNAVAILABLE, false, false);
        }
      }
      if (!plan) {
        for (let f = 0; f < availFrames; f++) {
          const row = rowIndex.get(`${point.coordId}:${f}`)!;
          for (const layer of surface.layers) {
            row.values[layer] = null;
            row.states[layer] = encodeLayerState(STATUS_OUTSIDE, false, false);
          }
        }
      }
    }
    surfaceStats.push({ id: surface.id, kind: surface.kind, coveredPoints });

    const groups = groupShards(surface);
    for (const group of groups) {
      const channelCount = group.frameCount * surface.layers.length;
      const layout = prepareShardedSamplePackLayout(surface.grid, coverage.blockIds, channelCount, undefined, CELL_BYTES);
      const allChannels = Array.from({ length: channelCount }, (_, i) => i);
      const byShard = new Map<number, { point: RosterCoordinate; plan: SamplePlan; packed: ReturnType<typeof planShardedPackedSample> }[]>();
      for (const { point, plan } of pointPlans) {
        if (!plan) continue;
        const packed = planShardedPackedSample(layout, plan, allChannels, group.shards);
        const list = byShard.get(packed.shard) ?? [];
        list.push({ point, plan, packed });
        byShard.set(packed.shard, list);
      }

      for (const [shardIndex, items] of byShard.entries()) {
        const shard = group.shards[shardIndex]!;
        let wholeBytes: Uint8Array | undefined;
        let expectedEtag: string | undefined;
        if (readMode === 'whole-shard') {
          const obj = await liveStore.get(shard.key, undefined, shard.bytes, signal);
          if (!obj || obj.bytes.byteLength !== shard.bytes || sha256Hex(obj.bytes) !== shard.sha256) {
            throw new Error(`Sample shard missing or hash mismatch: ${shard.key}`);
          }
          wholeBytes = obj.bytes;
        } else {
          const head = await liveStore.head(shard.key, signal);
          if (!head || head.size !== shard.bytes || (head.metadata?.sha256 !== undefined && head.metadata.sha256 !== shard.sha256)) {
            throw new Error(`Sample shard header missing or mismatch: ${shard.key}`);
          }
          expectedEtag = head.etag;
        }
        for (const { point, plan, packed } of items) {
          assertByteRangeBounds(packed.byteRange.offset, packed.byteRange.length, shard.bytes, shard.key);
          let rangeBytes: Uint8Array;
          if (wholeBytes) {
            rangeBytes = wholeBytes.subarray(packed.byteRange.offset, packed.byteRange.offset + packed.byteRange.length);
          } else {
            const obj = await liveStore.get(shard.key, packed.byteRange, packed.byteRange.length, signal);
            if (!obj || obj.bytes.byteLength !== packed.byteRange.length || obj.etag !== expectedEtag) {
              throw new Error(`Sample range missing, truncated, or ETag changed: ${shard.key}`);
            }
            rangeBytes = obj.bytes;
          }
          const decoded: Cell[][] = packedChannelCellsFromRange(packed, rangeBytes);
          for (let localFrame = 0; localFrame < group.frameCount; localFrame++) {
            const frameIndex = group.firstFrame + localFrame;
            if (frameIndex >= availFrames) continue;
            const row = rowIndex.get(`${point.coordId}:${frameIndex}`)!;
            for (let layerIndex = 0; layerIndex < surface.layers.length; layerIndex++) {
              const layer: LayerId = surface.layers[layerIndex]!;
              const channel = localFrame * surface.layers.length + layerIndex;
              const sample = sampleCells(plan, decoded[channel]!, publishedReduction(layer, manifest.descriptors.layers[layer]!), true);
              row.values[layer] = sample.value === null ? null : Math.fround(sample.value);
              row.states[layer] = encodeLayerState((sample.support & 0xfc) | (sample.status & 0x03), sample.interpolated, true);
            }
          }
        }
      }
    }
  }

  const pointsBytes = zstdCompressSync(Buffer.from(JSON.stringify(rows)));
  const pointsKey = `${prefix}/points.json.zst`;
  const pointsRes = await putImmutableVerified(archiveStore, pointsKey, pointsBytes, 'application/zstd', signal);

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
    const frameObj = await liveStore.get(ref.key, undefined, ref.bytes, signal);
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
  const [pointsHead, descHead] = await Promise.all([archiveStore.head(pointsKey, signal), archiveStore.head(descriptorsKey, signal)]);
  if (!pointsHead || pointsHead.size !== pointsRes.bytes || !descHead || descHead.size !== descRes.bytes) {
    throw new Error('Archive sibling verification failed prior to manifest commit');
  }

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
    rowCount: rows.length,
    pointCount: roster.length,
    frameCount: manifest.frames.length,
    inputIntegrity: readMode === 'whole-shard' ? 'object-sha256' : 'etag-and-bounds',
    surfaces: surfaceStats,
    files: {
      points: { key: pointsKey, sha256: pointsRes.sha256, bytes: pointsRes.bytes },
      descriptors: { key: descriptorsKey, sha256: descRes.sha256, bytes: descRes.bytes }
    }
  });
  await putImmutableVerified(
    archiveStore,
    manifestOutKey,
    encodeBoundedJson(outManifest, MAX_MANIFEST_BYTES),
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
