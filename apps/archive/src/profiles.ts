import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import * as z from 'zod';
import {
  buildIdSchema,
  CELL_BYTES,
  encodeBoundedJson,
  MAX_MANIFEST_BYTES,
  MAX_MANIFEST_JSON_TOKENS,
  modelIdSchema,
  parseBoundedJson,
  prepareGridGeometry,
  sampleStatusName,
  type LayerId,
  type ModelId
} from '@av/contracts';
import type { Environment } from '@av/contracts/models';
import {
  packedCellsFromRange,
  packedRecordsFromRange,
  planShardedPackedSample,
  prepareShardedSamplePackLayout,
  publishedReduction,
  readProfileRecord,
  SAMPLE_SHARD_TARGET_BYTES,
  sampleCells,
  type NativeProfile,
  type SamplePlan
} from '@av/forecast';
import { profileDonor, readBuildManifest, readShard, readSurfaceMask, sampleGroups } from './build-reader.js';
import { computeGenerationHash, type RosterCoordinate } from './extract.js';
import { createMemoryArchiveStore, putImmutableVerified, sha256Hex, type ArchiveReadStore, type ArchiveWriteStore } from './storage.js';

const PROFILE_DERIVED_LAYERS: readonly LayerId[] = [
  'sfc-temp-c', 'sfc-dewpoint-c', 'pbl-height-agl', 'wind-10m-u', 'wind-10m-v',
  'thermal-top-msl', 'thermal-velocity', 'surface-lcl-msl', 'bl-mean-wind-u', 'bl-mean-wind-v'
];

const MAX_DECOMPRESSED_PROFILES_BYTES = 128 * 1024 * 1024;
const DEFAULT_MAX_PROFILE_PART_UNCOMPRESSED_BYTES = 48 * 1024 * 1024;
const MAX_ADDITIONAL_PROFILE_PARTS = 2048;
const PROFILE_MANIFEST_JSON_TOKENS = Math.max(MAX_MANIFEST_JSON_TOKENS, 131_072);
const PROFILE_MANIFEST_CONTAINER_ENTRIES = 4_096;
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const environmentSchema = z.enum(['production', 'staging']);

const profileFileDigestSchema = z.strictObject({
  key: z.string().min(1),
  bytes: z.number().int().positive(),
  sha256: sha256Schema
});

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
  rowCount: z.number().int().nonnegative().optional(),
  files: z.strictObject({
    profiles: profileFileDigestSchema,
    additionalProfiles: z.array(profileFileDigestSchema).max(MAX_ADDITIONAL_PROFILE_PARTS).optional()
  })
});

type ProfileArchiveManifest = z.infer<typeof profileArchiveManifestSchema>;

export function parseProfileArchiveManifest(bytes: Uint8Array): ProfileArchiveManifest {
  return profileArchiveManifestSchema.parse(
    parseBoundedJson(bytes, PROFILE_MANIFEST_JSON_TOKENS, PROFILE_MANIFEST_CONTAINER_ENTRIES)
  );
}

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
  readonly maxPartUncompressedBytes?: number;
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
    readMode = 'whole',
    maxPartUncompressedBytes = DEFAULT_MAX_PROFILE_PART_UNCOMPRESSED_BYTES,
    schemaVersion = '1', extractorVersion = '1',
    now = () => new Date(), signal
  } = options;
  signal?.throwIfAborted();

  environmentSchema.parse(environment);
  modelIdSchema.parse(model);
  buildIdSchema.parse(buildId);
  sha256Schema.parse(rosterHash);
  if (!Number.isSafeInteger(maxPartUncompressedBytes) || maxPartUncompressedBytes < 512 || maxPartUncompressedBytes > MAX_DECOMPRESSED_PROFILES_BYTES) {
    throw new RangeError(`maxPartUncompressedBytes must be in [512, ${MAX_DECOMPRESSED_PROFILES_BYTES}]`);
  }
  validateRosterCoordinates(roster);

  const { manifest, sha256: sourceManifestSha256 } = await readBuildManifest(liveStore, model, buildId, signal);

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
    const parsed = profileArchiveManifestSchema.parse(
      parseBoundedJson(existing.bytes, PROFILE_MANIFEST_JSON_TOKENS, PROFILE_MANIFEST_CONTAINER_ENTRIES)
    );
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
    const existingAdditional = parsed.files.additionalProfiles ?? [];
    for (let i = 0; i < existingAdditional.length; i++) {
      const expectedPartKey = `${prefix}/profiles-part-${String(i + 1).padStart(4, '0')}.json.zst`;
      if (existingAdditional[i]!.key !== expectedPartKey) {
        throw new Error(`Existing profile archive manifest additionalProfiles key mismatch at ${genManifestKey}`);
      }
    }
    return parsed;
  }

  const mask = await readSurfaceMask(liveStore, surface, signal), { coverage } = mask;
  const geometry = prepareGridGeometry(surface.grid);

  // One entry a donor cell.
  const uniqueDonors = new Map<number, { index: number; column: number; row: number; lat: number; lon: number; plan: SamplePlan }>();
  const rosterDonors: { coordId: string; donorIndex: number | null }[] = [];

  for (const pt of roster) {
    const lat = pt.latE5 / 1e5;
    const lon = pt.lonE5 / 1e5;
    const donor = profileDonor(mask, lat, lon);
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

  // Pre-allocate flat TypedArrays for donor x frame records so 14k-pin global extractions never build millions of JS objects in RAM.
  const frameCount = manifest.frames.length;
  const recordBytes = profiles.recordBytes;
  const totalDonorFrames = sortedDonors.length * frameCount;
  const flatProfileBytes = new Uint8Array(totalDonorFrames * recordBytes);
  const hasProfileRecord = new Uint8Array(totalDonorFrames);
  const derivedCount = derivedLayers.length;
  const flatDerivedValues = new Float64Array(totalDonorFrames * derivedCount);
  const flatDerivedState = new Uint8Array(totalDonorFrames * derivedCount); // 0 = unset, 1 = null, 2 = finite
  const flatDerivedStatus = new Uint8Array(totalDonorFrames * derivedCount);

  // 1. Read atmospheric profile shards grouped by shard index (at most one 64 MiB shard resident at a time).
  for (const group of profiles.groups) {
    const layout = prepareShardedSamplePackLayout(
      surface.grid,
      coverage.blockIds,
      group.frameCount,
      SAMPLE_SHARD_TARGET_BYTES,
      recordBytes
    );
    const channels = Array.from({ length: group.frameCount }, (_, i) => i);
    const byShard = new Map<number, { donorSlot: number; packed: ReturnType<typeof planShardedPackedSample>; byteRange: { offset: number; length: number } }[]>();
    for (let donorSlot = 0; donorSlot < sortedDonors.length; donorSlot++) {
      const donor = sortedDonors[donorSlot]!;
      const packed = planShardedPackedSample(layout, donor.plan, channels, group.shards);
      const entry = { donorSlot, packed, byteRange: packed.byteRange };
      const list = byShard.get(packed.shard);
      if (list) list.push(entry);
      else byShard.set(packed.shard, [entry]);
    }
    for (const [shardIndex, items] of byShard) {
      await readShard(liveStore, group.shards[shardIndex]!, items, readMode, ({ donorSlot, packed }, rangeBytes) => {
        for (let localFrame = 0; localFrame < group.frameCount; localFrame++) {
          const frameIdx = group.firstFrame + localFrame;
          if (frameIdx >= frameCount) continue;
          const recBytes = packedRecordsFromRange(packed, rangeBytes, localFrame)[0]!;
          const dfIdx = donorSlot * frameCount + frameIdx;
          flatProfileBytes.set(recBytes, dfIdx * recordBytes);
          hasProfileRecord[dfIdx] = 1;
        }
      }, signal);
    }
  }

  // 2. Read same-donor DERIVED_LAYERS scalar shards grouped by shard index (at most one 64 MiB shard resident at a time).
  if (derivedCount > 0 && sortedDonors.length > 0) {
    const reductions = derivedLayers.map(layer => publishedReduction(layer, manifest.descriptors.layers[layer]));
    for (const group of sampleGroups(surface)) {
      const channelCount = group.frameCount * surface.layers.length;
      const layout = prepareShardedSamplePackLayout(surface.grid, coverage.blockIds, channelCount, SAMPLE_SHARD_TARGET_BYTES, CELL_BYTES);
      const channels: number[] = [];
      const channelMeta: { localFrame: number; layerIdx: number; channel: number }[] = [];
      for (let localFrame = 0; localFrame < group.frameCount; localFrame++) {
        for (let layerIdx = 0; layerIdx < derivedCount; layerIdx++) {
          const layer = derivedLayers[layerIdx]!;
          const ch = localFrame * surface.layers.length + surface.layers.indexOf(layer);
          channels.push(ch);
          channelMeta.push({ localFrame, layerIdx, channel: ch });
        }
      }
      const byShard = new Map<number, { donorSlot: number; donor: typeof sortedDonors[number]; packed: ReturnType<typeof planShardedPackedSample>; byteRange: { offset: number; length: number } }[]>();
      for (let donorSlot = 0; donorSlot < sortedDonors.length; donorSlot++) {
        const donor = sortedDonors[donorSlot]!;
        const packed = planShardedPackedSample(layout, donor.plan, channels, group.shards);
        const entry = { donorSlot, donor, packed, byteRange: packed.byteRange };
        const list = byShard.get(packed.shard);
        if (list) list.push(entry);
        else byShard.set(packed.shard, [entry]);
      }
      for (const [shardIndex, items] of byShard) {
        await readShard(liveStore, group.shards[shardIndex]!, items, readMode, ({ donorSlot, donor, packed }, rangeBytes) => {
          for (const { localFrame, layerIdx, channel } of channelMeta) {
            const frameIdx = group.firstFrame + localFrame;
            if (frameIdx >= frameCount) continue;
            const sample = sampleCells(donor.plan, packedCellsFromRange(packed, rangeBytes, channel), reductions[layerIdx]!);
            const cellIdx = (donorSlot * frameCount + frameIdx) * derivedCount + layerIdx;
            if (sample.value === null) {
              flatDerivedState[cellIdx] = 1;
            } else {
              flatDerivedValues[cellIdx] = sample.value;
              flatDerivedState[cellIdx] = 2;
            }
            flatDerivedStatus[cellIdx] = sample.status;
          }
        }, signal);
      }
    }
  }

  // 3. Stream decoded donor rows into bounded uncompressed JSON parts (<= maxPartUncompressedBytes) + Zstd.
  const buildHeaderPrefix = (partIdx: number): string => JSON.stringify({
    model: manifest.model,
    buildId: manifest.buildId,
    cycle: manifest.cycle,
    surfaceId: surface.id,
    rosterDonors: partIdx === 0 ? rosterDonors : [],
    rows: []
  }).slice(0, -2);

  const partDigests: { key: string; bytes: number; sha256: string }[] = [];
  let currentHeader = buildHeaderPrefix(0);
  let currentHeaderBytes = Buffer.byteLength(currentHeader, 'utf8');
  if (currentHeaderBytes + 2 > maxPartUncompressedBytes) {
    throw new RangeError(`Profile part header (${currentHeaderBytes + 2} bytes) exceeds maxPartUncompressedBytes (${maxPartUncompressedBytes})`);
  }
  let partRowsJson: string[] = [];
  let partUncompressedBytes = currentHeaderBytes + 2; // ']}'
  let totalRowsEmitted = 0;

  const flushProfilePart = async (forceEmpty = false): Promise<void> => {
    if (partRowsJson.length === 0 && !forceEmpty) return;
    const partIdx = partDigests.length;
    if (partIdx > MAX_ADDITIONAL_PROFILE_PARTS) {
      throw new RangeError(`Profile generation exceeds maximum part count (${MAX_ADDITIONAL_PROFILE_PARTS + 1})`);
    }
    const partKey = partIdx === 0
      ? profilesKey
      : `${prefix}/profiles-part-${String(partIdx).padStart(4, '0')}.json.zst`;
    const rawJson = Buffer.from(`${currentHeader}${partRowsJson.join(',') || ''}]}`, 'utf8');
    const compressed = new Uint8Array(zstdCompressSync(rawJson));
    const res = await putImmutableVerified(archiveStore, partKey, compressed, 'application/zstd', signal);
    partDigests.push({ key: partKey, bytes: res.bytes, sha256: res.sha256 });
    const nextHeader = buildHeaderPrefix(partDigests.length);
    currentHeader = nextHeader;
    currentHeaderBytes = Buffer.byteLength(nextHeader, 'utf8');
    partRowsJson = [];
    partUncompressedBytes = currentHeaderBytes + 2;
  };

  for (let donorSlot = 0; donorSlot < sortedDonors.length; donorSlot++) {
    const donor = sortedDonors[donorSlot]!;
    for (let frameIdx = 0; frameIdx < frameCount; frameIdx++) {
      const dfIdx = donorSlot * frameCount + frameIdx;
      if (hasProfileRecord[dfIdx] !== 1) continue;
      const frame = manifest.frames[frameIdx]!;
      const profile = readProfileRecord(flatProfileBytes.subarray(dfIdx * recordBytes, (dfIdx + 1) * recordBytes));
      const derived: Record<string, DonorDerivedScalar> = {};
      for (let layerIdx = 0; layerIdx < derivedCount; layerIdx++) {
        const cellIdx = dfIdx * derivedCount + layerIdx;
        const st = flatDerivedState[cellIdx]!;
        if (st === 0) continue;
        const layer = derivedLayers[layerIdx]!;
        derived[layer] = {
          value: st === 2 ? flatDerivedValues[cellIdx]! : null,
          status: sampleStatusName(flatDerivedStatus[cellIdx]!, layer)
        };
      }
      const rowObj: ArchivedDonorProfileRow = {
        donorIndex: donor.index,
        lat: donor.lat,
        lon: donor.lon,
        frameId: frame.id,
        validTime: frame.validTime,
        profile,
        derived
      };
      const rowJson = JSON.stringify(rowObj);
      const rowBytes = Buffer.byteLength(rowJson, 'utf8');
      if (currentHeaderBytes + 2 + rowBytes > maxPartUncompressedBytes) {
        throw new RangeError(`Single donor profile row (${rowBytes} bytes) exceeds maxPartUncompressedBytes (${maxPartUncompressedBytes})`);
      }
      const sep = partRowsJson.length > 0 ? 1 : 0;
      if (partRowsJson.length > 0 && partUncompressedBytes + sep + rowBytes > maxPartUncompressedBytes) {
        await flushProfilePart();
        if (currentHeaderBytes + 2 + rowBytes > maxPartUncompressedBytes) {
          throw new RangeError(`Single donor profile row (${rowBytes} bytes) exceeds maxPartUncompressedBytes (${maxPartUncompressedBytes})`);
        }
      }
      partRowsJson.push(rowJson);
      partUncompressedBytes += (partRowsJson.length > 1 ? 1 : 0) + rowBytes;
      totalRowsEmitted++;
    }
  }
  await flushProfilePart(partDigests.length === 0);

  const heads = await Promise.all(partDigests.map(p => archiveStore.head(p.key, signal)));
  for (let i = 0; i < partDigests.length; i++) {
    const h = heads[i];
    if (!h || (h.size >= 0 && h.size !== partDigests[i]!.bytes)) {
      throw new Error(`Archived profiles payload missing prior to manifest commit: ${partDigests[i]!.key}`);
    }
  }

  const primaryProfiles = partDigests[0]!;
  const additionalProfiles = partDigests.length > 1 ? partDigests.slice(1) : undefined;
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
    rowCount: totalRowsEmitted,
    files: {
      profiles: primaryProfiles,
      ...(additionalProfiles ? { additionalProfiles } : {})
    }
  });
  const genManifestBytes = encodeBoundedJson(
    genManifest,
    MAX_MANIFEST_BYTES,
    PROFILE_MANIFEST_JSON_TOKENS,
    PROFILE_MANIFEST_CONTAINER_ENTRIES
  );
  const stripExtractedAt = ({ extractedAt: _e, ...rest }: ProfileArchiveManifest) => rest;
  const expectedProfileCore = JSON.stringify(stripExtractedAt(genManifest));
  const manRes = await putImmutableVerified(
    archiveStore,
    genManifestKey,
    genManifestBytes,
    'application/json',
    signal,
    { extracted_at: genManifest.extractedAt },
    existingBytes => {
      try {
        const parsed = profileArchiveManifestSchema.parse(
          parseBoundedJson(existingBytes, PROFILE_MANIFEST_JSON_TOKENS, PROFILE_MANIFEST_CONTAINER_ENTRIES)
        );
        return JSON.stringify(stripExtractedAt(parsed)) === expectedProfileCore;
      } catch {
        return false;
      }
    }
  );
  return manRes.existingBytes
    ? profileArchiveManifestSchema.parse(
        parseBoundedJson(manRes.existingBytes, PROFILE_MANIFEST_JSON_TOKENS, PROFILE_MANIFEST_CONTAINER_ENTRIES)
      )
    : genManifest;
}

/** Stream and verify each compressed profile part (`files.profiles` + `files.additionalProfiles`) one part at a time. */
export async function forEachArchivedProfilesPart(
  archiveStore: ArchiveReadStore,
  profMan: ProfileArchiveManifest,
  onPart: (payload: ArchivedProfilesPayload, partIndex: number) => Promise<void> | void,
  signal?: AbortSignal
): Promise<void> {
  const expectedPrefix = `profiles/v1/${profMan.environment}/${profMan.model}/${profMan.buildId}/gen-${profMan.generationHash}/`;
  const parts = [profMan.files.profiles, ...(profMan.files.additionalProfiles ?? [])];
  let observedRows = 0;
  for (let i = 0; i < parts.length; i++) {
    signal?.throwIfAborted();
    const part = parts[i]!;
    const expectedKey = i === 0
      ? `${expectedPrefix}profiles.json.zst`
      : `${expectedPrefix}profiles-part-${String(i).padStart(4, '0')}.json.zst`;
    if (part.key !== expectedKey) {
      throw new Error(`Profile generation part key outside prefix: ${part.key}`);
    }
    if (part.bytes > MAX_DECOMPRESSED_PROFILES_BYTES) {
      throw new Error(`Profile generation part exceeds size budget: ${part.bytes}`);
    }
    const obj = await archiveStore.get(part.key, undefined, part.bytes, signal);
    if (!obj || obj.bytes.byteLength !== part.bytes || sha256Hex(obj.bytes) !== part.sha256) {
      throw new Error(`Profiles missing or corrupt: ${part.key}`);
    }
    const decoded = decodeProfilesZst(obj.bytes);
    observedRows += decoded.rows.length;
    await onPart(decoded, i);
  }
  if (profMan.rowCount !== undefined && observedRows !== profMan.rowCount) {
    throw new Error(`Profile generation rowCount mismatch: expected ${profMan.rowCount}, got ${observedRows}`);
  }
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
    const allRows: ArchivedDonorProfileRow[] = [];
    let firstHeader: Omit<ArchivedProfilesPayload, 'rows'> | null = null;
    await forEachArchivedProfilesPart(scratch, manifest, (part, idx) => {
      if (idx === 0) {
        firstHeader = {
          model: part.model,
          buildId: part.buildId,
          cycle: part.cycle,
          surfaceId: part.surfaceId,
          rosterDonors: part.rosterDonors
        };
      }
      for (const r of part.rows) allRows.push(r);
    });
    const decoded: ArchivedProfilesPayload = { ...firstHeader!, rows: allRows };
    const allPartSha = manifest.files.additionalProfiles && manifest.files.additionalProfiles.length > 0
      ? sha256Hex(Buffer.from([manifest.files.profiles, ...manifest.files.additionalProfiles].map(p => p.sha256).join(':')))
      : manifest.files.profiles.sha256;
    return {
      stats: {
        readMode,
        integrity: manifest.integrity,
        getCalls,
        headCalls,
        bytesRead,
        durationMs,
        outputSha256: allPartSha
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
