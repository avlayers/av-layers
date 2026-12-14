import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import * as z from 'zod';
import {
  assertProfileLayoutBindingV5,
  assertSampleLayoutBindingV5,
  buildIdSchema,
  CELL_BYTES,
  decodeSparseCoverage,
  encodeBoundedJson,
  manifestV5Schema,
  MAX_COVERAGE_DESCRIPTOR_BYTES,
  MAX_MANIFEST_BYTES,
  MAX_MANIFEST_JSON_TOKENS,
  MAX_SPARSE_COVERAGE_BYTES,
  modelIdSchema,
  parseBoundedJson,
  prepareGridGeometry,
  sameGrid,
  sampleStatusName,
  sparseCoverageDescriptorSchema,
  sparseCoverageLookup,
  type LayerId,
  type ManifestV5,
  type ModelId,
  type SparseCoverageMask
} from '@av/contracts';
import type { Environment } from '@av/contracts/models';
import {
  packedCellsFromRange,
  packedRecordsFromRange,
  planSample,
  planShardedPackedSample,
  prepareShardedSamplePackLayout,
  publishedReduction,
  readProfileRecord,
  SAMPLE_SHARD_TARGET_BYTES,
  sampleCells,
  samplingCovered,
  type NativeProfile,
  type SamplePlan
} from '@av/forecast';
import { computeGenerationHash, type RosterCoordinate } from './extract.js';
import { createMemoryArchiveStore, putImmutableVerified, sha256Hex, type ArchiveReadStore, type ArchiveWriteStore } from './storage.js';

const PROFILE_DERIVED_LAYERS: readonly LayerId[] = [
  'sfc-temp-c', 'sfc-dewpoint-c', 'pbl-height-agl', 'wind-10m-u', 'wind-10m-v',
  'thermal-top-msl', 'thermal-velocity', 'surface-lcl-msl', 'bl-mean-wind-u', 'bl-mean-wind-v'
];

const MAX_DECOMPRESSED_PROFILES_BYTES = 128 * 1024 * 1024;
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const environmentSchema = z.enum(['production', 'staging']);

const profileArchiveManifestSchema = z.strictObject({
  version: z.literal(1),
  environment: environmentSchema,
  model: modelIdSchema,
  buildId: buildIdSchema,
  cycle: z.string().datetime(),
  generationHash: sha256Schema,
  sourceManifestSha256: sha256Schema,
  rosterHash: sha256Schema,
  schemaVersion: z.string().min(1),
  extractorVersion: z.string().min(1),
  readMode: z.enum(['whole', 'range']),
  integrity: z.enum(['object-sha256', 'etag-and-bounds']),
  extractedAt: z.string().datetime(),
  donorCount: z.number().int().nonnegative(),
  rosterCount: z.number().int().nonnegative(),
  files: z.strictObject({
    profiles: z.strictObject({
      key: z.string().min(1),
      bytes: z.number().int().positive(),
      sha256: sha256Schema
    })
  })
});

type ProfileArchiveManifest = z.infer<typeof profileArchiveManifestSchema>;

interface DonorDerivedScalar {
  readonly value: number | null;
  readonly status: string;
}

interface ArchivedDonorProfileRow {
  readonly donorIndex: number;
  readonly lat: number;
  readonly lon: number;
  readonly frameId: string;
  readonly validTime: string;
  readonly profile: NativeProfile;
  readonly derived: Readonly<Record<string, DonorDerivedScalar>>;
}

interface ArchivedProfilesPayload {
  readonly model: string;
  readonly buildId: string;
  readonly cycle: string;
  readonly surfaceId: string;
  readonly rosterDonors: readonly { readonly coordId: string; readonly donorIndex: number | null }[];
  readonly rows: readonly ArchivedDonorProfileRow[];
}

export function decodeProfilesZst(bytes: Uint8Array, maxOutputLength = MAX_DECOMPRESSED_PROFILES_BYTES): ArchivedProfilesPayload {
  const raw = zstdDecompressSync(bytes, { maxOutputLength });
  return JSON.parse(raw.toString('utf8')) as ArchivedProfilesPayload;
}

function assertByteRangeBounds(range: { offset: number; length: number }, shardBytes: number, key: string): void {
  if (
    !Number.isSafeInteger(range.offset)
    || !Number.isSafeInteger(range.length)
    || range.offset < 0
    || range.length <= 0
    || range.offset + range.length > shardBytes
  ) {
    throw new RangeError(`Byte range [${range.offset}, +${range.length}) exceeds shard size ${shardBytes}: ${key}`);
  }
}

function validateRosterCoordinates(roster: readonly RosterCoordinate[]): void {
  const seen = new Set<string>();
  for (const pt of roster) {
    if (typeof pt.coordId !== 'string' || pt.coordId.length === 0) {
      throw new Error('Roster coordinate requires non-empty coordId');
    }
    if (seen.has(pt.coordId)) {
      throw new Error(`Duplicate roster coordId: ${pt.coordId}`);
    }
    seen.add(pt.coordId);
    if (
      !Number.isSafeInteger(pt.latE5) || pt.latE5 < -9_000_000 || pt.latE5 > 9_000_000
      || !Number.isSafeInteger(pt.lonE5) || pt.lonE5 < -18_000_000 || pt.lonE5 > 18_000_000
    ) {
      throw new RangeError(`Invalid roster coordinates for ${pt.coordId}: (${pt.latE5}, ${pt.lonE5})`);
    }
  }
}

interface ExtractBuildProfilesOptions {
  readonly liveStore: ArchiveReadStore;
  readonly archiveStore: ArchiveWriteStore;
  readonly environment: Environment;
  readonly model: ModelId;
  readonly buildId: string;
  readonly roster: readonly RosterCoordinate[];
  readonly rosterHash: string;
  readonly readMode?: 'whole' | 'range';
  readonly schemaVersion?: string;
  readonly extractorVersion?: string;
  readonly now?: () => Date;
  readonly signal?: AbortSignal;
}

/**
 * Extract native atmospheric profiles + the 10 same-donor DERIVED_LAYERS scalars
 * using exact output-filtered donor selection (matching apps/api/src/profile.ts).
 */
export async function extractBuildProfiles(options: ExtractBuildProfilesOptions): Promise<ProfileArchiveManifest> {
  const {
    liveStore, archiveStore, environment, model, buildId, roster, rosterHash,
    readMode = 'whole', schemaVersion = '1', extractorVersion = '1',
    now = () => new Date(), signal
  } = options;
  signal?.throwIfAborted();

  environmentSchema.parse(environment);
  modelIdSchema.parse(model);
  buildIdSchema.parse(buildId);
  sha256Schema.parse(rosterHash);
  validateRosterCoordinates(roster);

  const manifestKey = `builds/${model}/${buildId}/manifest.json`;
  const manifestObj = await liveStore.get(manifestKey, undefined, MAX_MANIFEST_BYTES, signal);
  if (!manifestObj) throw new Error(`Build manifest not found: ${manifestKey}`);
  const sourceManifestSha256 = sha256Hex(manifestObj.bytes);
  const manifest: ManifestV5 = manifestV5Schema.parse(parseBoundedJson(manifestObj.bytes, MAX_MANIFEST_JSON_TOKENS));
  if (manifest.model !== model || manifest.buildId !== buildId) {
    throw new Error(`Manifest identity mismatch: expected ${model}/${buildId}, got ${manifest.model}/${manifest.buildId}`);
  }

  const surface = manifest.surfaces.find(s => s.kind === 'native');
  if (!surface?.profiles) {
    throw new Error(`Build ${model}/${buildId} has no native atmospheric profiles`);
  }
  const profiles = surface.profiles;
  const expectedIntegrity = readMode === 'whole' ? 'object-sha256' : 'etag-and-bounds';

  const generationHash = computeGenerationHash({
    sourceManifestSha256,
    rosterHash,
    schemaVersion,
    extractorVersion,
    inputIntegrity: expectedIntegrity
  });
  const prefix = `profiles/v1/${environment}/${model}/${buildId}/gen-${generationHash}`;
  const profilesKey = `${prefix}/profiles.json.zst`;
  const genManifestKey = `${prefix}/manifest.json`;

  const existing = await archiveStore.get(genManifestKey, undefined, MAX_MANIFEST_BYTES, signal);
  if (existing) {
    const parsed = profileArchiveManifestSchema.parse(parseBoundedJson(existing.bytes));
    if (
      parsed.environment !== environment
      || parsed.model !== model
      || parsed.buildId !== buildId
      || parsed.generationHash !== generationHash
      || parsed.sourceManifestSha256 !== sourceManifestSha256
      || parsed.rosterHash !== rosterHash
      || parsed.schemaVersion !== schemaVersion
      || parsed.extractorVersion !== extractorVersion
      || parsed.readMode !== readMode
      || parsed.integrity !== expectedIntegrity
      || parsed.files.profiles.key !== profilesKey
    ) {
      throw new Error(`Existing profile archive manifest mismatch at ${genManifestKey}`);
    }
    return parsed;
  }

  // Load and verify native coverage mask + layout bindings.
  const covDescObj = await liveStore.get(surface.coverage.maskKey, undefined, MAX_COVERAGE_DESCRIPTOR_BYTES, signal);
  if (!covDescObj || sha256Hex(covDescObj.bytes) !== surface.coverage.hash) {
    throw new Error(`Coverage descriptor missing or hash mismatch: ${surface.coverage.maskKey}`);
  }
  const covDesc = sparseCoverageDescriptorSchema.parse(parseBoundedJson(covDescObj.bytes));
  if (covDesc.gridHash !== surface.gridHash || !sameGrid(covDesc.grid, surface.grid)) {
    throw new Error(`Coverage descriptor grid mismatch: ${surface.coverage.maskKey}`);
  }
  if (covDesc.files.sparse.bytes > MAX_SPARSE_COVERAGE_BYTES) {
    throw new Error(`Coverage sparse binary exceeds size budget: ${covDesc.files.sparse.bytes}`);
  }
  const liveSparseKey = `coverage/${surface.coverage.hash}/sparse.bin`;
  const sparseObj = await liveStore.get(liveSparseKey, undefined, covDesc.files.sparse.bytes, signal);
  if (!sparseObj || sparseObj.bytes.byteLength !== covDesc.files.sparse.bytes || sha256Hex(sparseObj.bytes) !== covDesc.files.sparse.sha256) {
    throw new Error(`Coverage sparse binary missing or corrupt: ${liveSparseKey}`);
  }
  const coverage = decodeSparseCoverage(sparseObj.bytes, surface.gridHash);
  const layoutBinding = {
    grid: covDesc.grid,
    gridHash: covDesc.gridHash,
    coverageHash: surface.coverage.hash,
    blockIds: coverage.blockIds
  };
  assertSampleLayoutBindingV5(surface, layoutBinding);
  assertProfileLayoutBindingV5(surface, layoutBinding);

  const mask: SparseCoverageMask = { grid: surface.grid, bounds: covDesc.bounds, coverage, tiles: new Uint8Array(0), maxZoom: covDesc.maxZoom };
  const geometry = prepareGridGeometry(surface.grid);

  // Output-filtered donor selection matching apps/api/src/profile.ts:51-55, deduplicated by donor cell index.
  const uniqueDonors = new Map<number, { index: number; column: number; row: number; lat: number; lon: number; plan: SamplePlan }>();
  const rosterDonors: { coordId: string; donorIndex: number | null }[] = [];

  for (const pt of roster) {
    const lat = pt.latE5 / 1e5;
    const lon = pt.lonE5 / 1e5;
    const neighborhood = samplingCovered(mask, lat, lon) ? planSample(surface.grid, lat, lon) : null;
    const donor = neighborhood?.contributors
      .filter(cell => sparseCoverageLookup(mask.coverage, cell.column, cell.row)?.output)
      .sort((a, b) => b.weight - a.weight)[0];
    if (!donor) {
      rosterDonors.push({ coordId: pt.coordId, donorIndex: null });
      continue;
    }
    const geo = geometry.gridToGeographic(donor.column, donor.row);
    if (!geo) {
      rosterDonors.push({ coordId: pt.coordId, donorIndex: null });
      continue;
    }
    rosterDonors.push({ coordId: pt.coordId, donorIndex: donor.index });
    if (!uniqueDonors.has(donor.index)) {
      uniqueDonors.set(donor.index, {
        index: donor.index,
        column: donor.column,
        row: donor.row,
        lat: geo.lat,
        lon: geo.lon,
        plan: { contributors: [{ ...donor, weight: 1 }], byteRange: { offset: 0, length: 0 } }
      });
    }
  }

  const sortedDonors = [...uniqueDonors.values()].sort((a, b) => a.index - b.index);
  const derivedLayers = surface.layers.filter(l => PROFILE_DERIVED_LAYERS.includes(l));

  async function readWholeShard(shard: { key: string; bytes: number; sha256: string }): Promise<Uint8Array> {
    const obj = await liveStore.get(shard.key, undefined, shard.bytes, signal);
    if (!obj || obj.bytes.byteLength !== shard.bytes || sha256Hex(obj.bytes) !== shard.sha256) {
      throw new Error(`Shard missing or hash mismatch: ${shard.key}`);
    }
    return obj.bytes;
  }

  async function readRangeShardHead(shard: { key: string; bytes: number; sha256: string }): Promise<string> {
    const head = await liveStore.head(shard.key, signal);
    if (!head || head.size !== shard.bytes || !head.etag) {
      throw new Error(`Shard missing, empty ETag, or size mismatch on head: ${shard.key}`);
    }
    if (head.metadata?.sha256 && head.metadata.sha256 !== shard.sha256) {
      throw new Error(`Shard metadata sha256 mismatch on head: ${shard.key}`);
    }
    return head.etag;
  }

  async function readRangeSlice(
    shard: { key: string; bytes: number; sha256: string },
    expectedEtag: string,
    range: { offset: number; length: number }
  ): Promise<Uint8Array> {
    assertByteRangeBounds(range, shard.bytes, shard.key);
    const obj = await liveStore.get(shard.key, range, range.length, signal);
    if (!obj || obj.bytes.byteLength !== range.length) {
      throw new Error(`Shard range missing or truncated: ${shard.key}`);
    }
    if (obj.etag !== expectedEtag) {
      throw new Error(`ETag changed during range read of ${shard.key}`);
    }
    return obj.bytes;
  }

  // Pre-build donor x frame maps.
  const profileMap = new Map<string, NativeProfile>();
  const derivedMap = new Map<string, Record<string, DonorDerivedScalar>>();
  const keyOf = (donorIndex: number, frameId: string) => `${donorIndex}:${frameId}`;

  // 1. Read atmospheric profile shards grouped by shard index (at most one 64 MiB shard resident at a time).
  for (const group of profiles.groups) {
    const layout = prepareShardedSamplePackLayout(
      surface.grid,
      coverage.blockIds,
      group.frameCount,
      SAMPLE_SHARD_TARGET_BYTES,
      profiles.recordBytes
    );
    const channels = Array.from({ length: group.frameCount }, (_, i) => i);
    const byShard = new Map<number, { donor: typeof sortedDonors[number]; packed: ReturnType<typeof planShardedPackedSample> }[]>();
    for (const donor of sortedDonors) {
      const packed = planShardedPackedSample(layout, donor.plan, channels, group.shards);
      const list = byShard.get(packed.shard);
      if (list) list.push({ donor, packed });
      else byShard.set(packed.shard, [{ donor, packed }]);
    }
    for (const [shardIndex, items] of byShard) {
      const shard = group.shards[shardIndex]!;
      const wholeBuf = readMode === 'whole' ? await readWholeShard(shard) : null;
      const expectedEtag = readMode === 'range' ? await readRangeShardHead(shard) : null;
      for (const { donor, packed } of items) {
        assertByteRangeBounds(packed.byteRange, shard.bytes, shard.key);
        const rangeBytes = wholeBuf
          ? wholeBuf.subarray(packed.byteRange.offset, packed.byteRange.offset + packed.byteRange.length)
          : await readRangeSlice(shard, expectedEtag!, packed.byteRange);
        for (let localFrame = 0; localFrame < group.frameCount; localFrame++) {
          const frame = manifest.frames[group.firstFrame + localFrame]!;
          const recBytes = packedRecordsFromRange(packed, rangeBytes, localFrame)[0]!;
          const decoded = readProfileRecord(recBytes);
          profileMap.set(keyOf(donor.index, frame.id), decoded);
        }
      }
    }
  }

  // 2. Read same-donor DERIVED_LAYERS scalar shards grouped by shard index (at most one 64 MiB shard resident at a time).
  if (derivedLayers.length > 0 && sortedDonors.length > 0) {
    const scalarGroups = new Map<number, { firstFrame: number; frameCount: number; shards: typeof surface.samples.shards[number][] }>();
    for (const shard of surface.samples.shards) {
      const existingGroup = scalarGroups.get(shard.group);
      if (existingGroup) existingGroup.shards.push(shard);
      else scalarGroups.set(shard.group, { firstFrame: shard.firstFrame, frameCount: shard.frameCount, shards: [shard] });
    }
    for (const group of scalarGroups.values()) {
      const channelCount = group.frameCount * surface.layers.length;
      const layout = prepareShardedSamplePackLayout(surface.grid, coverage.blockIds, channelCount, SAMPLE_SHARD_TARGET_BYTES, CELL_BYTES);
      const channels: number[] = [];
      const channelMeta: { localFrame: number; layer: LayerId; channel: number }[] = [];
      for (let localFrame = 0; localFrame < group.frameCount; localFrame++) {
        for (const layer of derivedLayers) {
          const ch = localFrame * surface.layers.length + surface.layers.indexOf(layer);
          channels.push(ch);
          channelMeta.push({ localFrame, layer, channel: ch });
        }
      }
      const byShard = new Map<number, { donor: typeof sortedDonors[number]; packed: ReturnType<typeof planShardedPackedSample> }[]>();
      for (const donor of sortedDonors) {
        const packed = planShardedPackedSample(layout, donor.plan, channels, group.shards);
        const list = byShard.get(packed.shard);
        if (list) list.push({ donor, packed });
        else byShard.set(packed.shard, [{ donor, packed }]);
      }
      for (const [shardIndex, items] of byShard) {
        const shard = group.shards[shardIndex]!;
        const wholeBuf = readMode === 'whole' ? await readWholeShard(shard) : null;
        const expectedEtag = readMode === 'range' ? await readRangeShardHead(shard) : null;
        for (const { donor, packed } of items) {
          assertByteRangeBounds(packed.byteRange, shard.bytes, shard.key);
          const rangeBytes = wholeBuf
            ? wholeBuf.subarray(packed.byteRange.offset, packed.byteRange.offset + packed.byteRange.length)
            : await readRangeSlice(shard, expectedEtag!, packed.byteRange);
          for (const { localFrame, layer, channel } of channelMeta) {
            const frame = manifest.frames[group.firstFrame + localFrame]!;
            const sample = sampleCells(donor.plan, packedCellsFromRange(packed, rangeBytes, channel), publishedReduction(layer, manifest.descriptors.layers[layer]));
            const k = keyOf(donor.index, frame.id);
            let entry = derivedMap.get(k);
            if (!entry) {
              entry = {};
              derivedMap.set(k, entry);
            }
            entry[layer] = { value: sample.value, status: sampleStatusName(sample.status, layer) };
          }
        }
      }
    }
  }

  const rows: ArchivedDonorProfileRow[] = [];
  for (const donor of sortedDonors) {
    for (const frame of manifest.frames) {
      const k = keyOf(donor.index, frame.id);
      const profile = profileMap.get(k);
      if (!profile) continue;
      rows.push({
        donorIndex: donor.index,
        lat: donor.lat,
        lon: donor.lon,
        frameId: frame.id,
        validTime: frame.validTime,
        profile,
        derived: derivedMap.get(k) ?? {}
      });
    }
  }

  const payload: ArchivedProfilesPayload = {
    model: manifest.model,
    buildId: manifest.buildId,
    cycle: manifest.cycle,
    surfaceId: surface.id,
    rosterDonors,
    rows
  };
  const profilesBytes = new Uint8Array(zstdCompressSync(Buffer.from(JSON.stringify(payload))));
  const profilesRes = await putImmutableVerified(archiveStore, profilesKey, profilesBytes, 'application/zstd', signal);

  const headCheck = await archiveStore.head(profilesKey, signal);
  if (!headCheck) throw new Error(`Archived profiles payload missing prior to manifest commit: ${profilesKey}`);

  const genManifest: ProfileArchiveManifest = profileArchiveManifestSchema.parse({
    version: 1,
    environment,
    model,
    buildId,
    cycle: manifest.cycle,
    generationHash,
    sourceManifestSha256,
    rosterHash,
    schemaVersion,
    extractorVersion,
    readMode,
    integrity: expectedIntegrity,
    extractedAt: now().toISOString(),
    donorCount: sortedDonors.length,
    rosterCount: roster.length,
    files: {
      profiles: {
        key: profilesKey,
        bytes: profilesRes.bytes,
        sha256: profilesRes.sha256
      }
    }
  });
  const genManifestBytes = encodeBoundedJson(genManifest, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS);
  await putImmutableVerified(archiveStore, genManifestKey, genManifestBytes, 'application/json', signal);
  return genManifest;
}

interface ProfileBenchmarkModeResult {
  readonly readMode: 'whole' | 'range';
  readonly integrity: 'object-sha256' | 'etag-and-bounds';
  readonly getCalls: number;
  readonly headCalls: number;
  readonly bytesRead: number;
  readonly durationMs: number;
  readonly outputSha256: string;
}

interface ProfileBenchmarkReport {
  readonly model: ModelId;
  readonly buildId: string;
  readonly rosterCount: number;
  readonly donorCount: number;
  readonly outputsIdentical: boolean;
  readonly whole: ProfileBenchmarkModeResult;
  readonly range: ProfileBenchmarkModeResult;
}

/** Benchmark whole-shard vs range-read profile extraction and verify byte-identical outputs. */
export async function benchmarkProfileReads(options: Omit<ExtractBuildProfilesOptions, 'archiveStore' | 'readMode'>): Promise<ProfileBenchmarkReport> {
  const runMode = async (readMode: 'whole' | 'range'): Promise<{ stats: ProfileBenchmarkModeResult; manifest: ProfileArchiveManifest; decoded: ArchivedProfilesPayload }> => {
    let getCalls = 0, headCalls = 0, bytesRead = 0;
    const meteredLive: ArchiveReadStore = {
      async get(key, range, maxBytes, signal) {
        getCalls++;
        const res = await options.liveStore.get(key, range, maxBytes, signal);
        if (res) bytesRead += res.bytes.byteLength;
        return res;
      },
      async head(key, signal) {
        headCalls++;
        return options.liveStore.head(key, signal);
      },
      list: (prefix, signal) => options.liveStore.list(prefix, signal)
    };
    const scratch = createMemoryArchiveStore();
    const start = performance.now();
    const manifest = await extractBuildProfiles({ ...options, liveStore: meteredLive, archiveStore: scratch, readMode });
    const durationMs = Math.round((performance.now() - start) * 100) / 100;
    const obj = scratch.raw.get(manifest.files.profiles.key)!;
    const decoded = decodeProfilesZst(obj.bytes);
    return {
      stats: {
        readMode,
        integrity: manifest.integrity,
        getCalls,
        headCalls,
        bytesRead,
        durationMs,
        outputSha256: manifest.files.profiles.sha256
      },
      manifest,
      decoded
    };
  };

  const [whole, range] = [await runMode('whole'), await runMode('range')];
  const outputsIdentical = JSON.stringify(whole.decoded) === JSON.stringify(range.decoded);
  if (!outputsIdentical) {
    throw new Error('Whole-shard and range-read profile extraction produced divergent outputs');
  }
  return {
    model: options.model,
    buildId: options.buildId,
    rosterCount: options.roster.length,
    donorCount: whole.manifest.donorCount,
    outputsIdentical,
    whole: whole.stats,
    range: range.stats
  };
}
