import { DAY_MS, HOUR_MS, MINUTE_MS } from '@av/contracts/time';
import { stat } from 'node:fs/promises';
import { getProduct } from '@av/contracts/models';
import { assertSparseCoverageHalo, canonicalGridJson, sparseCoverageDescriptorSchema, decodeSparseCoverage, encodePagedSparseCoverage, sameGrid, sameObjectRef, coveragePrefix, encodeBoundedJson, MAX_COVERAGE_DESCRIPTOR_BYTES, MAX_COVERAGE_BITSET_BYTES, MAX_SPARSE_COVERAGE_BYTES, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS, MAX_POINTER_ACTIVATIONS, MAX_POINTER_BYTES, MAX_PROVENANCE_BYTES, MAX_PROVENANCE_JSON_TOKENS, parseBoundedJson, renderedFrames, renderedLayers, getProvenanceReference, manifestV5Schema, MAX_RETAINED_BUILDS, RETENTION_DAYS, modelIdSchema, storedModelPointerSchema, parseProvenance, parseFrameProvenance, assertSampleLayoutBindingV5, assertProfileLayoutBindingV5, type ManifestV5, type ModelId, type PointerActivation, type StoredModelPointer } from '@av/contracts';
import { WIND_INDEX_ENTRIES, WIND_ROOT_LIMIT, parseFrameLayout, type FrameLayout } from '@av/contracts/wind-data';
import type { ObjectStorage } from './storage.js';
import { assertTerrainManifestBinding, assertValidatedBuild, packedGroupLayout, packedGroups, validateBuild, validatedRemoteObjects, type ValidatedBuild } from './validate.js';
import { localPath, sha256, readLocalFile } from './local-file.js';
import { BUILD_BUDGETS, isForecastPlanDeadline, MAX_BUILD_LIFETIME_MS } from './capacity.js';
import { loadCoverage, readSparseCoverage } from './coverage.js';
import { PREPARED_DESCRIPTOR_MAX_BYTES, PREPARED_TERRAIN_CELL_BYTES, validateSparsePreparedTerrain } from './terrain/sparse.js';
import { assertAuthority, type PublicationAuthority } from './authority.js';
import { hashRemoteObject, uploadBounded, writeImmutable, verifyPrefixReceipts, type ObjectReceipt } from './immutable-upload.js';
import { readLocalProvenance } from './frame-provenance.js';
import { forecastObjects, provenanceObjects } from './publication-objects.js';
import { localWindData, parseWindRoot, windFrameObjects, windLayoutObjects } from './wind-data.js';
import { runConcurrent } from './concurrent.js';
import { buildIdTime, safeId } from '@av/contracts/history';

export { buildIdTime, safeId };

type RetainedBuild = StoredModelPointer['retained'][number];
const sameRetained = (a: RetainedBuild | undefined, b: RetainedBuild) => a?.buildId === b.buildId && a.manifestKey === b.manifestKey && a.cycle === b.cycle
  && a.expiresAt === b.expiresAt && (a.mapData ? Boolean(b.mapData && sameObjectRef(a.mapData, b.mapData)) : !b.mapData);
const pointerKey = (model: ModelId): string => `catalog/${model}/latest.json`;
const manifestKey = (model: ModelId, id: string): string => `builds/${model}/${id}/manifest.json`;
export const MAX_UPLOAD_ARTIFACT_BYTES = BUILD_BUDGETS.samplePackBytes;
const MAX_UPLOAD_RESERVED_BYTES = 2 * MAX_UPLOAD_ARTIFACT_BYTES;
export const SMOKE_VERIFY_RESERVE_MS = MINUTE_MS;


function assertLifetime(manifest: ManifestV5, now: number): void {
  const start = buildIdTime(manifest.buildId);
  if (Date.parse(manifest.createdAt) < start || Date.parse(manifest.createdAt) >= start + 1000 || now < start || now - start > MAX_BUILD_LIFETIME_MS || Date.parse(manifest.expiresAt) <= now) {
    throw new Error('Build is outside its publication lifetime');
  }
}

export async function readPointer(store: ObjectStorage, model: ModelId, signal?: AbortSignal): Promise<{ pointer: StoredModelPointer | null; etag?: string }> {
  const object = await store.get(pointerKey(model), undefined, MAX_POINTER_BYTES, signal);
  if (!object) return { pointer: null };
  const pointer = storedModelPointerSchema.parse(parseBoundedJson(object.bytes));
  if (pointer.model !== model) throw new Error('Pointer model mismatch');
  return { pointer, etag: object.etag };
}

async function casPointer(store: ObjectStorage, model: ModelId, pointer: StoredModelPointer, etag?: string): Promise<void> {
  storedModelPointerSchema.parse(pointer);
  await store.put(pointerKey(model), encodeBoundedJson(pointer, MAX_POINTER_BYTES), etag ? { ifMatch: etag } : { ifNoneMatch: '*' }, 'application/json');
}

export function assertUsefulHorizon(manifest: Pick<ManifestV5, 'model' | 'cycle' | 'frames' | 'mapFrameCount'>, now: number): void {
  const product = getProduct(manifest.model);
  if (!product) throw new Error('No trusted publication recipe');
  const cycleAgeHours = (now - Date.parse(manifest.cycle)) / HOUR_MS;
  const horizonHours = (Math.max(...renderedFrames(manifest).map(frame => Date.parse(frame.validTime))) - now) / HOUR_MS;
  const daylightFiltered = product.capabilities.daylightFrames === 'regional-daylight';
  const coverageHours = daylightFiltered ? (product.mapEndHour ?? product.frameHours.at(-1)!) - cycleAgeHours : horizonHours;
  if (cycleAgeHours < -(product.freshness.maxEarlyHours ?? 0) || cycleAgeHours > product.freshness.maxCycleAgeHours || coverageHours < product.freshness.minHorizonHours || horizonHours <= 0) {
    throw new Error('Build lacks the required useful forecast horizon');
  }
}

export interface RecordedActivation { readonly epoch: number; readonly activation: PointerActivation }

function nextActivationState(
  current: StoredModelPointer | null,
  transition: { kind: 'publish' | 'rollback'; buildId: string; cycle: string; intentAt: string }
): { epoch: number; nextSeq: number; activations: PointerActivation[]; activation: PointerActivation } {
  const epoch = current?.epoch ?? 1;
  const existing = current?.activations ?? [];
  const maxExisting = existing.reduce((max, item) => Math.max(max, item.seq), 0);
  const seq = Math.max(current?.nextSeq ?? 1, maxExisting + 1);
  const prevMs = existing[0] ? Date.parse(existing[0].intentAt) : Number.NEGATIVE_INFINITY;
  const clampedIntentMs = Math.max(Date.parse(transition.intentAt), Number.isFinite(prevMs) ? prevMs : Number.NEGATIVE_INFINITY);
  const activation: PointerActivation = {
    seq,
    kind: transition.kind,
    buildId: transition.buildId,
    cycle: transition.cycle,
    intentAt: new Date(clampedIntentMs).toISOString(),
    ...(current?.latestBuildId ? { previousBuildId: current.latestBuildId } : {})
  };
  return { epoch, nextSeq: seq + 1, activations: [activation, ...existing].slice(0, MAX_POINTER_ACTIVATIONS), activation };
}

function existingActivation(pointer: StoredModelPointer | null, buildId: string, kind?: 'publish' | 'rollback'): RecordedActivation | undefined {
  if (!pointer?.activations?.length) return undefined;
  const match = pointer.activations.find(item => item.buildId === buildId && (kind === undefined || item.kind === kind));
  return match ? { epoch: pointer.epoch ?? 1, activation: match } : undefined;
}

function matchesActivation(pointer: StoredModelPointer | null, target: PointerActivation): PointerActivation | undefined {
  return pointer?.activations?.find(item =>
    item.seq === target.seq && item.kind === target.kind && item.buildId === target.buildId && item.intentAt === target.intentAt
  );
}

export type Preflight = (manifest: ManifestV5, entry: RetainedBuild, digest: string) => Promise<void>;

export async function publish(store: ObjectStorage, root: string, raw: unknown, options: { authority: PublicationAuthority; preflight?: Preflight; allowSameCycle?: boolean; now?: () => number; signal?: AbortSignal; validated?: ValidatedBuild; receiptsOnly?: boolean; deadlineAt?: string; committedOnly?: boolean; publishNumericWind?: boolean; timings?: { r2UploadWallMs?: number; casCommitWallMs?: number }; onActivation?: (recorded: RecordedActivation) => void }): Promise<void> {
  const now = options.now ?? Date.now, manifest = manifestV5Schema.parse(raw);
  if (options.validated) assertValidatedBuild(root, manifest, options.validated, options.receiptsOnly ? store : undefined);
  assertAuthority(options.authority, manifest.model);
  const provenance = getProvenanceReference(manifest), key = manifestKey(manifest.model, manifest.buildId), content = encodeBoundedJson(manifest, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS);
  const captured = await readPointer(store, manifest.model, options.signal);
  const existing = captured.pointer?.retained.find(item => item.buildId === manifest.buildId);
  if ((!existing && Boolean(manifest.mapData) !== Boolean(options.publishNumericWind)) || (options.publishNumericWind === false && (manifest.mapData || existing?.mapData))) {
    throw new Error('Manifest numeric wind declaration mismatch');
  }
  if (renderedLayers(manifest.layers, manifest.descriptors.layers).length === 0 && renderedFrames(manifest).length > 0 && (!manifest.mapData || options.publishNumericWind === false || (!existing && !options.publishNumericWind))) {
    throw new Error('Builds without rendered raster layers require numeric map-data');
  }
  let numeric = options.publishNumericWind && !options.receiptsOnly ? await localWindData(root, manifest, options.signal) : null;
  let numericReceipts: ObjectReceipt[] = [], receiptObjects: ObjectReceipt[] | undefined;
  if (options.publishNumericWind && options.receiptsOnly) {
    const parallel = await import('./parallel.js'), plan = await parallel.readBuildPlan(localPath(root, 'plan.json'));
    if (!plan.numericWind) throw new Error('Forecast plan does not admit numeric wind');
    const rootKey = `builds/${manifest.model}/${manifest.buildId}/map-data.json`, windPrefix = rootKey.replace(/\.json$/, '/');
    if (options.validated) {
      // validateBuild verified these wind receipts against manifest.mapData in this store; verifyRemoteWind rechecks them before CAS.
      if (!manifest.mapData) throw new Error('Numeric wind publication requires verified artifacts');
      numericReceipts = validatedRemoteObjects(root, manifest, options.validated, store).filter(object => object.key === rootKey || object.key.startsWith(windPrefix)).map(object => ({ ...object }));
      numeric = { reference: { bytes: manifest.mapData.bytes, sha256: manifest.mapData.sha256 }, objects: [] };
    } else {
      // Keep the full receipt set for the validateBuild call below.
      receiptObjects = await parallel.verifyBuildReceipts(root, manifest, store, options.signal, undefined, receipts => { numericReceipts = receipts; });
      const localRoot = await readLocalFile(localPath(root, rootKey), WIND_ROOT_LIMIT).catch((error: NodeJS.ErrnoException) => {
        if (error?.code === 'ENOENT') return null;
        throw error;
      });
      const bytes = localRoot ?? (await store.get(rootKey, undefined, WIND_ROOT_LIMIT, options.signal))?.bytes;
      if (!bytes) throw new Error('Numeric wind root missing');
      numeric = { reference: { bytes: bytes.length, sha256: sha256(bytes) }, objects: [] };
    }
  }
  if (options.publishNumericWind && !numeric) throw new Error('Numeric wind publication requires verified artifacts');
  if (manifest.mapData && numeric && !sameObjectRef(manifest.mapData, numeric.reference)) throw new Error('Manifest numeric wind identity mismatch');
  if (existing && numeric && (!existing.mapData || !sameObjectRef(existing.mapData, numeric.reference))) throw new Error('Retained numeric wind identity mismatch');
  if (options.committedOnly && (!existing || captured.pointer?.latestBuildId !== manifest.buildId)) throw new Error('Recovery requires the committed latest build');
  const alreadyRetained = !!existing;
  if (existing && (existing.manifestKey !== key || existing.cycle !== manifest.cycle || existing.expiresAt !== manifest.expiresAt)) throw new Error('Retained build identity mismatch');
  if (existing && captured.pointer?.latestBuildId !== manifest.buildId) throw new Error('Retained build is no longer latest');
  const check = (): void => { options.signal?.throwIfAborted(); if (!alreadyRetained) { assertLifetime(manifest, now()); assertUsefulHorizon(manifest, now()); } };
  if (captured.pointer && !alreadyRetained) {
    const latestCycle = Math.max(...captured.pointer.retained.map(item => Date.parse(item.cycle)));
    if (Date.parse(manifest.cycle) < latestCycle) throw new Error('Older cycle cannot be published');
    if (Date.parse(manifest.cycle) === latestCycle && !options.allowSameCycle) throw new Error('Same-cycle replacement requires explicit intent');
  }
  check();
  const retained = (captured.pointer?.retained ?? []).filter(item => Date.parse(item.expiresAt) > now());
  if (!alreadyRetained && retained.length >= MAX_RETAINED_BUILDS) throw new Error('Retained build limit reached');
  if (!options.validated) {
    const product = getProduct(manifest.model);
    if (!product) throw new Error('No trusted publication recipe');
    const objects = options.receiptsOnly ? receiptObjects ?? await (await import('./parallel.js')).verifyBuildReceipts(root, manifest, store, options.signal) : undefined;
    await validateBuild(root, manifest, await loadCoverage(product), product, objects && { store, objects, signal: options.signal });
  }
  const uploadStarted = Date.now();
  const prefix = `builds/${manifest.model}/${manifest.buildId}/`;
  const localProvenance = await readLocalProvenance(root, manifest);
  const files = [...forecastObjects(manifest), ...provenanceObjects(localProvenance.value)];
  if (new Set(files.map(f => f.key)).size !== files.length || files.some(f => !f.key.startsWith(prefix))) throw new Error('Invalid artifact set');
  const sized = options.receiptsOnly ? [] : await Promise.all(files.map(async file => {
    const { size } = await stat(localPath(root, file.key));
    if (!size || size > MAX_UPLOAD_ARTIFACT_BYTES) throw new Error(`Artifact exceeds per-file upload limit: ${file.key}`);
    return { ...file, size };
  }));
  if (!options.receiptsOnly) await publishV5Dependencies(store, root, manifest, check, options.signal);
  await uploadBounded(sized, MAX_UPLOAD_RESERVED_BYTES, async file => {
    check();
    const bytes = await readLocalFile(localPath(root, file.key), MAX_UPLOAD_ARTIFACT_BYTES, file.size);
    check(); await writeImmutable(store, file.key, bytes, { contentType: file.contentType, signal: options.signal, expectedSha256: file.sha256, requireDigestMetadata: file.contentType === 'application/octet-stream' });
  });
  if (numeric) {
    const uploaded = new Array<ObjectReceipt>(numeric.objects.length);
    await uploadBounded(numeric.objects.map((file, index) => ({ ...file, index, size: file.bytes })), MAX_UPLOAD_RESERVED_BYTES, async file => {
      check();
      const bytes = await readLocalFile(localPath(root, file.key), MAX_UPLOAD_ARTIFACT_BYTES, file.size);
      uploaded[file.index] = await writeImmutable(store, file.key, bytes, { contentType: file.contentType, signal: options.signal, expectedSha256: file.sha256, requireDigestMetadata: true });
    });
    numericReceipts.push(...uploaded);
  }
  if (existing?.mapData) await verifyRemoteWind(store, manifest, existing.mapData, options.signal, numericReceipts);
  if (numeric && !existing) await verifyRemoteWind(store, manifest, numeric.reference, options.signal, numericReceipts);
  const provenanceBytes = localProvenance.bytes;
  check(); await writeImmutable(store, provenance.key, provenanceBytes, { contentType: 'application/json', signal: options.signal });
  const uploadedProvenance = await store.get(provenance.key, undefined, MAX_PROVENANCE_BYTES, options.signal);
  if (!uploadedProvenance || !Buffer.from(uploadedProvenance.bytes).equals(provenanceBytes)) throw new Error('Provenance readback mismatch');
  check(); await writeImmutable(store, key, content, { contentType: 'application/json', signal: options.signal });
  const uploadedManifest = await store.get(key, undefined, MAX_MANIFEST_BYTES, options.signal);
  if (!uploadedManifest || !Buffer.from(uploadedManifest.bytes).equals(content)) throw new Error('Manifest readback mismatch');
  if (options.timings) options.timings.r2UploadWallMs = Date.now() - uploadStarted;
  const entry: RetainedBuild = { buildId: manifest.buildId, manifestKey: key, cycle: manifest.cycle, expiresAt: manifest.expiresAt, ...(numeric ? { mapData: numeric.reference } : {}) };
  if (alreadyRetained) {
    const current = (await readPointer(store, manifest.model, options.signal)).pointer;
    if (current?.latestBuildId !== manifest.buildId || !sameRetained(current.retained.find(item => item.buildId === manifest.buildId), { ...entry, mapData: existing.mapData })) throw new Error('Committed latest build changed during validation');
    if (options.timings) options.timings.casCommitWallMs = 0;
    const prior = existingActivation(current, manifest.buildId, 'publish');
    if (prior) options.onActivation?.(prior);
    return;
  }
  check();
  const deadline = options.deadlineAt === undefined ? Date.parse(manifest.createdAt) + BUILD_BUDGETS.elapsedMs : Date.parse(options.deadlineAt);
  if (!isForecastPlanDeadline(manifest.createdAt, deadline)) throw new Error('Invalid publication deadline');
  if (now() > deadline - SMOKE_VERIFY_RESERVE_MS) throw new Error('Build exceeds pre-publication deadline');
  if (options.preflight) {
    await options.preflight(manifest, entry, sha256(content));
    check();
    if (now() > deadline - SMOKE_VERIFY_RESERVE_MS) throw new Error('Build exceeds pre-publication deadline after preflight');
  }
  retained.unshift(entry);
  const state = nextActivationState(captured.pointer, { kind: 'publish', buildId: manifest.buildId, cycle: manifest.cycle, intentAt: new Date(now()).toISOString() });
  const casStarted = Date.now();
  try {
    await casPointer(store, manifest.model, { version: 1, model: manifest.model, latestBuildId: manifest.buildId, retained, epoch: state.epoch, nextSeq: state.nextSeq, activations: state.activations }, captured.etag);
    options.onActivation?.({ epoch: state.epoch, activation: state.activation });
  } catch (error) {
    // Cancellation/network failure after CAS is ambiguous. Read the authority before reporting failure.
    const reconciled = await readPointer(store, manifest.model);
    if (!reconciled.pointer?.retained.some(item => sameRetained(item, entry))) throw error;
    const committed = await store.get(key, undefined, MAX_MANIFEST_BYTES);
    if (!committed || !Buffer.from(committed.bytes).equals(content)) throw error;
    const recorded = existingActivation(reconciled.pointer, manifest.buildId, 'publish') ?? { epoch: state.epoch, activation: state.activation };
    options.onActivation?.(recorded);
  } finally { if (options.timings) options.timings.casCommitWallMs = Date.now() - casStarted; }
}

async function publishV5Dependencies(store: ObjectStorage, root: string, manifest: ManifestV5, check: () => void, signal?: AbortSignal): Promise<void> {
  const product = getProduct(manifest.model);
  if (!product) throw new Error('No trusted publication recipe');
  for (const surface of manifest.surfaces) {
    const coverage = await readSparseCoverage(root, surface.coverage.hash);
    if (!sameGrid(surface.grid, coverage.descriptor.grid) || surface.gridHash !== coverage.descriptor.gridHash || surface.coverage.id !== coverage.descriptor.id || surface.coverage.maxZoom > coverage.descriptor.maxZoom || surface.coverage.maskKey !== `coverage/${surface.coverage.hash}/manifest.json`) throw new Error('Sparse coverage binding mismatch');
    for (const name of ['sparse', 'tiles'] as const) {
      const file = coverage.descriptor.files[name], key = `${coveragePrefix(surface.coverage.hash)}/${name}.bin`;
      const bytes = await readLocalFile(localPath(root, key), name === 'sparse' ? MAX_SPARSE_COVERAGE_BYTES : MAX_COVERAGE_BITSET_BYTES, file.bytes);
      check(); await writeImmutable(store, key, bytes, { contentType: 'application/octet-stream', signal, expectedSha256: file.sha256 });
    }
    check(); await writeImmutable(store, surface.coverage.maskKey, coverage.bytes, { contentType: 'application/json', signal });
    const paged = await encodePagedSparseCoverage(coverage.mask.coverage, coverage.descriptor.grid, surface.coverage.hash, coverage.descriptor.files.sparse.sha256);
    const pagedReference = manifest.tool.pagedCoverage?.[surface.coverage.hash];
    if (pagedReference && (pagedReference.bytes !== paged.rootBytes.length || pagedReference.sha256 !== sha256(paged.rootBytes))) throw new Error('Paged coverage root differs from publication');
    const pagedPrefix = `${coveragePrefix(surface.coverage.hash)}/paged-v1`;
    check(); await writeImmutable(store, `${pagedPrefix}/root.json`, paged.rootBytes, { contentType: 'application/json', signal, expectedSha256: sha256(paged.rootBytes) });
    for (const [index, page] of paged.pages.entries()) {
      check(); await writeImmutable(store, `${pagedPrefix}/p${index}.bin`, page, { contentType: 'application/octet-stream', signal, expectedSha256: sha256(page) });
    }
    if (surface.terrain) {
      const terrain = surface.terrain, { size } = await stat(localPath(root, terrain.key));
      const ref = { key: terrain.key, sha256: terrain.sha256, bytes: size, arrayBytes: coverage.mask.coverage.offsets[coverage.mask.coverage.blockIds.length] * PREPARED_TERRAIN_CELL_BYTES };
      const verified = await validateSparsePreparedTerrain(ref, asset => readLocalFile(localPath(root, asset.key), asset.bytes, asset.bytes), surface.grid, coverage.mask.coverage, coverage.bytes, signal);
      assertTerrainManifestBinding(manifest, terrain, verified.descriptor, ref.arrayBytes, product);
      for (const asset of [...verified.descriptor.files.elevationM, ...verified.descriptor.files.valid, ref]) {
        const bytes = await readLocalFile(localPath(root, asset.key), asset.bytes, asset.bytes);
        check(); await writeImmutable(store, asset.key, bytes, { contentType: asset.key === terrain.key ? 'application/json' : 'application/octet-stream', signal, expectedSha256: asset.sha256 });
      }
    }
  }
}

const VERIFY_SHARD_CONCURRENCY = 4;
const VERIFY_ARTIFACT_CONCURRENCY = 8;
const VERIFY_PROVENANCE_CONCURRENCY = 8;

/** Runs `fn` over `items` with bounded concurrency, aborting sibling in-flight work on the first error while rethrowing that root cause. */
async function verifyConcurrent<T>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal | undefined,
  fn: (item: T, batchSignal: AbortSignal) => Promise<void>
): Promise<void> {
  signal?.throwIfAborted();
  const batch = new AbortController();
  const batchSignal = signal ? AbortSignal.any([signal, batch.signal]) : batch.signal;
  let firstError: unknown;
  let hasError = false;
  try {
    await runConcurrent(items, concurrency, async item => {
      try {
        batchSignal.throwIfAborted();
        await fn(item, batchSignal);
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
          batch.abort(error);
        }
        throw error;
      }
    });
  } catch (error) {
    throw hasError ? firstError : error;
  }
}

async function verifyV5Dependencies(store: ObjectStorage, manifest: ManifestV5, signal?: AbortSignal): Promise<void> {
  const product = getProduct(manifest.model);
  if (!product) throw new Error('No trusted publication recipe');
  for (const surface of manifest.surfaces) {
    const object = await store.get(surface.coverage.maskKey, undefined, MAX_COVERAGE_DESCRIPTOR_BYTES, signal);
    if (!object || sha256(object.bytes) !== surface.coverage.hash || surface.coverage.maskKey !== `coverage/${surface.coverage.hash}/manifest.json`) throw new Error('Rollback sparse coverage missing or corrupt');
    const descriptor = sparseCoverageDescriptorSchema.parse(parseBoundedJson(object.bytes));
    if (descriptor.id !== surface.coverage.id || descriptor.maxZoom < surface.coverage.maxZoom || descriptor.gridHash !== surface.gridHash || sha256(Buffer.from(canonicalGridJson(descriptor.grid))) !== descriptor.gridHash || !sameGrid(descriptor.grid, surface.grid)) throw new Error('Rollback sparse coverage binding mismatch');
    const prefix = coveragePrefix(surface.coverage.hash), sparseKey = `${prefix}/sparse.bin`;
    const sparse = await store.get(sparseKey, undefined, MAX_SPARSE_COVERAGE_BYTES, signal);
    signal?.throwIfAborted();
    if (!sparse || sparse.bytes.length !== descriptor.files.sparse.bytes || sha256(sparse.bytes) !== descriptor.files.sparse.sha256) throw new Error(`Rollback coverage missing or corrupt: ${sparseKey}`);
    await verifyRemoteHash(store, `${prefix}/tiles.bin`, descriptor.files.tiles.sha256, MAX_COVERAGE_BITSET_BYTES, descriptor.files.tiles.bytes, signal);
    const coverage = decodeSparseCoverage(sparse.bytes, descriptor.gridHash);
    if (coverage.width !== surface.grid.width || coverage.height !== surface.grid.height || coverage.wrapLongitude !== surface.grid.wrapLongitude) throw new Error('Rollback sparse grid mismatch');
    assertSparseCoverageHalo(coverage);
    const binding = { grid: descriptor.grid, gridHash: descriptor.gridHash, coverageHash: surface.coverage.hash, blockIds: coverage.blockIds };
    assertSampleLayoutBindingV5(surface, binding);
    if (surface.profiles) assertProfileLayoutBindingV5(surface, binding);
    for (const group of packedGroups(surface)) packedGroupLayout(surface, coverage, group);
    const shards = [...surface.samples.shards, ...(surface.profiles?.groups.flatMap(group => group.shards) ?? [])];
    await verifyConcurrent(shards, VERIFY_SHARD_CONCURRENCY, signal, (shard, batchSignal) =>
      verifyRemoteHash(store, shard.key, shard.sha256, shard.bytes, shard.bytes, batchSignal, true)
    );
    if (surface.terrain) {
      const terrain = surface.terrain, terrainDescriptor = await store.get(terrain.key, undefined, PREPARED_DESCRIPTOR_MAX_BYTES, signal);
      if (!terrainDescriptor) throw new Error('Rollback terrain descriptor missing');
      const ref = { key: terrain.key, sha256: terrain.sha256, bytes: terrainDescriptor.bytes.length, arrayBytes: coverage.offsets[coverage.blockIds.length] * PREPARED_TERRAIN_CELL_BYTES };
      const verified = await validateSparsePreparedTerrain(ref, async asset => {
        if (asset.key === ref.key) return terrainDescriptor.bytes;
        const item = await store.get(asset.key, undefined, asset.bytes, signal);
        if (!item) throw new Error(`Rollback terrain missing: ${asset.key}`);
        return item.bytes;
      }, surface.grid, coverage, object.bytes, signal);
      assertTerrainManifestBinding(manifest, terrain, verified.descriptor, ref.arrayBytes, product);
    }
  }
  await verifyConcurrent(manifest.artifacts, VERIFY_ARTIFACT_CONCURRENCY, signal, (artifact, batchSignal) =>
    verifyRemoteHash(store, artifact.tilesKey, artifact.tilesSha256, MAX_UPLOAD_ARTIFACT_BYTES, undefined, batchSignal)
  );
}

const ROLLBACK_MIN_AHEAD_MS = 10 * MINUTE_MS;
const ROLLBACK_CAS_ATTEMPTS = 3;

export async function rollback(store: ObjectStorage, model: ModelId, target: string, authority: PublicationAuthority, now = Date.now(), options: { signal?: AbortSignal; guard?: RecordedActivation & { etag: string }; preflight?: Preflight; onPointerOutcome?: (outcome: 'unconfirmed' | 'confirmed') => void; onActivation?: (recorded: RecordedActivation) => void } = {}): Promise<void> {
  const started = Date.now(), check = (): void => options.signal?.throwIfAborted();
  check();
  modelIdSchema.parse(model);
  assertAuthority(authority, model);
  const captured = await readPointer(store, model, options.signal), pointer = captured.pointer;
  const guard = options.guard;
  if (guard && (captured.etag !== guard.etag || !guard.etag || pointer?.epoch !== guard.epoch ||
    pointer.latestBuildId !== guard.activation.buildId || pointer.activations?.[0]?.seq !== guard.activation.seq ||
    pointer.activations[0].kind !== 'publish' || pointer.activations[0].previousBuildId !== target)) {
    throw new Error('Failed activation changed before recovery');
  }
  const retained = pointer?.retained.find(item => item.buildId === target && Date.parse(item.expiresAt) > now);
  if (!pointer || !retained || retained.manifestKey !== manifestKey(model, target)) throw new Error('Rollback target is not retained and unexpired');
  check();
  const object = await store.get(retained.manifestKey, undefined, MAX_MANIFEST_BYTES, options.signal);
  check();
  if (!object) throw new Error('Rollback manifest missing');
  const manifest = manifestV5Schema.parse(parseBoundedJson(object.bytes, MAX_MANIFEST_JSON_TOKENS));
  if (manifest.buildId !== target || manifest.model !== model || manifest.cycle !== retained.cycle || manifest.expiresAt !== retained.expiresAt) {
    throw new Error('Rollback manifest does not match pointer');
  }
  // The age and horizon bars of a new publication would refuse nearly every earlier run. The target needs 10 minutes of
  // map ahead: clients notice a new pointer within minutes (15 s pointer cache, 5-minute catalog poll).
  const lastUsable = Math.max(...renderedFrames(manifest).map(frame => Date.parse(frame.validTime))) - ROLLBACK_MIN_AHEAD_MS;
  if (lastUsable <= now) throw new Error('Rollback target has under 10 minutes of map hours left');
  const provenance = getProvenanceReference(manifest);
  const receipt = await store.get(provenance.key, undefined, MAX_PROVENANCE_BYTES, options.signal);
  check();
  if (!receipt || sha256(receipt.bytes) !== provenance.sha256) throw new Error(`Rollback provenance missing or corrupt: ${provenance.key}`);
  const provenanceValue = parseProvenance(parseBoundedJson(receipt.bytes, MAX_PROVENANCE_JSON_TOKENS), manifest);
  await verifyConcurrent(
    provenanceObjects(provenanceValue).map((reference, index) => ({ reference, index })),
    VERIFY_PROVENANCE_CONCURRENCY,
    options.signal,
    async ({ reference, index }, batchSignal) => {
      batchSignal.throwIfAborted();
      const frameObject = await store.get(reference.key, undefined, reference.bytes, batchSignal);
      batchSignal.throwIfAborted();
      if (!frameObject || frameObject.bytes.byteLength !== reference.bytes || sha256(frameObject.bytes) !== reference.sha256) throw new Error(`Rollback provenance missing or corrupt: ${reference.key}`);
      const value = parseFrameProvenance(parseBoundedJson(frameObject.bytes, MAX_PROVENANCE_JSON_TOKENS), manifest, manifest.frames[index]!);
      if (value.hour !== reference.hour) throw new Error('Rollback provenance hour mismatch');
    }
  );
  await verifyV5Dependencies(store, manifest, options.signal);
  if (manifest.mapData && (!retained.mapData || !sameObjectRef(retained.mapData, manifest.mapData))) throw new Error('Rollback wind identity mismatch');
  const windRef = retained.mapData ?? manifest.mapData;
  if (windRef) await verifyRemoteWind(store, manifest, windRef, options.signal);
  await options.preflight?.(manifest, retained, sha256(object.bytes));
  // Verification can take minutes: recheck both bars at the time of the pointer write.
  const checkBars = (targetRetained: RetainedBuild): void => {
    const elapsed = Date.now() - started;
    if (Date.parse(targetRetained.expiresAt) <= now + elapsed) throw new Error('Rollback target expired during verification');
    if (lastUsable <= now + elapsed) throw new Error('Rollback target fell under 10 minutes of map hours during verification');
  };
  checkBars(retained);
  check();
  options.onPointerOutcome?.('unconfirmed'); // Persist intent before a request whose response may be lost.
  let current: { pointer: StoredModelPointer; etag?: string } = { pointer, etag: captured.etag };
  for (let attempt = 1; attempt <= ROLLBACK_CAS_ATTEMPTS; attempt++) {
    const state = nextActivationState(current.pointer, { kind: 'rollback', buildId: target, cycle: retained.cycle, intentAt: new Date(now + (Date.now() - started)).toISOString() });
    try { await casPointer(store, model, { ...current.pointer, latestBuildId: target, epoch: state.epoch, nextSeq: state.nextSeq, activations: state.activations }, current.etag); }
    catch (error) {
      // Never let cancellation suppress authoritative reconciliation after a possible commit.
      const reconciled = await readPointer(store, model);
      const matched = matchesActivation(reconciled.pointer, state.activation);
      if (matched && (!guard || (reconciled.pointer?.latestBuildId === target && reconciled.pointer.epoch === state.epoch
        && reconciled.pointer.activations?.[0]?.seq === matched.seq)) && reconciled.pointer?.retained.some(item => sameRetained(item, retained))) {
        options.onPointerOutcome?.('confirmed');
        options.onActivation?.({ epoch: reconciled.pointer.epoch ?? state.epoch, activation: matched });
        return;
      }
      if (!guard && attempt < ROLLBACK_CAS_ATTEMPTS && reconciled.etag !== current.etag) {
        check();
        const currentRetained = reconciled.pointer?.retained.find(item => sameRetained(item, retained));
        if (!reconciled.pointer || !currentRetained) throw new Error('Rollback target is not retained and unexpired');
        checkBars(currentRetained);
        current = { pointer: reconciled.pointer, etag: reconciled.etag };
        continue;
      }
      throw error;
    }
    const verified = await readPointer(store, model);
    const verifiedMatch = matchesActivation(verified.pointer, state.activation);
    if (verified.pointer?.latestBuildId !== target || !verifiedMatch || !verified.pointer.retained.some(item => sameRetained(item, retained))) {
      throw new Error('Rollback pointer readback mismatch');
    }
    options.onPointerOutcome?.('confirmed');
    options.onActivation?.({ epoch: verified.pointer.epoch ?? state.epoch, activation: verifiedMatch });
    return;
  }
}

const REMOTE_WIND_CONCURRENCY = 4;

async function verifyRemoteWind(store: ObjectStorage, manifest: ManifestV5, reference: { bytes: number; sha256: string }, signal?: AbortSignal, receipts: readonly ObjectReceipt[] = []) {
  const byKey = new Map(receipts.map(receipt => [receipt.key, receipt]));
  if (byKey.size !== receipts.length) throw new Error('Duplicate wind object receipt');
  const prefix = `builds/${manifest.model}/${manifest.buildId}`, root = await store.get(`${prefix}/map-data.json`, undefined, WIND_ROOT_LIMIT, signal);
  if (!root || root.bytes.length !== reference.bytes || sha256(root.bytes) !== reference.sha256) throw new Error('Remote wind root missing or corrupt');
  const { frames, layout, grids } = parseWindRoot(root.bytes, manifest), parts = new Array<ReturnType<typeof windFrameObjects>>(frames.length);
  const expectedExtra = new Set<string>();
  let shared: FrameLayout | undefined;
  if (layout && layout !== 'heterogeneous') {
    const layoutKey = `${prefix}/map-data/layout.json`;
    const object = await store.get(layoutKey, undefined, layout.bytes, signal);
    if (!object) throw new Error('Remote wind layout missing');
    windLayoutObjects(prefix, layout, object.bytes);
    shared = parseFrameLayout(object.bytes);
    expectedExtra.add(layoutKey);
  }
  await runConcurrent(frames.map((frame, index) => ({ frame, index })), REMOTE_WIND_CONCURRENCY, async ({ frame, index }) => {
    const frameKey = `${prefix}/map-data/${frame.id}.json`;
    const object = await store.get(frameKey, undefined, frame.bytes, signal);
    if (!object) throw new Error('Remote wind frame missing');
    parts[index] = windFrameObjects(prefix, frame, object.bytes, grids, shared).slice(1);
    expectedExtra.add(frameKey);
  });
  const matchedReceipts: ObjectReceipt[] = [];
  const unreceipted: Array<{ key: string; expectedHash: string; limit: number; bytes: number; metadata: boolean }> = [];
  for (const { key, sha256: expectedHash, bytes } of parts.flat()) {
    const receipt = byKey.get(key), metadata = key.endsWith('.bin');
    if (receipt) {
      if (receipt.bytes !== bytes || receipt.sha256 !== expectedHash) throw new Error(`Remote wind receipt mismatch: ${key}`);
      matchedReceipts.push(receipt);
    } else {
      unreceipted.push({ key, expectedHash, limit: metadata ? MAX_UPLOAD_ARTIFACT_BYTES : WIND_INDEX_ENTRIES * 32, bytes, metadata });
      expectedExtra.add(key);
    }
  }
  if (matchedReceipts.length) await verifyPrefixReceipts(store, `${prefix}/map-data/`, matchedReceipts, signal, expectedExtra);
  if (unreceipted.length) await runConcurrent(unreceipted, REMOTE_WIND_CONCURRENCY, item =>
    verifyRemoteHash(store, item.key, item.expectedHash, item.limit, item.bytes, signal, item.metadata)
  );
}

/** Verify large immutable objects with one bounded range live at a time. */
async function verifyRemoteHash(store: ObjectStorage, key: string, expectedHash: string, maxBytes: number, expectedBytes?: number, signal?: AbortSignal, requireMetadata = false): Promise<void> {
  signal?.throwIfAborted();
  const head = await store.head(key, signal);
  signal?.throwIfAborted();
  if (!head || !Number.isSafeInteger(head.size) || head.size < 1 || head.size > maxBytes || (expectedBytes !== undefined && head.size !== expectedBytes) || (requireMetadata && head.metadata?.sha256 !== expectedHash)) throw new Error(`Remote object missing or invalid size or metadata: ${key}`);
  if (await hashRemoteObject(store, key, head, signal) !== expectedHash) throw new Error(`Remote object corrupt: ${key}`);
}

/** An unreferenced build whose id and every object are at least `RETENTION_DAYS` old, the `builds/` bucket lock. */
export const cleanupEligible = (id: string, objects: readonly { lastModified: Date }[], protectedIds: ReadonlySet<string>, cutoff: number): boolean =>
  !protectedIds.has(id) && buildIdTime(id) <= cutoff && objects.every(object => object.lastModified.getTime() <= cutoff);

interface CleanupObjects { objects: number; knownBytes: number; unknownSizeObjects: number }
export interface CleanupSummary {
  version: 1; prefix: string; observedAt: string; status: 'complete' | 'failed';
  listed: CleanupObjects | null; protected: CleanupObjects | null; unreferenced: CleanupObjects | null;
  eligible: CleanupObjects | null; deleted: CleanupObjects | null;
}
const emptyCleanupObjects = (): CleanupObjects => ({ objects: 0, knownBytes: 0, unknownSizeObjects: 0 });
function countCleanupObject(total: CleanupObjects, object: { size?: number }): void {
  total.objects++;
  if (Number.isSafeInteger(object.size) && object.size! >= 0 && Number.isSafeInteger(total.knownBytes + object.size!)) total.knownBytes += object.size!;
  else total.unknownSizeObjects++;
}

/** Report only the listed build prefix. Missing sizes and partial deletion failures stay explicit. */
export async function cleanup(store: ObjectStorage, model: ModelId, authority: PublicationAuthority, now = Date.now(), onReport?: (summary: CleanupSummary) => void, signal?: AbortSignal): Promise<number> {
  modelIdSchema.parse(model);
  assertAuthority(authority, model);
  const prefix = `builds/${model}/`;
  const summary: CleanupSummary = { version: 1, prefix, observedAt: new Date(now).toISOString(), status: 'failed', listed: null, protected: null, unreferenced: null, eligible: null, deleted: emptyCleanupObjects() };
  try {
    signal?.throwIfAborted();
    const captured = await readPointer(store, model, signal);
    signal?.throwIfAborted();
    if (!captured.pointer) throw new Error('Cannot cleanup without an authoritative pointer');
    const present = new Set<string>();
    await runConcurrent(captured.pointer.retained, 4, async item => {
      const head = await store.head(item.manifestKey, signal);
      if (head) present.add(item.buildId);
      else if (item.buildId === captured.pointer!.latestBuildId) throw new Error('Latest manifest missing; publish or rollback before cleanup');
    });
    signal?.throwIfAborted();
    const live = captured.pointer.retained.filter(item => present.has(item.buildId) && (Date.parse(item.expiresAt) > now || item.buildId === captured.pointer!.latestBuildId));
    if (live.length !== captured.pointer.retained.length) await casPointer(store, model, { ...captured.pointer, retained: live }, captured.etag);
    signal?.throwIfAborted();
    const batches = store.listBuilds ? store.listBuilds(prefix, signal) : (async function* () { yield await store.list(prefix, signal); })();
    let deleted = 0;
    const cutoff = now - RETENTION_DAYS * DAY_MS;
    for await (const objects of batches) {
      signal?.throwIfAborted();
      if (objects.length > 100_000) throw new Error('Object listing exceeds maintenance budget');
      summary.listed ??= emptyCleanupObjects();
      for (const object of objects) countCleanupObject(summary.listed, object);
      const current = await readPointer(store, model, signal);
      signal?.throwIfAborted();
      if (!current.pointer) throw new Error('Pointer disappeared during cleanup');
      const protectedIds = new Set(current.pointer.retained.map(item => item.buildId));
      const groups = new Map<string, typeof objects>();
      summary.protected ??= emptyCleanupObjects(); summary.unreferenced ??= emptyCleanupObjects();
      for (const object of objects) {
        if (!object.key.startsWith(prefix)) throw new Error('Object listing outside build prefix');
        const path = object.key.slice(prefix.length), id = path.split('/')[0];
        countCleanupObject(protectedIds.has(id) ? summary.protected : summary.unreferenced, object);
        if (!path.includes('/') || !safeId(id)) continue;
        const group = groups.get(id) ?? []; group.push(object); groups.set(id, group);
      }
      const deletes: string[] = [];
      summary.eligible ??= emptyCleanupObjects();
      for (const [id, group] of groups) {
        if (cleanupEligible(id, group, protectedIds, cutoff)) {
          for (const object of group) { deletes.push(object.key); countCleanupObject(summary.eligible, object); }
        }
      }
      signal?.throwIfAborted();
      if (deletes.length) {
        summary.deleted = null; // The provider may partially delete before reporting an error.
        await store.delete(deletes, signal);
        deleted += deletes.length;
        summary.deleted = { ...summary.eligible };
      }
    }
    summary.listed ??= emptyCleanupObjects(); summary.protected ??= emptyCleanupObjects();
    summary.unreferenced ??= emptyCleanupObjects(); summary.eligible ??= emptyCleanupObjects();
    summary.status = 'complete';
    return deleted;
  } finally { onReport?.(summary); }
}
