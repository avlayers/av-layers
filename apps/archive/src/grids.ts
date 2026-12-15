import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import * as z from 'zod';
import {
  assertSampleLayoutBindingV5,
  buildIdSchema,
  CELL_BYTES,
  decodeSparseCoverage,
  encodeBoundedJson,
  getProvenanceReference,
  isForcingCycle,
  manifestV5Schema,
  MAX_COVERAGE_DESCRIPTOR_BYTES,
  MAX_MANIFEST_BYTES,
  MAX_MANIFEST_JSON_TOKENS,
  MAX_PROVENANCE_BYTES,
  MAX_PROVENANCE_JSON_TOKENS,
  MAX_SPARSE_COVERAGE_BYTES,
  modelIdSchema,
  parseBoundedJson,
  parseFrameProvenance,
  parseProvenance,
  sameGrid,
  sampleStatusName,
  sparseCoverageDescriptorSchema,
  type LayerId,
  type ManifestV5,
  type ModelId,
  type SparseCoverageMask
} from '@av/contracts';
import type { Environment } from '@av/contracts/models';
import {
  packedCellsFromRange,
  planSample,
  planShardedPackedSample,
  prepareShardedSamplePackLayout,
  publishedReduction,
  SAMPLE_SHARD_TARGET_BYTES,
  sampleCells,
  samplingCovered
} from '@av/forecast';
import { putImmutableVerified, sha256Hex, type ArchiveReadStore, type ArchiveWriteStore } from './storage.js';

const MAX_TERRAIN_ARRAY_BYTES = 256 * 1024 * 1024;
const MAX_ZSTD_FRAME_OVERHEAD_BYTES = 65_536;
const MAX_SHARD_COMPRESSED_BYTES = SAMPLE_SHARD_TARGET_BYTES + MAX_ZSTD_FRAME_OVERHEAD_BYTES;
const HEAD_CONCURRENCY = 8;

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const environmentSchema = z.enum(['production', 'staging']);
const assetEntrySchema = z.strictObject({
  key: z.string().min(1),
  bytes: z.number().int().nonnegative().max(MAX_TERRAIN_ARRAY_BYTES),
  sha256: sha256Schema
});

const preparedTerrainManifestSchema = z.object({
  version: z.literal(2),
  dataId: sha256Schema,
  gridHash: sha256Schema,
  coverageHash: sha256Schema,
  layoutVersion: z.literal(1),
  cells: z.number().int().positive().max(Math.floor(MAX_TERRAIN_ARRAY_BYTES / 5)),
  files: z.strictObject({
    elevationM: z.array(assetEntrySchema).min(1).max(32),
    valid: z.array(assetEntrySchema).min(1).max(32)
  })
});

const archivedShardEntrySchema = z.strictObject({
  group: z.number().int().nonnegative(),
  firstFrame: z.number().int().nonnegative(),
  frameCount: z.number().int().positive(),
  blockShard: z.number().int().nonnegative(),
  archiveKey: z.string().min(1),
  rawBytes: z.number().int().positive().max(SAMPLE_SHARD_TARGET_BYTES),
  rawSha256: sha256Schema,
  compressedBytes: z.number().int().positive().max(MAX_SHARD_COMPRESSED_BYTES),
  compressedSha256: sha256Schema
});

const archivedSurfaceShardsSchema = z.strictObject({
  surfaceId: z.string().min(1),
  shards: z.array(archivedShardEntrySchema).min(1).max(256)
});

const archivedCoverageEntrySchema = z.strictObject({
  hash: sha256Schema,
  manifest: assetEntrySchema,
  sparse: assetEntrySchema,
  tiles: assetEntrySchema
});

const archivedTerrainEntrySchema = z.strictObject({
  surfaceId: z.string().min(1),
  terrainHash: sha256Schema,
  manifest: assetEntrySchema,
  elevationM: z.array(assetEntrySchema).min(1).max(32),
  valid: z.array(assetEntrySchema).min(1).max(32)
});

const gridArchiveManifestSchema = z.strictObject({
  version: z.literal(1),
  environment: environmentSchema,
  model: modelIdSchema,
  buildId: buildIdSchema,
  cycle: z.string().datetime(),
  forcingCycle: z.string().datetime().optional(),
  archivedAt: z.string().datetime(),
  manifest: assetEntrySchema,
  provenance: assetEntrySchema,
  frameProvenance: z.array(z.strictObject({
    frame: z.string().min(1),
    entry: assetEntrySchema
  })),
  coverage: z.array(archivedCoverageEntrySchema).min(1).max(2),
  terrain: z.array(archivedTerrainEntrySchema).max(2),
  surfaces: z.array(archivedSurfaceShardsSchema).min(1).max(2)
});

type GridArchiveManifest = z.infer<typeof gridArchiveManifestSchema>;

function assertGridIdentity(environment: Environment, model: ModelId, buildId: string): void {
  environmentSchema.parse(environment);
  modelIdSchema.parse(model);
  buildIdSchema.parse(buildId);
}

/** Lossless byte-plane transposition across 5-byte cells (Float32 LE + Uint8 status) for Zstd compression. */
export function planarTransposeCells(raw: Uint8Array): Uint8Array {
  if (raw.byteLength % CELL_BYTES !== 0) {
    throw new RangeError(`Raw shard length ${raw.byteLength} is not a multiple of CELL_BYTES (${CELL_BYTES})`);
  }
  const nCells = raw.byteLength / CELL_BYTES;
  const out = new Uint8Array(raw.byteLength);
  for (let i = 0; i < nCells; i++) {
    const base = i * CELL_BYTES;
    out[i] = raw[base]!;
    out[nCells + i] = raw[base + 1]!;
    out[nCells * 2 + i] = raw[base + 2]!;
    out[nCells * 3 + i] = raw[base + 3]!;
    out[nCells * 4 + i] = raw[base + 4]!;
  }
  return out;
}

/** Exact inverse of planarTransposeCells. */
export function planarUntransposeCells(planar: Uint8Array): Uint8Array {
  if (planar.byteLength % CELL_BYTES !== 0) {
    throw new RangeError(`Planar shard length ${planar.byteLength} is not a multiple of CELL_BYTES (${CELL_BYTES})`);
  }
  const nCells = planar.byteLength / CELL_BYTES;
  const out = new Uint8Array(planar.byteLength);
  for (let i = 0; i < nCells; i++) {
    const base = i * CELL_BYTES;
    out[base] = planar[i]!;
    out[base + 1] = planar[nCells + i]!;
    out[base + 2] = planar[nCells * 2 + i]!;
    out[base + 3] = planar[nCells * 3 + i]!;
    out[base + 4] = planar[nCells * 4 + i]!;
  }
  return out;
}

export function gridArchiveKey(environment: Environment, model: ModelId, buildId: string): string {
  assertGridIdentity(environment, model, buildId);
  return `grids/v1/${environment}/${model}/${buildId}/grid-archive.json`;
}

interface ArchiveBuildGridOptions {
  readonly liveStore: ArchiveReadStore;
  readonly archiveStore: ArchiveWriteStore;
  readonly environment: Environment;
  readonly model: ModelId;
  readonly buildId: string;
  readonly now?: () => Date;
  readonly signal?: AbortSignal;
}

/** Archive a standalone regional full-grid build with planar-transposed Zstd shards, provenance, coverage, and terrain. */
export async function archiveBuildGrid(options: ArchiveBuildGridOptions): Promise<GridArchiveManifest> {
  const { liveStore, archiveStore, environment, model, buildId, now = () => new Date(), signal } = options;
  signal?.throwIfAborted();
  assertGridIdentity(environment, model, buildId);

  const manifestLiveKey = `builds/${model}/${buildId}/manifest.json`;
  const liveManifestObj = await liveStore.get(manifestLiveKey, undefined, MAX_MANIFEST_BYTES, signal);
  if (!liveManifestObj) throw new Error(`Live build manifest not found: ${manifestLiveKey}`);
  const manifestSha = sha256Hex(liveManifestObj.bytes);
  const manifest = manifestV5Schema.parse(parseBoundedJson(liveManifestObj.bytes, MAX_MANIFEST_JSON_TOKENS));
  if (manifest.model !== model || manifest.buildId !== buildId) {
    throw new Error(`Manifest identity mismatch: expected ${model}/${buildId}, got ${manifest.model}/${manifest.buildId}`);
  }

  const prefix = `grids/v1/${environment}/${model}/${buildId}`;
  const archivedManifestKey = `${prefix}/manifest.json`;
  const indexKey = gridArchiveKey(environment, model, buildId);
  const existing = await archiveStore.get(indexKey, undefined, MAX_MANIFEST_BYTES, signal);
  if (existing) {
    const parsed = gridArchiveManifestSchema.parse(parseBoundedJson(existing.bytes, MAX_MANIFEST_JSON_TOKENS));
    if (
      parsed.environment !== environment
      || parsed.model !== model
      || parsed.buildId !== buildId
      || parsed.manifest.key !== archivedManifestKey
      || parsed.manifest.sha256 !== manifestSha
    ) {
      throw new Error(`Existing grid archive manifest mismatch at ${indexKey}`);
    }
    return parsed;
  }

  const committedKeys: string[] = [];

  // 1. Archive verbatim build manifest.
  const archivedManifestRes = await putImmutableVerified(archiveStore, archivedManifestKey, liveManifestObj.bytes, 'application/json', signal);
  committedKeys.push(archivedManifestKey);

  // 2. Verify and archive provenance index + per-frame provenance.
  const provRef = getProvenanceReference(manifest);
  const provObj = await liveStore.get(provRef.key, undefined, MAX_PROVENANCE_BYTES, signal);
  if (!provObj || sha256Hex(provObj.bytes) !== provRef.sha256) {
    throw new Error(`Provenance index missing or hash mismatch: ${provRef.key}`);
  }
  const prov = parseProvenance(parseBoundedJson(provObj.bytes, MAX_PROVENANCE_JSON_TOKENS), manifest);
  const archivedProvKey = `${prefix}/provenance.json`;
  const archivedProvRes = await putImmutableVerified(archiveStore, archivedProvKey, provObj.bytes, 'application/json', signal);
  committedKeys.push(archivedProvKey);

  const frameProvenance: GridArchiveManifest['frameProvenance'][number][] = [];
  for (let i = 0; i < prov.frames.length; i++) {
    const ref = prov.frames[i]!;
    const frameObj = await liveStore.get(ref.key, undefined, Math.min(ref.bytes, MAX_PROVENANCE_BYTES), signal);
    if (!frameObj || frameObj.bytes.byteLength !== ref.bytes || sha256Hex(frameObj.bytes) !== ref.sha256) {
      throw new Error(`Frame provenance missing or hash mismatch: ${ref.key}`);
    }
    parseFrameProvenance(parseBoundedJson(frameObj.bytes, MAX_PROVENANCE_JSON_TOKENS), manifest, manifest.frames[i]!);
    const archivedFrameKey = `${prefix}/provenance/${ref.frame}.json`;
    const frameRes = await putImmutableVerified(archiveStore, archivedFrameKey, frameObj.bytes, 'application/json', signal);
    committedKeys.push(archivedFrameKey);
    frameProvenance.push({ frame: ref.frame, entry: { key: archivedFrameKey, bytes: frameRes.bytes, sha256: frameRes.sha256 } });
  }

  // 3. Archive content-addressed coverage assets (deduplicated by coverage hash), validating binding per surface.
  const decodedCoverageCache = new Map<string, { desc: z.infer<typeof sparseCoverageDescriptorSchema>; blockIds: Uint32Array }>();
  const archivedCoverage: GridArchiveManifest['coverage'][number][] = [];
  const archivedTerrain: GridArchiveManifest['terrain'][number][] = [];
  const archivedSurfaces: GridArchiveManifest['surfaces'][number][] = [];

  for (const surface of manifest.surfaces) {
    const covHash = surface.coverage.hash;
    let cachedCov = decodedCoverageCache.get(covHash);
    if (!cachedCov) {
      const covDescObj = await liveStore.get(surface.coverage.maskKey, undefined, MAX_COVERAGE_DESCRIPTOR_BYTES, signal);
      if (!covDescObj || sha256Hex(covDescObj.bytes) !== covHash) {
        throw new Error(`Coverage descriptor missing or hash mismatch: ${surface.coverage.maskKey}`);
      }
      const covDesc = sparseCoverageDescriptorSchema.parse(parseBoundedJson(covDescObj.bytes));
      if (covDesc.files.sparse.bytes > MAX_SPARSE_COVERAGE_BYTES) {
        throw new Error(`Coverage sparse binary exceeds size budget: ${covDesc.files.sparse.bytes}`);
      }
      const liveCovPrefix = `coverage/${covHash}`;
      const [sparseObj, tilesObj] = await Promise.all([
        liveStore.get(`${liveCovPrefix}/sparse.bin`, undefined, covDesc.files.sparse.bytes, signal),
        liveStore.get(`${liveCovPrefix}/tiles.bin`, undefined, covDesc.files.tiles.bytes, signal)
      ]);
      if (!sparseObj || sparseObj.bytes.byteLength !== covDesc.files.sparse.bytes || sha256Hex(sparseObj.bytes) !== covDesc.files.sparse.sha256) {
        throw new Error(`Coverage sparse binary missing or corrupt: ${liveCovPrefix}/sparse.bin`);
      }
      if (!tilesObj || tilesObj.bytes.byteLength !== covDesc.files.tiles.bytes || sha256Hex(tilesObj.bytes) !== covDesc.files.tiles.sha256) {
        throw new Error(`Coverage tiles binary missing or corrupt: ${liveCovPrefix}/tiles.bin`);
      }
      const coverage = decodeSparseCoverage(sparseObj.bytes, covDesc.gridHash);
      cachedCov = { desc: covDesc, blockIds: coverage.blockIds };
      decodedCoverageCache.set(covHash, cachedCov);

      const covPrefix = `assets/coverage/${covHash}`;
      const [cMan, cSparse, cTiles] = await Promise.all([
        putImmutableVerified(archiveStore, `${covPrefix}/manifest.json`, covDescObj.bytes, 'application/json', signal),
        putImmutableVerified(archiveStore, `${covPrefix}/sparse.bin`, sparseObj.bytes, 'application/octet-stream', signal),
        putImmutableVerified(archiveStore, `${covPrefix}/tiles.bin`, tilesObj.bytes, 'application/octet-stream', signal)
      ]);
      committedKeys.push(`${covPrefix}/manifest.json`, `${covPrefix}/sparse.bin`, `${covPrefix}/tiles.bin`);
      archivedCoverage.push({
        hash: covHash,
        manifest: { key: `${covPrefix}/manifest.json`, bytes: cMan.bytes, sha256: cMan.sha256 },
        sparse: { key: `${covPrefix}/sparse.bin`, bytes: cSparse.bytes, sha256: cSparse.sha256 },
        tiles: { key: `${covPrefix}/tiles.bin`, bytes: cTiles.bytes, sha256: cTiles.sha256 }
      });
    }

    if (cachedCov.desc.gridHash !== surface.gridHash || !sameGrid(cachedCov.desc.grid, surface.grid)) {
      throw new Error(`Coverage descriptor grid mismatch for surface ${surface.id}`);
    }
    assertSampleLayoutBindingV5(surface, {
      grid: cachedCov.desc.grid,
      gridHash: cachedCov.desc.gridHash,
      coverageHash: covHash,
      blockIds: cachedCov.blockIds
    });

    // 4. Archive content-addressed prepared terrain assets when present on fine surface.
    if (surface.terrain) {
      const liveTerrainMatch = /^terrain\/prepared\/([a-f0-9]{64})\/manifest\.json$/.exec(surface.terrain.key);
      if (!liveTerrainMatch) {
        throw new Error(`Invalid prepared terrain manifest key: ${surface.terrain.key}`);
      }
      const liveTerrainPrefix = `terrain/prepared/${liveTerrainMatch[1]}`;
      const terrainManObj = await liveStore.get(surface.terrain.key, undefined, MAX_COVERAGE_DESCRIPTOR_BYTES, signal);
      if (!terrainManObj || sha256Hex(terrainManObj.bytes) !== surface.terrain.sha256) {
        throw new Error(`Prepared terrain manifest missing or hash mismatch: ${surface.terrain.key}`);
      }
      const terrainDesc = preparedTerrainManifestSchema.parse(parseBoundedJson(terrainManObj.bytes));
      if (
        terrainDesc.dataId !== surface.terrain.dataId
        || terrainDesc.gridHash !== surface.gridHash
        || terrainDesc.coverageHash !== surface.coverage.hash
      ) {
        throw new Error(`Prepared terrain identity mismatch for surface ${surface.id}`);
      }
      const totalElevBytes = terrainDesc.files.elevationM.reduce((sum, item) => sum + item.bytes, 0);
      const totalValidBytes = terrainDesc.files.valid.reduce((sum, item) => sum + item.bytes, 0);
      if (totalElevBytes !== terrainDesc.cells * 4 || totalValidBytes !== terrainDesc.cells) {
        throw new Error(`Prepared terrain chunk byte total mismatch for surface ${surface.id}`);
      }

      const terrainPrefix = `assets/terrain/${surface.terrain.sha256}`;
      const tManRes = await putImmutableVerified(archiveStore, `${terrainPrefix}/manifest.json`, terrainManObj.bytes, 'application/json', signal);
      committedKeys.push(`${terrainPrefix}/manifest.json`);

      const elevEntries: GridArchiveManifest['terrain'][number]['elevationM'] = [];
      for (let i = 0; i < terrainDesc.files.elevationM.length; i++) {
        const asset = terrainDesc.files.elevationM[i]!;
        const expectedLiveKey = `${liveTerrainPrefix}/elevation-${i}.f32`;
        if (asset.key !== expectedLiveKey) {
          throw new Error(`Prepared terrain elevation key outside prefix: ${asset.key}`);
        }
        const obj = await liveStore.get(asset.key, undefined, asset.bytes, signal);
        if (!obj || obj.bytes.byteLength !== asset.bytes || sha256Hex(obj.bytes) !== asset.sha256) {
          throw new Error(`Prepared terrain elevation chunk missing or corrupt: ${asset.key}`);
        }
        const destKey = `${terrainPrefix}/elevation-${i}.f32`;
        const res = await putImmutableVerified(archiveStore, destKey, obj.bytes, 'application/octet-stream', signal);
        committedKeys.push(destKey);
        elevEntries.push({ key: destKey, bytes: res.bytes, sha256: res.sha256 });
      }

      const validEntries: GridArchiveManifest['terrain'][number]['valid'] = [];
      for (let i = 0; i < terrainDesc.files.valid.length; i++) {
        const asset = terrainDesc.files.valid[i]!;
        const expectedLiveKey = `${liveTerrainPrefix}/valid-${i}.u8`;
        if (asset.key !== expectedLiveKey) {
          throw new Error(`Prepared terrain valid key outside prefix: ${asset.key}`);
        }
        const obj = await liveStore.get(asset.key, undefined, asset.bytes, signal);
        if (!obj || obj.bytes.byteLength !== asset.bytes || sha256Hex(obj.bytes) !== asset.sha256) {
          throw new Error(`Prepared terrain valid mask chunk missing or corrupt: ${asset.key}`);
        }
        const destKey = `${terrainPrefix}/valid-${i}.u8`;
        const res = await putImmutableVerified(archiveStore, destKey, obj.bytes, 'application/octet-stream', signal);
        committedKeys.push(destKey);
        validEntries.push({ key: destKey, bytes: res.bytes, sha256: res.sha256 });
      }

      archivedTerrain.push({
        surfaceId: surface.id,
        terrainHash: surface.terrain.sha256,
        manifest: { key: `${terrainPrefix}/manifest.json`, bytes: tManRes.bytes, sha256: tManRes.sha256 },
        elevationM: elevEntries,
        valid: validEntries
      });
    }

    // 5. Archive every sample shard using lossless planar byte-plane transposition + Zstd.
    const surfaceShards: GridArchiveManifest['surfaces'][number]['shards'][number][] = [];
    for (const shard of surface.samples.shards) {
      const shardObj = await liveStore.get(shard.key, undefined, shard.bytes, signal);
      if (!shardObj || shardObj.bytes.byteLength !== shard.bytes || sha256Hex(shardObj.bytes) !== shard.sha256) {
        throw new Error(`Sample shard missing or hash mismatch: ${shard.key}`);
      }
      const planar = planarTransposeCells(shardObj.bytes);
      const compressed = new Uint8Array(zstdCompressSync(planar));
      const destKey = `${prefix}/shards/${surface.id}/g${shard.group}-b${shard.blockShard}.planar.zst`;
      const res = await putImmutableVerified(archiveStore, destKey, compressed, 'application/zstd', signal);
      committedKeys.push(destKey);
      surfaceShards.push({
        group: shard.group,
        firstFrame: shard.firstFrame,
        frameCount: shard.frameCount,
        blockShard: shard.blockShard,
        archiveKey: destKey,
        rawBytes: shard.bytes,
        rawSha256: shard.sha256,
        compressedBytes: res.bytes,
        compressedSha256: res.sha256
      });
    }
    archivedSurfaces.push({ surfaceId: surface.id, shards: surfaceShards });
  }

  // Verify every sibling object exists in bounded batches before committing grid-archive.json last.
  for (let i = 0; i < committedKeys.length; i += HEAD_CONCURRENCY) {
    const batch = committedKeys.slice(i, i + HEAD_CONCURRENCY);
    const heads = await Promise.all(batch.map(key => archiveStore.head(key, signal)));
    for (let j = 0; j < heads.length; j++) {
      if (!heads[j]) throw new Error(`Archived grid sibling missing prior to manifest commit: ${batch[j]}`);
    }
  }

  const forcingCycle = isForcingCycle(manifest.source.forcingCycle, manifest.cycle) ? manifest.source.forcingCycle : undefined;
  const gridManifest: GridArchiveManifest = gridArchiveManifestSchema.parse({
    version: 1,
    environment,
    model,
    buildId,
    cycle: manifest.cycle,
    ...(forcingCycle ? { forcingCycle } : {}),
    archivedAt: now().toISOString(),
    manifest: { key: archivedManifestKey, bytes: archivedManifestRes.bytes, sha256: archivedManifestRes.sha256 },
    provenance: { key: archivedProvKey, bytes: archivedProvRes.bytes, sha256: archivedProvRes.sha256 },
    frameProvenance,
    coverage: archivedCoverage,
    terrain: archivedTerrain,
    surfaces: archivedSurfaces
  });

  const indexBytes = encodeBoundedJson(gridManifest, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS);
  const stripArchivedAt = ({ archivedAt: _a, ...rest }: GridArchiveManifest) => rest;
  const expectedGridCore = JSON.stringify(stripArchivedAt(gridManifest));
  const indexRes = await putImmutableVerified(
    archiveStore,
    indexKey,
    indexBytes,
    'application/json',
    signal,
    { archived_at: gridManifest.archivedAt },
    existingBytes => {
      try {
        const parsed = gridArchiveManifestSchema.parse(parseBoundedJson(existingBytes, MAX_MANIFEST_JSON_TOKENS));
        return JSON.stringify(stripArchivedAt(parsed)) === expectedGridCore;
      } catch {
        return false;
      }
    }
  );
  return indexRes.existingBytes
    ? gridArchiveManifestSchema.parse(parseBoundedJson(indexRes.existingBytes, MAX_MANIFEST_JSON_TOKENS))
    : gridManifest;
}

interface RestoreGridSampleOptions {
  readonly archiveStore: ArchiveReadStore;
  readonly environment: Environment;
  readonly model: ModelId;
  readonly buildId: string;
  readonly lat: number;
  readonly lon: number;
  readonly frameIds?: readonly string[];
  readonly layers?: readonly LayerId[];
  readonly signal?: AbortSignal;
}

interface RestoredLayerSample {
  readonly value: number | null;
  readonly status: string;
  readonly support: number;
  readonly interpolated: boolean;
  readonly surfaceId: string;
}

interface RestoreGridSampleResult {
  readonly model: string;
  readonly buildId: string;
  readonly cycle: string;
  readonly forcingCycle: string | null;
  readonly lat: number;
  readonly lon: number;
  readonly frames: Readonly<Record<string, Readonly<Record<string, RestoredLayerSample>>>>;
}

/** Clean-room standalone restore reader: samples any arbitrary coordinate using only the archive store. */
export async function restoreGridSample(options: RestoreGridSampleOptions): Promise<RestoreGridSampleResult> {
  const { archiveStore, environment, model, buildId, lat, lon, frameIds, layers, signal } = options;
  signal?.throwIfAborted();
  assertGridIdentity(environment, model, buildId);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
    throw new RangeError(`Invalid restore coordinates: (${lat}, ${lon})`);
  }

  const prefix = `grids/v1/${environment}/${model}/${buildId}`;
  const indexKey = gridArchiveKey(environment, model, buildId);
  const indexObj = await archiveStore.get(indexKey, undefined, MAX_MANIFEST_BYTES, signal);
  if (!indexObj) throw new Error(`Grid archive manifest not found: ${indexKey}`);
  const gridIndex = gridArchiveManifestSchema.parse(parseBoundedJson(indexObj.bytes, MAX_MANIFEST_JSON_TOKENS));
  if (gridIndex.environment !== environment || gridIndex.model !== model || gridIndex.buildId !== buildId) {
    throw new Error(`Grid archive manifest identity mismatch at ${indexKey}`);
  }
  if (gridIndex.manifest.key !== `${prefix}/manifest.json` || gridIndex.manifest.bytes > MAX_MANIFEST_BYTES) {
    throw new Error(`Invalid archived manifest reference: ${gridIndex.manifest.key}`);
  }

  const manifestObj = await archiveStore.get(gridIndex.manifest.key, undefined, gridIndex.manifest.bytes, signal);
  if (!manifestObj || manifestObj.bytes.byteLength !== gridIndex.manifest.bytes || sha256Hex(manifestObj.bytes) !== gridIndex.manifest.sha256) {
    throw new Error(`Archived build manifest missing or corrupt: ${gridIndex.manifest.key}`);
  }
  const manifest: ManifestV5 = manifestV5Schema.parse(parseBoundedJson(manifestObj.bytes, MAX_MANIFEST_JSON_TOKENS));
  if (manifest.model !== model || manifest.buildId !== buildId || manifest.cycle !== gridIndex.cycle) {
    throw new Error(`Archived build manifest identity mismatch: ${manifest.model}/${manifest.buildId}`);
  }

  const selectedFrames = frameIds && frameIds.length > 0
    ? frameIds.map(id => {
        const idx = manifest.frames.findIndex(f => f.id === id);
        if (idx < 0) throw new Error(`Frame not found in archived manifest: ${id}`);
        return { frame: manifest.frames[idx]!, index: idx };
      })
    : manifest.frames.map((frame, index) => ({ frame, index }));

  const selectedLayers = new Set<LayerId>(layers && layers.length > 0 ? layers : manifest.layers);
  const resultFrames: Record<string, Record<string, RestoredLayerSample>> = {};
  for (const { frame } of selectedFrames) resultFrames[frame.id] = {};

  const shardCache = new Map<string, Uint8Array>();

  for (const surface of manifest.surfaces) {
    const surfaceLayers = surface.layers.filter(l => selectedLayers.has(l));
    if (surfaceLayers.length === 0) continue;

    const covHash = surface.coverage.hash;
    const covEntry = gridIndex.coverage.find(c => c.hash === covHash);
    if (!covEntry) throw new Error(`Archived coverage entry missing for hash ${covHash}`);
    const expectedCovPrefix = `assets/coverage/${covHash}`;
    if (
      covEntry.manifest.key !== `${expectedCovPrefix}/manifest.json`
      || covEntry.sparse.key !== `${expectedCovPrefix}/sparse.bin`
      || covEntry.manifest.sha256 !== covHash
      || covEntry.manifest.bytes > MAX_COVERAGE_DESCRIPTOR_BYTES
      || covEntry.sparse.bytes > MAX_SPARSE_COVERAGE_BYTES
    ) {
      throw new Error(`Archived coverage entry invalid or out of prefix for ${covHash}`);
    }

    const [covManObj, sparseObj] = await Promise.all([
      archiveStore.get(covEntry.manifest.key, undefined, covEntry.manifest.bytes, signal),
      archiveStore.get(covEntry.sparse.key, undefined, covEntry.sparse.bytes, signal)
    ]);
    if (!covManObj || covManObj.bytes.byteLength !== covEntry.manifest.bytes || sha256Hex(covManObj.bytes) !== covHash) {
      throw new Error(`Archived coverage manifest missing or corrupt: ${covEntry.manifest.key}`);
    }
    const covDesc = sparseCoverageDescriptorSchema.parse(parseBoundedJson(covManObj.bytes));
    if (
      covDesc.gridHash !== surface.gridHash
      || !sameGrid(covDesc.grid, surface.grid)
      || covEntry.sparse.bytes !== covDesc.files.sparse.bytes
      || covEntry.sparse.sha256 !== covDesc.files.sparse.sha256
    ) {
      throw new Error(`Archived coverage descriptor mismatch for surface ${surface.id}`);
    }
    if (!sparseObj || sparseObj.bytes.byteLength !== covDesc.files.sparse.bytes || sha256Hex(sparseObj.bytes) !== covDesc.files.sparse.sha256) {
      throw new Error(`Archived coverage sparse binary missing or corrupt: ${covEntry.sparse.key}`);
    }
    const coverage = decodeSparseCoverage(sparseObj.bytes, surface.gridHash);
    assertSampleLayoutBindingV5(surface, {
      grid: covDesc.grid,
      gridHash: covDesc.gridHash,
      coverageHash: covHash,
      blockIds: coverage.blockIds
    });

    const mask: SparseCoverageMask = { grid: surface.grid, bounds: covDesc.bounds, coverage, tiles: new Uint8Array(0), maxZoom: covDesc.maxZoom };
    const covered = samplingCovered(mask, lat, lon);
    const plan = covered ? planSample(surface.grid, lat, lon) : null;

    const surfaceArchive = gridIndex.surfaces.find(s => s.surfaceId === surface.id);
    if (!surfaceArchive) throw new Error(`Archived surface shards missing for ${surface.id}`);

    const groups = new Map<number, { firstFrame: number; frameCount: number; shards: typeof surface.samples.shards[number][] }>();
    for (const shard of surface.samples.shards) {
      const existing = groups.get(shard.group);
      if (existing) existing.shards.push(shard);
      else groups.set(shard.group, { firstFrame: shard.firstFrame, frameCount: shard.frameCount, shards: [shard] });
    }

    for (const { frame, index: frameIdx } of selectedFrames) {
      let matchingGroup: { groupId: number; firstFrame: number; frameCount: number; shards: typeof surface.samples.shards[number][] } | undefined;
      for (const [groupId, group] of groups) {
        if (frameIdx >= group.firstFrame && frameIdx < group.firstFrame + group.frameCount) {
          matchingGroup = { groupId, ...group };
          break;
        }
      }
      if (!matchingGroup || !plan) {
        for (const layer of surfaceLayers) {
          resultFrames[frame.id]![layer] = {
            value: null,
            status: !matchingGroup ? 'unavailable' : 'outside-domain',
            support: 0,
            interpolated: false,
            surfaceId: surface.id
          };
        }
        continue;
      }

      const channelCount = matchingGroup.frameCount * surface.layers.length;
      const layout = prepareShardedSamplePackLayout(surface.grid, coverage.blockIds, channelCount, SAMPLE_SHARD_TARGET_BYTES, CELL_BYTES);
      const localFrame = frameIdx - matchingGroup.firstFrame;
      const channels = surfaceLayers.map(layer => localFrame * surface.layers.length + surface.layers.indexOf(layer));
      const packed = planShardedPackedSample(layout, plan, channels, matchingGroup.shards);
      const liveShard = matchingGroup.shards[packed.shard]!;
      const archivedShard = surfaceArchive.shards.find(
        s => s.group === liveShard.group && s.blockShard === liveShard.blockShard
      );
      const expectedShardKey = `${prefix}/shards/${surface.id}/g${liveShard.group}-b${liveShard.blockShard}.planar.zst`;
      if (
        !archivedShard
        || archivedShard.archiveKey !== expectedShardKey
        || archivedShard.rawBytes !== liveShard.bytes
        || archivedShard.rawSha256 !== liveShard.sha256
        || archivedShard.firstFrame !== liveShard.firstFrame
        || archivedShard.frameCount !== liveShard.frameCount
        || archivedShard.compressedBytes > liveShard.bytes + MAX_ZSTD_FRAME_OVERHEAD_BYTES
      ) {
        throw new Error(`Archived shard metadata mismatch for ${surface.id} g${liveShard.group}-b${liveShard.blockShard}`);
      }

      let rawShard = shardCache.get(archivedShard.archiveKey);
      if (!rawShard) {
        const compObj = await archiveStore.get(archivedShard.archiveKey, undefined, archivedShard.compressedBytes, signal);
        if (!compObj || compObj.bytes.byteLength !== archivedShard.compressedBytes || sha256Hex(compObj.bytes) !== archivedShard.compressedSha256) {
          throw new Error(`Archived planar shard missing or corrupt: ${archivedShard.archiveKey}`);
        }
        const planar = new Uint8Array(zstdDecompressSync(compObj.bytes, { maxOutputLength: liveShard.bytes }));
        if (planar.byteLength !== liveShard.bytes) {
          throw new Error(`Restored planar shard byte length mismatch: ${archivedShard.archiveKey}`);
        }
        rawShard = planarUntransposeCells(planar);
        if (sha256Hex(rawShard) !== liveShard.sha256) {
          throw new Error(`Restored raw shard hash mismatch: ${archivedShard.archiveKey}`);
        }
        shardCache.set(archivedShard.archiveKey, rawShard);
      }

      if (packed.byteRange.offset < 0 || packed.byteRange.length <= 0 || packed.byteRange.offset + packed.byteRange.length > rawShard.byteLength) {
        throw new RangeError(`Sample byte range exceeds restored shard bounds: ${archivedShard.archiveKey}`);
      }
      const rangeBytes = rawShard.subarray(packed.byteRange.offset, packed.byteRange.offset + packed.byteRange.length);
      for (const layer of surfaceLayers) {
        const channel = localFrame * surface.layers.length + surface.layers.indexOf(layer);
        const sample = sampleCells(plan, packedCellsFromRange(packed, rangeBytes, channel), publishedReduction(layer, manifest.descriptors.layers[layer]));
        resultFrames[frame.id]![layer] = {
          value: sample.value,
          status: sampleStatusName(sample.status, layer),
          support: sample.support,
          interpolated: sample.interpolated,
          surfaceId: surface.id
        };
      }
    }
  }

  return {
    model: manifest.model,
    buildId: manifest.buildId,
    cycle: manifest.cycle,
    forcingCycle: gridIndex.forcingCycle ?? null,
    lat,
    lon,
    frames: resultFrames
  };
}
