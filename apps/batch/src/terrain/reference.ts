import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import * as z from 'zod';
import { canonicalGridJson, gridSchema, sameGrid, type SparseCoverage, type WholeDomainGrid } from '@av/contracts';
import { terrainReference, type TerrainReference } from '@av/forecast';
import { STAR_RATING_PARAMETERS as P } from '@av/soaring';
import { writeImmutable } from '../immutable-upload.js';
import { localPath, readLocalFile, sha256 } from '../local-file.js';
import type { ObjectStorage } from '../storage.js';
import { ASSET_MAX_BYTES, encodeJson, parseJson, terrainAssetSchema, type TerrainAsset, type TerrainStorage } from './contract.js';
import { readSparsePreparedTerrain, sparseTerrainRefSchema, type SparseTerrainRef } from './sparse.js';
import { TERRAIN_CHECKPOINT_CELLS as WINDOW_POINTS } from './checkpoint.js';

const TERRAIN_REFERENCE_METHOD = 'full-disc-exact-v1';
const TERRAIN_REFERENCE_DESCRIPTOR_MAX_BYTES = 16 * 1024;
const TERRAIN_REFERENCE_CELL_BYTES = 2 * Float32Array.BYTES_PER_ELEMENT;
const MAX_TERRAIN_REFERENCE_BYTES = 256 * 1024 * 1024;
const CHUNK_CELLS = ASSET_MAX_BYTES / Float32Array.BYTES_PER_ELEMENT;

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const refKey = z.string().regex(/^terrain\/prepared\/reference\/[a-f0-9]{64}\/manifest\.json$/);
export const terrainReferenceRefSchema = terrainAssetSchema.extend({
  key: refKey,
  bytes: z.number().int().positive().max(TERRAIN_REFERENCE_DESCRIPTOR_MAX_BYTES),
  arrayBytes: z.number().int().positive().max(MAX_TERRAIN_REFERENCE_BYTES)
}).strict();
export type TerrainReferenceRef = z.infer<typeof terrainReferenceRefSchema>;

const REFERENCE_PARAMETERS = Object.freeze({
  radiusM: P.terrainReferenceRadiusM,
  spacings: P.terrainReferenceSpacings,
  highPercentile: P.terrainReferenceHighPercentile,
  lowPercentile: P.terrainReferenceLowPercentile,
  minimumShare: P.terrainReferenceMinimumShare
});

const referenceDescriptorSchema = z.strictObject({
  version: z.literal(1),
  method: z.literal(TERRAIN_REFERENCE_METHOD),
  parameters: z.strictObject({
    radiusM: z.literal(REFERENCE_PARAMETERS.radiusM),
    spacings: z.literal(REFERENCE_PARAMETERS.spacings),
    highPercentile: z.literal(REFERENCE_PARAMETERS.highPercentile),
    lowPercentile: z.literal(REFERENCE_PARAMETERS.lowPercentile),
    minimumShare: z.literal(REFERENCE_PARAMETERS.minimumShare)
  }),
  k: z.number().int().positive().max(64),
  nativeGrid: gridSchema,
  nativeGridHash: digest,
  fineGridHash: digest,
  terrainKey: sparseTerrainRefSchema.shape.key,
  terrainSha256: digest,
  activeHash: digest,
  cells: z.number().int().positive().max(Math.floor(MAX_TERRAIN_REFERENCE_BYTES / TERRAIN_REFERENCE_CELL_BYTES)),
  files: z.strictObject({
    ridgeM: z.array(terrainAssetSchema).min(1).max(32),
    floorM: z.array(terrainAssetSchema).min(1).max(32)
  })
}).superRefine((value, ctx) => {
  const expectedGridHash = sha256(canonicalGridJson(value.nativeGrid));
  const expectedCells = value.nativeGrid.width * value.nativeGrid.height;
  const count = Math.ceil(value.cells / CHUNK_CELLS);
  if (value.nativeGridHash !== expectedGridHash || value.cells !== expectedCells
      || value.files.ridgeM.length !== count || value.files.floorM.length !== count) {
    ctx.addIssue({ code: 'custom', message: 'Invalid terrain reference identity or chunks' });
    return;
  }
  const prefix = referencePrefix({
    k: value.k,
    nativeGridHash: value.nativeGridHash,
    fineGridHash: value.fineGridHash,
    terrainKey: value.terrainKey,
    terrainSha256: value.terrainSha256,
    activeHash: value.activeHash
  });
  for (let i = 0; i < count; i++) {
    const cells = Math.min(CHUNK_CELLS, value.cells - i * CHUNK_CELLS);
    if (value.files.ridgeM[i]!.key !== `${prefix}/ridge-${i}.f32`
        || value.files.floorM[i]!.key !== `${prefix}/floor-${i}.f32`
        || value.files.ridgeM[i]!.bytes !== cells * Float32Array.BYTES_PER_ELEMENT
        || value.files.floorM[i]!.bytes !== cells * Float32Array.BYTES_PER_ELEMENT) {
      ctx.addIssue({ code: 'custom', message: 'Invalid terrain reference chunk layout' });
    }
  }
});

type TerrainReferenceDescriptor = z.infer<typeof referenceDescriptorSchema>;

interface TerrainReferenceTarget {
  plan: WholeDomainGrid;
  fineGridHash: string;
  terrain: SparseTerrainRef;
  activeIndices: Uint32Array;
}

function hashActiveIndices(indices: Uint32Array): string {
  const bytes = new Uint8Array(indices.length * Uint32Array.BYTES_PER_ELEMENT);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < indices.length; i++) view.setUint32(i * 4, indices[i]!, true);
  return sha256(bytes);
}

function referencePrefix(input: {
  k: number; nativeGridHash: string; fineGridHash: string; terrainKey: string; terrainSha256: string; activeHash: string;
}): string {
  return `terrain/prepared/reference/${sha256(encodeJson({
    version: 1,
    method: TERRAIN_REFERENCE_METHOD,
    parameters: REFERENCE_PARAMETERS,
    ...input
  }, TERRAIN_REFERENCE_DESCRIPTOR_MAX_BYTES))}`;
}

export function terrainReferenceIdentity(target: TerrainReferenceTarget) {
  const nativeGrid = gridSchema.parse(target.plan.native);
  const terrain = sparseTerrainRefSchema.parse(target.terrain);
  const nativeGridHash = sha256(canonicalGridJson(nativeGrid));
  const fineGridHash = digest.parse(target.fineGridHash);
  const activeHash = hashActiveIndices(target.activeIndices);
  const cells = nativeGrid.width * nativeGrid.height;
  const arrayBytes = cells * TERRAIN_REFERENCE_CELL_BYTES;
  const prefix = referencePrefix({
    k: target.plan.k,
    nativeGridHash,
    fineGridHash,
    terrainKey: terrain.key,
    terrainSha256: terrain.sha256,
    activeHash
  });
  return { nativeGrid, nativeGridHash, fineGridHash, terrain, activeHash, cells, arrayBytes, prefix, manifestKey: `${prefix}/manifest.json` };
}

function checkAsset(asset: TerrainAsset, bytes: Uint8Array): void {
  if (bytes.length !== asset.bytes || sha256(bytes) !== asset.sha256) {
    throw new Error(`Terrain reference asset integrity mismatch: ${asset.key}`);
  }
}

export function parseTerrainReferenceManifest(
  refInput: TerrainReferenceRef, manifestBytes: Uint8Array, target: TerrainReferenceTarget
): TerrainReferenceDescriptor {
  const expected = terrainReferenceIdentity(target);
  const ref = terrainReferenceRefSchema.parse(refInput);
  checkAsset(ref, manifestBytes);
  const descriptor = parseJson(manifestBytes, referenceDescriptorSchema, TERRAIN_REFERENCE_DESCRIPTOR_MAX_BYTES);
  if (!sameGrid(descriptor.nativeGrid, expected.nativeGrid)
      || descriptor.nativeGridHash !== expected.nativeGridHash
      || descriptor.fineGridHash !== expected.fineGridHash
      || descriptor.k !== target.plan.k
      || descriptor.terrainKey !== expected.terrain.key
      || descriptor.terrainSha256 !== expected.terrain.sha256
      || descriptor.activeHash !== expected.activeHash
      || descriptor.cells !== expected.cells
      || ref.arrayBytes !== expected.arrayBytes
      || ref.key !== expected.manifestKey) {
    throw new Error('Terrain reference identity mismatch');
  }
  return descriptor;
}

export async function validateTerrainReference(
  refInput: TerrainReferenceRef,
  read: (asset: TerrainAsset) => Promise<Uint8Array>,
  target: TerrainReferenceTarget,
  signal?: AbortSignal,
  options: { collect?: boolean } = {}
): Promise<{ descriptor: TerrainReferenceDescriptor; ridgeM?: Float32Array; floorM?: Float32Array }> {
  signal?.throwIfAborted();
  const ref = terrainReferenceRefSchema.parse(refInput);
  const manifest = await read(ref);
  signal?.throwIfAborted();
  const descriptor = parseTerrainReferenceManifest(ref, manifest, target);
  const ridgeM = options.collect ? new Float32Array(descriptor.cells) : undefined;
  const floorM = options.collect ? new Float32Array(descriptor.cells) : undefined;
  for (let i = 0; i < descriptor.files.ridgeM.length; i++) {
    signal?.throwIfAborted();
    const ridgeAsset = descriptor.files.ridgeM[i]!;
    const floorAsset = descriptor.files.floorM[i]!;
    const ridgeBytes = await read(ridgeAsset);
    checkAsset(ridgeAsset, ridgeBytes);
    const floorBytes = await read(floorAsset);
    checkAsset(floorAsset, floorBytes);
    const ridgeView = new DataView(ridgeBytes.buffer, ridgeBytes.byteOffset, ridgeBytes.byteLength);
    const floorView = new DataView(floorBytes.buffer, floorBytes.byteOffset, floorBytes.byteLength);
    const count = ridgeBytes.byteLength / Float32Array.BYTES_PER_ELEMENT;
    const start = i * CHUNK_CELLS;
    for (let j = 0; j < count; j++) {
      if (j % WINDOW_POINTS === 0) {
        signal?.throwIfAborted();
        if (j) await new Promise<void>(resolve => setImmediate(resolve));
        signal?.throwIfAborted();
      }
      const ridge = ridgeView.getFloat32(j * 4, true);
      const floor = floorView.getFloat32(j * 4, true);
      const ridgeNaN = Number.isNaN(ridge), floorNaN = Number.isNaN(floor);
      if (ridgeNaN !== floorNaN || (!ridgeNaN && (!Number.isFinite(ridge) || !Number.isFinite(floor) || floor > ridge))) {
        throw new Error('Invalid terrain reference cell');
      }
      if (ridgeM) ridgeM[start + j] = ridge;
      if (floorM) floorM[start + j] = floor;
    }
    await new Promise<void>(resolve => setImmediate(resolve));
    signal?.throwIfAborted();
  }
  return { descriptor, ridgeM, floorM };
}

function encodeFloat32Chunk(values: Float32Array, start: number, end: number): Uint8Array {
  const count = end - start;
  const bytes = new Uint8Array(count * Float32Array.BYTES_PER_ELEMENT);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < count; i++) view.setFloat32(i * 4, values[start + i]!, true);
  return bytes;
}

interface PrepareTerrainReferenceOptions extends TerrainReferenceTarget {
  storage: TerrainStorage;
  fineCoverage: SparseCoverage;
  fineCoverageDescriptor: Uint8Array;
  cacheOnly?: boolean;
  signal?: AbortSignal;
  /** Optional local fine terrain reader so callers with staged terrain avoid re-downloading from storage. */
  readFineTerrain?: () => Promise<{ elevationM: Float32Array; valid: Uint8Array }>;
}

/**
 * Prepare or validate the precomputed static `terrainReference` asset in storage.
 * When `cacheOnly` is true and the asset is absent from storage, returns `undefined` so forecast builds fall back
 * cleanly to inline `terrainReference()` until terrain preparation populates the cache.
 */
export async function prepareTerrainReference(options: PrepareTerrainReferenceOptions): Promise<TerrainReferenceRef | undefined> {
  options.signal?.throwIfAborted();
  const target = terrainReferenceIdentity(options);
  if (!target.cells || target.arrayBytes > MAX_TERRAIN_REFERENCE_BYTES) {
    throw new Error('Terrain reference array budget exceeded');
  }
  const existing = await options.storage.get(target.manifestKey, undefined, TERRAIN_REFERENCE_DESCRIPTOR_MAX_BYTES, options.signal);
  options.signal?.throwIfAborted();
  if (existing) {
    const ref = terrainReferenceRefSchema.parse({
      key: target.manifestKey,
      bytes: existing.bytes.length,
      sha256: sha256(existing.bytes),
      arrayBytes: target.arrayBytes
    });
    await validateTerrainReference(ref, async asset => {
      if (asset.key === target.manifestKey) return existing.bytes;
      const result = await options.storage.get(asset.key, undefined, asset.bytes, options.signal);
      if (!result) throw new Error(`Terrain reference asset missing: ${asset.key}`);
      return result.bytes;
    }, options, options.signal);
    return ref;
  }
  if (options.cacheOnly) return undefined;
  const fineTerrain = options.readFineTerrain
    ? await options.readFineTerrain()
    : await readSparsePreparedTerrain(
        target.terrain,
        async asset => {
          const result = await options.storage.get(asset.key, undefined, asset.bytes, options.signal);
          if (!result) throw new Error(`Sparse terrain asset missing: ${asset.key}`);
          return result.bytes;
        },
        options.plan.fine,
        options.fineCoverage,
        options.fineCoverageDescriptor,
        options.signal
      );
  const computed = terrainReference(options.plan, options.fineCoverage, fineTerrain.elevationM, fineTerrain.valid, options.activeIndices, options.signal);
  return writeTerrainReference({ storage: options.storage, target, plan: options.plan, reference: computed, signal: options.signal });
}

export async function writeTerrainReference(options: {
  storage: TerrainStorage;
  target: ReturnType<typeof terrainReferenceIdentity>;
  plan: WholeDomainGrid;
  reference: TerrainReference;
  signal?: AbortSignal;
}): Promise<TerrainReferenceRef> {
  const { storage, target, plan, reference, signal } = options;
  if (reference.ridgeM.length !== target.cells || reference.floorM.length !== target.cells || target.arrayBytes > MAX_TERRAIN_REFERENCE_BYTES) {
    throw new Error('Terrain reference array budget exceeded');
  }
  const files: { ridgeM: TerrainAsset[]; floorM: TerrainAsset[] } = { ridgeM: [], floorM: [] };
  for (let start = 0, i = 0; start < target.cells; start += CHUNK_CELLS, i++) {
    const end = Math.min(start + CHUNK_CELLS, target.cells);
    for (const [name, source, list] of [
      [`ridge-${i}.f32`, reference.ridgeM, files.ridgeM],
      [`floor-${i}.f32`, reference.floorM, files.floorM]
    ] as const) {
      signal?.throwIfAborted();
      const bytes = encodeFloat32Chunk(source, start, end);
      const asset = { key: `${target.prefix}/${name}`, bytes: bytes.length, sha256: sha256(bytes) };
      await writeImmutable(storage, asset.key, bytes, { contentType: 'application/octet-stream', signal });
      list.push(asset);
    }
  }
  const descriptor = referenceDescriptorSchema.parse({
    version: 1,
    method: TERRAIN_REFERENCE_METHOD,
    parameters: REFERENCE_PARAMETERS,
    k: plan.k,
    nativeGrid: target.nativeGrid,
    nativeGridHash: target.nativeGridHash,
    fineGridHash: target.fineGridHash,
    terrainKey: target.terrain.key,
    terrainSha256: target.terrain.sha256,
    activeHash: target.activeHash,
    cells: target.cells,
    files
  });
  const bytes = encodeJson(descriptor, TERRAIN_REFERENCE_DESCRIPTOR_MAX_BYTES);
  signal?.throwIfAborted();
  await writeImmutable(storage, target.manifestKey, bytes, { contentType: 'application/json', signal });
  signal?.throwIfAborted();
  return terrainReferenceRefSchema.parse({
    key: target.manifestKey,
    bytes: bytes.length,
    sha256: sha256(bytes),
    arrayBytes: target.arrayBytes
  });
}

export async function stageTerrainReference(options: TerrainReferenceTarget & {
  ref: TerrainReferenceRef;
  storage: Pick<ObjectStorage, 'get'>;
  out: string;
  signal?: AbortSignal;
}): Promise<void> {
  const pending: Array<{ key: string; path: string; temporary: string }> = [];
  try {
    await validateTerrainReference(options.ref, async asset => {
      const result = await options.storage.get(asset.key, undefined, asset.bytes, options.signal);
      if (!result) throw new Error(`Terrain reference asset missing: ${asset.key}`);
      const path = localPath(options.out, asset.key), temporary = `${path}.${randomUUID()}.tmp`;
      await mkdir(dirname(path), { recursive: true });
      pending.push({ key: asset.key, path, temporary });
      await writeFile(temporary, result.bytes, { flag: 'wx' });
      return result.bytes;
    }, options, options.signal);
    pending.sort((a, b) => Number(a.key === options.ref.key) - Number(b.key === options.ref.key));
    for (const item of pending) {
      options.signal?.throwIfAborted();
      await rename(item.temporary, item.path);
    }
  } finally {
    await Promise.all(pending.map(item => rm(item.temporary, { force: true })));
  }
}

export async function loadTerrainReference(options: TerrainReferenceTarget & {
  ref: TerrainReferenceRef;
  out: string;
  signal?: AbortSignal;
}): Promise<{ descriptor: TerrainReferenceDescriptor; ridgeM: Float32Array; floorM: Float32Array }> {
  const result = await validateTerrainReference(
    options.ref,
    asset => readLocalFile(localPath(options.out, asset.key), asset.bytes, asset.bytes, options.signal),
    options,
    options.signal,
    { collect: true }
  );
  return { descriptor: result.descriptor, ridgeM: result.ridgeM!, floorM: result.floorM! };
}
