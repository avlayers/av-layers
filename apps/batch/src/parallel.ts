import { MINUTE_MS } from '@av/contracts/time';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as z from '@av/contracts/zod';
import { profileRecordBytes } from '@av/records/profile-pack';
import { prepareShardedSamplePackLayout } from '@av/records/sample-pack';
import { resolveProductFrameHours } from '@av/forecast';
import { getProduct } from '@av/contracts/models';
import { artifactSchema, CELL_BYTES, createWholeDomainDescriptors, encodeBoundedJson, encodePagedSparseCoverage, isForcingCycle, isStarRatingLayer, matchesFrameIntervals, provenanceFrameReferenceSchema, publishesNativeProfiles, mapFrameCount, sameJsonValue, sameObjectRef, sourceIntervalHours, MAX_FORECAST_SHARDS, MAX_MANIFEST_BYTES, MAX_MODEL_WORKERS, MAX_NATIVE_ZOOM, MAX_PROVENANCE_BYTES, MAX_PROVENANCE_JSON_TOKENS, MAX_SAMPLE_VALUES, manifestV5Schema, parseBoundedJson, type ManifestV5, type ModelId } from '@av/contracts';
import { assertForecastInputs, shardUploadCapacity, BUILD_BUDGETS, isForecastPlanDeadline, MAX_BUILD_LIFETIME_MS, MAX_V5_SHARD_BYTES, MAX_FORECAST_RECEIPT_ENTRIES } from './capacity.js';
import { createBuildStamp, type BuildOptions } from './build.js';
import { loadCoverage } from './coverage.js';
import { forecastFrame, type ForecastInputs } from './frame-build.js';
import { buildIdentity } from './identity.js';
import { createLocalFileReader, localPath, readLocalFile, sha256, writeFileAtomic } from './local-file.js';
import { getForecastProvider } from './providers.js';
import { forecastSourcePinSchema, type ForecastSourcePin } from './provider.js';
import { isPrivateUpstreamKey, pinnedSourcePrefix } from './source.js';
import { validateSampleGroup } from './validate.js';
import { failureReason } from './failure.js';
import { emptyLayerFrames, frameSummarySchema, liftLayersWithoutData } from './summary.js';
import { parseSparsePreparedTerrainManifest, sparseTerrainRefSchema, validateSparsePreparedTerrain, validateStoredSparseTerrain } from './terrain/sparse.js';
import { parseTerrainReferenceManifest, terrainReferenceRefSchema, validateTerrainReference, validateStoredTerrainReference } from './terrain/reference.js';
import { loadSparsePreparedTerrain } from './terrain/staging.js';
import type { ObjectStorage } from './storage.js';
import { admitWholeDomain, forecastShardGroups, planWholeDomainCapacity, wholeDomainCapacityInput, wholeDomainSurfaceLayers } from './whole-domain/capacity.js';
import { buildWholeDomainFrames, type WholeDomainSurfaceResult } from './whole-domain/frames.js';
import { finishWholeDomain, manifestOutline, type FinishWholeDomainOptions } from './whole-domain/finish.js';
import { frozenWholeDomain, loadFrozenWholeDomain, prepareWholeDomain, wholeDomainIdentity, type WholeDomainOptions, type WholeDomainPrepared } from './whole-domain/prepare.js';
import { adoptStoredFrameProvenance, readFrameProvenance } from './frame-provenance.js';
import { sampleShardKey } from './sample-pack-v5.js';
import { writeServingGroups } from './serving-groups.js';
import { uploadBounded, verifyObjectReceipts, writeImmutable, type ObjectReceipt } from './immutable-upload.js';
import { runConcurrent } from './concurrent.js';
import { hourSampleParts, verifyPublicationReceipts } from './build-receipts.js';
import { createWindDataWriter, estimateWindData, localWindData, sharedWindLayoutBytes, windFrameObjects } from './wind-data.js';
import { WIND_FRAME_LIMIT, WIND_ROOT_LIMIT, parseWindFrame, windDataSchema } from '@av/contracts/wind-data';

// Frame descriptors are small JSON reads; validateBuild owns the receipt HEADs.
const WIND_DESCRIPTOR_READS = 8;
const windSparsity = (whole: WholeDomainPrepared) => ({ activeIndices: whole.acquisitionActive, fineCoverage: whole.fine.mask.coverage });

const digestSchema = artifactSchema.shape.tilesSha256;
const objectReceiptSchema = z.strictObject({ key: z.string().check(z.minLength(1)), bytes: z.number().check(z.int(), z.positive(), z.lte(BUILD_BUDGETS.samplePackBytes)), sha256: digestSchema, etag: z.string().check(z.minLength(1)) });
const timestampSchema = manifestV5Schema.shape.createdAt.check(z.refine(value => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value));
const preparationSchema = z.strictObject({ elapsedMs: z.number().check(z.nonnegative(), z.lte(BUILD_BUDGETS.elapsedMs)), peakRssBytes: z.number().check(z.nonnegative(), z.lte(BUILD_BUDGETS.peakRssBytes)) });
const wholeDomainPlanSchema = z.strictObject({
  k: z.number().check(z.int(), z.positive(), z.lte(64)), nativeCoverageHash: digestSchema,
  fineCoverage: z.strictObject({ id: z.string().check(z.minLength(1), z.maxLength(128)), hash: digestSchema,
    maskKey: z.string().check(z.regex(/^coverage\/[a-f0-9]{64}\/manifest\.json$/)), maxZoom: z.number().check(z.int(), z.nonnegative()), gridHash: digestSchema }),
  terrain: sparseTerrainRefSchema,
  terrainReference: z.optional(terrainReferenceRefSchema)
});
const buildPlanBase = z.strictObject({
  version: z.literal(2), model: manifestV5Schema.shape.model,
  buildId: z.string().check(z.regex(/^\d{8}T\d{6}Z-[a-f0-9-]{36}$/)),
  createdAt: timestampSchema, deadlineAt: timestampSchema, cycle: timestampSchema, coverageHash: digestSchema,
  providerId: z.string().check(z.minLength(1)), wholeDomain: wholeDomainPlanSchema, sourcePin: z.optional(forecastSourcePinSchema),
  /** The parent run behind a regional model's `cycle`, from its pinned producer receipt; the run label pilots see. */
  forcingCycle: z.optional(timestampSchema),
  /** The accepted parent model behind a regional model's `cycle`, from its pinned producer receipt. */
  forcingModel: z.optional(manifestV5Schema.shape.model),
  dependencies: z.optional(z.array(objectReceiptSchema).check(z.minLength(1))),
  preparation: preparationSchema,
  recipe: z.strictObject({ ...manifestV5Schema.shape.recipe.shape, source: z.strictObject(manifestV5Schema.shape.recipe.shape.source.shape) }),
  execution: z.strictObject({ zoom: z.number().check(z.int(), z.gte(0), z.lte(MAX_NATIVE_ZOOM)), workers: z.number().check(z.int(), z.gte(0), z.lte(MAX_MODEL_WORKERS)) }),
  numericWind: z.optional(z.literal(true)),
  groups: z.array(z.array(z.number().check(z.int(), z.positive())).check(z.minLength(1), z.maxLength(MAX_SAMPLE_VALUES))).check(z.minLength(1), z.maxLength(MAX_FORECAST_SHARDS))
});
const planSchema = buildPlanBase.check(z.superRefine((plan, ctx) => {
  if (!isForecastPlanDeadline(plan.createdAt, Date.parse(plan.deadlineAt))) ctx.addIssue({ code: 'custom', message: 'Invalid forecast plan deadline' });
  if (plan.forcingCycle !== undefined && !isForcingCycle(plan.forcingCycle, plan.cycle)) ctx.addIssue({ code: 'custom', message: 'Invalid forecast plan forcing cycle' });
}));
export type BuildPlan = z.infer<typeof planSchema>;

interface PlanOptions {
  out: string; cycle: string; shards?: number; signal?: AbortSignal;
  store?: ObjectStorage;
  sourcePin?: ForecastSourcePin;
  forcingCycle?: string;
  forcingModel?: ModelId;
  wholeDomain?: WholeDomainOptions;
  numericWind?: boolean;
}
const nonnegativeNumber = z.number().check(z.nonnegative());
const metricsSchema = z.strictObject({
  frames: z.record(z.string(), frameSummarySchema),
  phasesMs: z.strictObject({ acquireMs: nonnegativeNumber, deriveMs: nonnegativeNumber, packMs: nonnegativeNumber, renderMs: nonnegativeNumber, uploadMs: nonnegativeNumber }),
  renderer: z.record(z.string(), z.unknown()), acquisition: z.record(z.string(), z.unknown()),
  elapsedMs: nonnegativeNumber.check(z.lte(BUILD_BUDGETS.elapsedMs)), peakRssBytes: nonnegativeNumber.check(z.lte(BUILD_BUDGETS.peakRssBytes))
});
function withProcessPeakRss(metrics: z.infer<typeof metricsSchema>) {
  const peakRssBytes = Math.max(metrics.peakRssBytes, process.resourceUsage().maxRSS * 1024);
  const parsed = metricsSchema.safeParse({ ...metrics, peakRssBytes });
  if (!parsed.success) throw new Error(`Invalid forecast shard metrics (peakRssBytes=${peakRssBytes}): ${parsed.error.message}`);
  return parsed.data;
}
const sampleShardSchema = z.strictObject({ firstBlock: z.number().check(z.int(), z.nonnegative()), blockCount: z.number().check(z.int(), z.positive()), storedCells: z.number().check(z.int(), z.positive()), bytes: z.number().check(z.int(), z.positive()), key: z.string().check(z.minLength(1)), sha256: digestSchema });
const wholeDomainReceiptSchema = z.strictObject({
  version: z.literal(2), planHash: digestSchema, shard: z.number().check(z.int(), z.gte(0), z.lte(MAX_FORECAST_SHARDS - 1)),
  artifacts: z.tuple([]),
  provenance: z.array(provenanceFrameReferenceSchema).check(z.minLength(1), z.maxLength(MAX_SAMPLE_VALUES)),
  surfaces: z.array(z.strictObject({ id: z.enum(['native', 'fine']), channelCount: z.number().check(z.int(), z.positive()), shards: z.array(sampleShardSchema).check(z.minLength(1)),
    profiles: z.optional(z.strictObject({ levelCount: z.number().check(z.int(), z.positive(), z.lte(256)), recordBytes: z.number().check(z.int(), z.positive()), shards: z.array(sampleShardSchema).check(z.minLength(1)) })) })).check(z.minLength(1), z.maxLength(2)),
  objects: z.optional(z.array(objectReceiptSchema).check(z.minLength(1))),
  numeric: z.optional(z.strictObject({ frames: z.array(z.strictObject({ id: z.string(), bytes: z.number().check(z.int(), z.positive(), z.lte(WIND_FRAME_LIMIT)), sha256: digestSchema })).check(z.maxLength(MAX_SAMPLE_VALUES)),
    objects: z.array(z.extend(objectReceiptSchema, { bytes: z.number().check(z.int(), z.positive(), z.lte(MAX_V5_SHARD_BYTES)), etag: z.optional(z.string().check(z.minLength(1))) })).check(z.maxLength(MAX_FORECAST_RECEIPT_ENTRIES)) })),
  metrics: metricsSchema
});
export type WholeDomainReceipt = z.infer<typeof wholeDomainReceiptSchema>;
async function readShardReceipts(root: string, plan: BuildPlan, product: ForecastInputs['product'], whole: WholeDomainPrepared, maxLevels: number): Promise<WholeDomainReceipt[]> {
  const receipts: WholeDomainReceipt[] = [];
  for (let shard = 0; shard < plan.groups.length; shard++) {
    const receipt = parseForecastShardReceipt(await readLocalFile(localPath(root, `shards/${shard}/receipt.json`), MAX_PROVENANCE_BYTES), plan, shard);
    assertWholeDomainReceipt(receipt, plan, shard, product, whole, maxLevels);
    receipts.push(receipt);
  }
  return receipts;
}

function untilDeadline(signal: AbortSignal | undefined, deadlineAt: string): AbortSignal {
  const timeout = AbortSignal.timeout(Math.max(1, Date.parse(deadlineAt) - Date.now()));
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
const planHash = (plan: BuildPlan) => sha256(encodeBoundedJson(plan, MAX_MANIFEST_BYTES));
export function parseForecastShardReceipt(bytes: Uint8Array, plan: BuildPlan, shard: number): WholeDomainReceipt {
  const receipt = wholeDomainReceiptSchema.parse(parseBoundedJson(bytes, MAX_PROVENANCE_JSON_TOKENS, MAX_FORECAST_RECEIPT_ENTRIES));
  if (receipt.planHash !== planHash(plan) || receipt.shard !== shard) throw new Error('Forecast shard receipt identity mismatch');
  return receipt;
}

function assertWholeDomainReceipt(receipt: WholeDomainReceipt, plan: BuildPlan, shard: number, product: ForecastInputs['product'], whole: WholeDomainPrepared, maxLevels: number) {
  const hours = plan.groups[shard]!, frames = hours.map(hour => forecastFrame(plan.cycle, hour, sourceIntervalHours(product, hour))), layers = wholeDomainSurfaceLayers(product);
  if (receipt.provenance.length !== frames.length || receipt.provenance.some((entry, index) => entry.hour !== hours[index] || entry.frame !== frames[index]!.id
    || entry.key !== `builds/${plan.model}/${plan.buildId}/provenance/${entry.frame}.json`)) throw new Error('Forecast shard provenance frame mismatch');
  if (!sameJsonValue(Object.keys(receipt.metrics.frames), frames.map(frame => frame.id))) throw new Error('Forecast shard metric frames mismatch');
  const prefix = `builds/${plan.model}/${plan.buildId}`;
  const mapped = mapFrameCount({ ...product, frameHours: plan.groups[shard]! });
  const numericFrames = frames.slice(0, mapped).map(frame => frame.id);
  if (plan.numericWind ? (mapped > 0 && !receipt.numeric) || !sameJsonValue(receipt.numeric?.frames.map(frame => frame.id) ?? [], numericFrames) : Boolean(receipt.numeric)) {
    throw new Error('Forecast shard numeric frame mismatch');
  }
  if (receipt.numeric) {
    const keys = new Set<string>(), base = `${prefix}/map-data/`;
    for (const object of receipt.numeric.objects) {
      const path = object.key.slice(base.length), [frame, file, extra] = path.split('/');
      const valid = numericFrames.includes(frame.replace(/\.json$/, '')) && (file === undefined ? frame.endsWith('.json') : extra === undefined && /^(wind|fine|(?:overview|lift)-[1-9][0-9]{0,4}|field-[a-z][a-z0-9-]{0,62}[a-z0-9])-(0|[1-9][0-9]*)\.(bin|idx)$/.test(file));
      if (!object.key.startsWith(base) || !valid || keys.has(object.key)) throw new Error('Forecast shard numeric object mismatch');
      keys.add(object.key);
    }
    for (const frame of receipt.numeric.frames) {
      const object = receipt.numeric.objects.find(item => item.key === `${base}${frame.id}.json`);
      if (!object || object.bytes !== frame.bytes || object.sha256 !== frame.sha256) throw new Error('Forecast shard numeric frame digest mismatch');
    }
  }
  const expectedSurfaces = (['native', 'fine'] as const).filter(id => layers[id].length && (id === 'native' || mapped));
  if (!sameJsonValue(receipt.surfaces.map(surface => surface.id), expectedSurfaces)) throw new Error('Forecast shard surface set mismatch');
  for (const surface of receipt.surfaces) {
    const id = surface.id, info = id === 'native' ? whole.native : whole.fine;
    const binding = { grid: id === 'native' ? whole.plan.native : whole.plan.fine, gridHash: info.descriptor.gridHash,
      coverageHash: info.hash, blockIds: info.mask.coverage.blockIds };
    if (surface.channelCount !== (id === 'native' ? frames.length : mapped) * layers[id].length) throw new Error('Forecast shard surface channel count mismatch');
    if (surface.shards.some((item, index) => item.key !== sampleShardKey(plan.model, plan.buildId, id, index, shard, 'samples', 'hour'))) {
      throw new Error('Forecast shard surface key mismatch');
    }
    const sampleLayout = prepareShardedSamplePackLayout(binding.grid, binding.blockIds, surface.channelCount, MAX_V5_SHARD_BYTES);
    if (sampleLayout.shards.length !== surface.shards.length || surface.shards.some((item, index) => {
      const expected = sampleLayout.shards[index]!;
      return item.firstBlock !== expected.firstBlock || item.blockCount !== expected.blockCount || item.bytes !== expected.byteLength
        || item.storedCells !== expected.byteLength / (surface.channelCount * CELL_BYTES);
    })) throw new Error('Forecast shard surface block layout mismatch');
    const requiresProfiles = id === 'native' && publishesNativeProfiles(product.layers);
    if (requiresProfiles !== !!surface.profiles) throw new Error('Forecast shard profile set mismatch');
    if (surface.profiles) {
      const profiles = surface.profiles;
      if (profiles.levelCount !== maxLevels || profiles.recordBytes !== profileRecordBytes(maxLevels)) throw new Error('Forecast shard profile width mismatch');
      const layout = prepareShardedSamplePackLayout(binding.grid, binding.blockIds, frames.length, MAX_V5_SHARD_BYTES, profiles.recordBytes);
      if (layout.shards.length !== profiles.shards.length || profiles.shards.some((item, index) => {
        const expected = layout.shards[index]!;
        return item.key !== sampleShardKey(plan.model, plan.buildId, id, index, shard, 'profiles')
          || item.firstBlock !== expected.firstBlock || item.blockCount !== expected.blockCount || item.bytes !== expected.byteLength
          || item.storedCells !== expected.byteLength / (frames.length * profiles.recordBytes);
      })) throw new Error('Forecast shard profile layout mismatch');
    }
  }
}

async function assertWholeDomainProvenance(root: string, plan: BuildPlan, shard: number, product: ForecastInputs['product'], references: WholeDomainReceipt['provenance']) {
  const hours = plan.groups[shard]!, frames = hours.map(hour => forecastFrame(plan.cycle, hour, sourceIntervalHours(product, hour)));
  if (references.length !== hours.length) throw new Error('Forecast shard provenance frame mismatch');
  for (const [index, reference] of references.entries()) {
    if (reference.hour !== hours[index] || reference.frame !== frames[index]!.id) throw new Error('Forecast shard provenance frame mismatch');
    const value = await readFrameProvenance(root, plan, frames[index]!, reference);
    if (!matchesFrameIntervals(value.intervals, frames[index]!, product.layers.includes('precip-rate'))) throw new Error('Forecast shard provenance interval mismatch');
    if (plan.sourcePin && (!value.receipt || typeof value.receipt !== 'object' || !('sourcePin' in value.receipt)
        || !sameJsonValue(value.receipt.sourcePin, plan.sourcePin))) throw new Error('Forecast shard provenance differs from its pinned upstream receipt');
  }
  return frames;
}

const terrainStaging = new Map<string, Promise<void>>();

async function coverageDependencies(coverage: WholeDomainPrepared['native']): Promise<Array<Pick<ObjectReceipt, 'key' | 'bytes' | 'sha256'>>> {
  const prefix = `coverage/${coverage.hash}`;
  const paged = await encodePagedSparseCoverage(coverage.mask.coverage, coverage.mask.grid, coverage.hash, coverage.descriptor.files.sparse.sha256);
  return [
    { key: `${prefix}/manifest.json`, bytes: coverage.bytes.length, sha256: coverage.hash },
    ...(['sparse', 'tiles'] as const).map(name => ({ key: `${prefix}/${name}.bin`, ...coverage.descriptor.files[name] })),
    { key: `${prefix}/paged-v1/root.json`, bytes: paged.rootBytes.length, sha256: sha256(paged.rootBytes) },
    ...paged.root.pages.map((page, index) => ({ key: `${prefix}/paged-v1/p${index}.bin`, bytes: page.bytes, sha256: page.sha256 }))
  ];
}

interface StageTerrainScope {
  needFineTerrain: boolean;
  needTerrainReference: boolean;
}

async function stagePlanTerrain(root: string, plan: BuildPlan, whole: WholeDomainPrepared, store: ObjectStorage, scope: StageTerrainScope, signal?: AbortSignal): Promise<void> {
  const key = `${root}\0${plan.buildId}\0${scope.needFineTerrain ? 1 : 0}\0${scope.needTerrainReference ? 1 : 0}`;
  const current = terrainStaging.get(key);
  if (current) return current;
  const pending = stagePlanTerrainOnce(root, plan, whole, store, scope, signal).finally(() => {
    if (terrainStaging.get(key) === pending) terrainStaging.delete(key);
  });
  terrainStaging.set(key, pending);
  return pending;
}

async function readManifestBytes(root: string, store: ObjectStorage, asset: { key: string; bytes: number }, signal?: AbortSignal): Promise<Uint8Array> {
  try {
    return await readLocalFile(localPath(root, asset.key), asset.bytes, asset.bytes, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
    const remote = await store.get(asset.key, undefined, asset.bytes, signal);
    if (!remote) throw new Error(`Terrain manifest missing: ${asset.key}`);
    return remote.bytes;
  }
}

async function stagePlanTerrainOnce(root: string, plan: BuildPlan, whole: WholeDomainPrepared, store: ObjectStorage, scope: StageTerrainScope, signal?: AbortSignal): Promise<void> {
  if (!plan.dependencies) throw new Error('Forecast plan lacks dependency receipts');
  await verifyObjectReceipts(store, plan.dependencies, signal);
  const expected = new Map<string, { bytes: number; sha256: string }>();
  for (const coverage of [whole.native, whole.fine]) {
    for (const reference of await coverageDependencies(coverage)) expected.set(reference.key, reference);
  }
  const { terrain, terrainReference, fine, plan: grid } = whole;
  const sparse = scope.needFineTerrain
    ? await validateStoredSparseTerrain({ ref: terrain, storage: store, out: root, grid: grid.fine,
        coverage: fine.mask.coverage, coverageDescriptor: fine.bytes, signal })
    : parseSparsePreparedTerrainManifest(terrain, await readManifestBytes(root, store, terrain, signal), grid.fine, fine.mask.coverage, fine.bytes);
  expected.set(terrain.key, terrain);
  for (const asset of [...sparse.files.elevationM, ...sparse.files.valid]) expected.set(asset.key, asset);
  if (terrainReference) {
    const target = { plan: grid, fineGridHash: fine.descriptor.gridHash, terrain, activeIndices: whole.acquisitionActive };
    const descriptor = scope.needTerrainReference
      ? await validateStoredTerrainReference({ ref: terrainReference, storage: store, out: root, ...target, signal })
      : parseTerrainReferenceManifest(terrainReference, await readManifestBytes(root, store, terrainReference, signal), target);
    expected.set(terrainReference.key, terrainReference);
    for (const asset of [...descriptor.files.ridgeM, ...descriptor.files.floorM]) expected.set(asset.key, asset);
  }
  if (plan.dependencies.length !== expected.size || plan.dependencies.some(item => {
    const asset = expected.get(item.key);
    return !asset || asset.bytes !== item.bytes || asset.sha256 !== item.sha256;
  })) throw new Error('Forecast dependency receipt set mismatch');
}


/** Freeze the resolved cycle and complete-product admission. No provider data is acquired here. */
export async function createBuildPlan(options: PlanOptions & ForecastInputs): Promise<BuildPlan> {
  options.signal?.throwIfAborted();
  const stamp = createBuildStamp();
  const deadlineAt = new Date(Date.parse(stamp.createdAt) + BUILD_BUDGETS.elapsedMs).toISOString();
  options = { ...options, signal: untilDeadline(options.signal, deadlineAt) };
  const { product, provider, mask } = options, root = resolve(options.out);
  assertForecastInputs(mask, product);
  if (typeof options.cycle !== 'string' || !Number.isFinite(Date.parse(options.cycle))) throw new Error('A resolved forecast cycle is required');
  const groups = forecastShardGroups(product, resolveProductFrameHours(product, mask, options.cycle), options.shards);
  const execution = { zoom: product.maxNativeZoom, workers: product.execution.workers };
  const prepared = await prepareWholeDomain({ product, mask, out: root, maxLevels: provider.maxLevels, wholeDomain: options.wholeDomain, signal: options.signal });
  const capacity = admitWholeDomain(wholeDomainCapacityInput(product, provider, prepared, groups, Boolean(options.numericWind)));
  if (capacity.violations.length) throw new Error(`Whole-domain build exceeds capacity: ${capacity.violations.join('; ')}`);
  if (capacity.mapFrames > 0 && !options.numericWind) {
    throw new Error('Builds without rendered raster layers require numeric map-data');
  }
  const numericWind = Boolean(options.numericWind && capacity.mapFrames);
  if (numericWind) estimateWindData(provider.maxLevels + 1, prepared.plan, capacity, windSparsity(prepared));
  const source = !options.sourcePin && provider.resolveRun ? await provider.resolveRun({ cycle: options.cycle,
    cacheDir: localPath(root, '.cache/source'), store: options.store, signal: options.signal }) : undefined;
  if (source && Date.parse(source.cycle) !== Date.parse(options.cycle)) throw new Error('Pinned upstream cycle differs from the planned cycle');
  const sourcePin = options.sourcePin ?? source?.sourcePin;
  const forcingCycle = options.forcingCycle ?? source?.forcingCycle;
  const forcingModel = options.forcingModel ?? source?.forcingModel;
  if (forcingModel !== undefined && forcingModel !== product.forcingModel) {
    throw new Error(`Forecast plan forcingModel ${forcingModel} differs from configured forcingModel ${product.forcingModel ?? 'none'}`);
  }
  if (!!provider.resolveRun !== !!sourcePin) throw new Error('Forecast plan must pin its private source');
  if (sourcePin) pinnedSourcePrefix(product, options.cycle, sourcePin.key);
  const frozen = frozenWholeDomain(prepared);
  const identity = await buildIdentity(product, prepared.native.hash, { wholeDomain: wholeDomainIdentity(prepared) });
  const preparation = preparationSchema.parse({ elapsedMs: Date.now() - Date.parse(stamp.createdAt), peakRssBytes: process.resourceUsage().maxRSS * 1024 });
  const dependencies: ObjectReceipt[] = [];
  if (options.store) {
    for (const coverage of [prepared.native, prepared.fine]) {
      for (const { key, bytes: size, sha256: expectedSha256 } of await coverageDependencies(coverage)) {
        if (dependencies.some(item => item.key === key)) continue;
        const bytes = await readLocalFile(localPath(root, key), size, size);
        dependencies.push(await writeImmutable(options.store, key, bytes, { contentType: key.endsWith('.json') ? 'application/json' : 'application/octet-stream', signal: options.signal, expectedSha256, requireDigestMetadata: true }));
      }
    }
    await validateSparsePreparedTerrain(prepared.terrain, async asset => {
      const bytes = await readLocalFile(localPath(root, asset.key), asset.bytes, asset.bytes);
      dependencies.push(await writeImmutable(options.store!, asset.key, bytes, { contentType: asset.key.endsWith('.json') ? 'application/json' : 'application/octet-stream', signal: options.signal, requireDigestMetadata: true }));
      return bytes;
    }, prepared.plan.fine, prepared.fine.mask.coverage, prepared.fine.bytes, options.signal);
    if (prepared.terrainReference) {
      await validateTerrainReference(prepared.terrainReference, async asset => {
        const bytes = await readLocalFile(localPath(root, asset.key), asset.bytes, asset.bytes);
        dependencies.push(await writeImmutable(options.store!, asset.key, bytes, { contentType: asset.key.endsWith('.json') ? 'application/json' : 'application/octet-stream', signal: options.signal, requireDigestMetadata: true }));
        return bytes;
      }, { plan: prepared.plan, fineGridHash: prepared.fine.descriptor.gridHash, terrain: prepared.terrain, activeIndices: prepared.acquisitionActive }, options.signal);
    }
  }
  const plan = planSchema.parse({ version: 2, model: product.modelId, ...stamp, deadlineAt, cycle: new Date(options.cycle).toISOString(),
    coverageHash: prepared.native.hash, providerId: provider.id, recipe: identity.recipe, execution, groups, wholeDomain: frozen, preparation,
    ...(sourcePin ? { sourcePin } : {}), ...(forcingCycle ? { forcingCycle: new Date(forcingCycle).toISOString() } : {}), ...(forcingModel ? { forcingModel } : {}), ...(dependencies.length ? { dependencies } : {}), ...(numericWind ? { numericWind: true } : {}) });
  options.signal?.throwIfAborted();
  await writeFile(localPath(root, 'plan.json'), encodeBoundedJson(plan, MAX_MANIFEST_BYTES), { flag: 'wx' });
  return plan;
}

async function admitPlan(plan: BuildPlan, inputs: ForecastInputs & Pick<BuildOptions, 'out' | 'signal'>, resume = false) {
  const { provider, mask } = inputs;
  let { product } = inputs;
  const parsed = planSchema.safeParse(plan);
  if (!parsed.success) throw new Error('Invalid forecast plan', { cause: parsed.error });
  plan = parsed.data;
  if (!!provider.resolveRun !== !!plan.sourcePin) throw new Error('Forecast plan must pin its private source');
  if (plan.sourcePin) pinnedSourcePrefix(product, plan.cycle, plan.sourcePin.key);
  if (plan.forcingModel !== undefined && plan.forcingModel !== product.forcingModel) {
    throw new Error(`Forecast plan forcingModel ${plan.forcingModel} differs from configured forcingModel ${product.forcingModel ?? 'none'}`);
  }
  product = { ...product, maxNativeZoom: plan.execution.zoom, execution: { ...product.execution, workers: plan.execution.workers } };
  assertForecastInputs(mask, product);
  if (plan.model !== product.modelId || plan.providerId !== provider.id
      || !plan.buildId.startsWith(plan.createdAt.replace(/[-:]/g, '').slice(0, 15) + 'Z-')
      || !sameJsonValue(plan.groups, forecastShardGroups(product, resolveProductFrameHours(product, mask, plan.cycle),
        // A single-rate plan may carry the test-only shard override; a two-rate plan must match its configured groups.
        product.tailFramesPerShard === undefined ? plan.groups.length : undefined))) {
    throw new Error('Invalid forecast plan identity or frame groups');
  }
  const now = Date.now(), age = now - Date.parse(plan.createdAt);
  if (age < -MINUTE_MS || (!resume && age > MAX_BUILD_LIFETIME_MS)) throw new Error('Forecast plan exceeds publisher lifetime');
  if (!resume && now >= Date.parse(plan.deadlineAt)) throw new Error('Forecast plan exceeds elapsed-time budget; start a new build');
  const prepared = await loadFrozenWholeDomain({ product, frozen: plan.wholeDomain, out: resolve(inputs.out), maxLevels: provider.maxLevels, signal: inputs.signal });
  if (plan.coverageHash !== prepared.native.hash || mask.maxZoom !== prepared.nativeMask.maxZoom
      || (['output', 'halo', 'tiles'] as const).some(name => {
        const bytes = mask[name];
        return !Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).equals(prepared.nativeMask[name]);
      })) throw new Error('Forecast plan coverage changed');
  const identity = await buildIdentity(product, plan.coverageHash, { wholeDomain: wholeDomainIdentity(prepared) });
  // Receipt-only resume can cross unrelated commits; producer content and dirty state stay pinned.
  const recipe = resume ? { ...identity.recipe, sourceRevision: plan.recipe.sourceRevision } : identity.recipe;
  if (!sameJsonValue(plan.recipe, recipe)) throw new Error('Forecast plan recipe or source revision changed; start a fresh forecast');
  if (mapFrameCount({ ...product, frameHours: plan.groups.flat() }) > 0 && !plan.numericWind) {
    throw new Error('Builds without rendered raster layers require numeric map-data');
  }
  if (plan.numericWind) estimateWindData(provider.maxLevels + 1, prepared.plan, admitWholeDomain(wholeDomainCapacityInput(product, provider, prepared, plan.groups, true)), windSparsity(prepared));
  return { plan, prepared, identity, product };
}

async function writeReceipt(path: string, receipt: unknown): Promise<string> {
  await writeFileAtomic(path, encodeBoundedJson(receipt, MAX_PROVENANCE_BYTES, MAX_PROVENANCE_JSON_TOKENS, MAX_FORECAST_RECEIPT_ENTRIES));
  return path;
}

interface UploadFile { key: string; sha256: string; size: number; contentType: string }

/**
 * Uploads in up to four lanes sized from free memory. Each lane borrows one shard-sized reader, `first` included;
 * larger files read into their own buffer. `uploadBounded` charges every file twice for its SDK copy.
 * Receipts keep `files` order.
 */
async function uploadShardFiles(root: string, store: ObjectStorage, files: readonly UploadFile[], first: ReturnType<typeof createLocalFileReader>, signal?: AbortSignal): Promise<ObjectReceipt[]> {
  const receipts = new Array<ObjectReceipt>(files.length);
  if (!files.length) return receipts;
  const largest = Math.max(...files.map(file => file.size)), rss = process.memoryUsage().rss;
  // `first` is already resident in `rss`; only extra lanes allocate new shard readers, and one lane can run within the peak RSS ceiling.
  const { lanes, bytes } = shardUploadCapacity(BUILD_BUDGETS.workingSetBytes - rss + MAX_V5_SHARD_BYTES, largest, BUILD_BUDGETS.peakRssBytes - rss + MAX_V5_SHARD_BYTES);
  const readers = [first, ...Array.from({ length: lanes - 1 }, () => createLocalFileReader(MAX_V5_SHARD_BYTES))];
  await uploadBounded(files.map((file, index) => ({ ...file, index })), bytes, async file => {
    const path = localPath(root, file.key);
    const write = (bytes: Uint8Array) => writeImmutable(store, file.key, bytes, { contentType: file.contentType, signal, expectedSha256: file.sha256, requireDigestMetadata: true, createFirst: true });
    if (file.size > MAX_V5_SHARD_BYTES) { receipts[file.index] = await write(await readLocalFile(path, BUILD_BUDGETS.samplePackBytes, file.size, signal)); return; }
    const read = readers.pop()!;
    try { receipts[file.index] = await read(path, file.size, write, signal); } finally { readers.push(read); }
  }, lanes);
  return receipts;
}

const PLAN_DEPENDENCY_KEY = [
  /^coverage\/[a-f0-9]{64}\/(manifest\.json|sparse\.bin|tiles\.bin|paged-v1\/(root\.json|p\d+\.bin))$/,
  /^terrain\/prepared\/(?:reference\/)?[a-f0-9]{64}\/[a-z0-9.-]+$/
];

/**
 * Storage a forecast shard job holds: reads of its build prefix, the plan's coverage and terrain dependencies, and its
 * pinned upstream source; immutable writes under its build prefix. A new plan dependency kind needs a pattern in
 * `PLAN_DEPENDENCY_KEY`; the real-plan shard tests run through this guard.
 */
export function shardStorage(store: ObjectStorage, plan: BuildPlan, product: Parameters<typeof pinnedSourcePrefix>[0]): ObjectStorage {
  const prefix = `builds/${plan.model}/${plan.buildId}/`;
  const sourcePrefix = plan.sourcePin ? pinnedSourcePrefix(product, plan.cycle, plan.sourcePin.key) : undefined;
  const dependencyKeys = new Set(plan.dependencies?.filter(({ key }) => PLAN_DEPENDENCY_KEY.some(pattern => pattern.test(key))).map(({ key }) => key));
  const assertReadable = (key: string): void => {
    if (!key.startsWith(prefix) && !dependencyKeys.has(key)
        && !(sourcePrefix && isPrivateUpstreamKey(key, sourcePrefix))) throw new Error('Shard storage cannot read this key');
  };
  return {
    get: (key, ...args) => { assertReadable(key); return store.get(key, ...args); },
    head: (key, ...args) => { assertReadable(key); return store.head(key, ...args); },
    put: async (key, bytes, condition, ...args) => {
      if (!key.startsWith(prefix) || condition.ifNoneMatch !== '*' || condition.ifMatch) throw new Error('Shard writes require an immutable build key');
      return store.put(key, bytes, condition, ...args);
    },
    list: async () => { throw new Error('Shard storage cannot list objects'); },
    delete: async () => { throw new Error('Shard storage cannot delete objects'); }
  };
}

/** One job owns one group; completion is recorded only after its pack and archives finish. */
export async function buildShard(options: ForecastInputs & { plan: BuildPlan; shard: number; out: string; cacheDir?: string; signal?: AbortSignal; store?: ObjectStorage }): Promise<string> {
  options = { ...options, signal: untilDeadline(options.signal, options.plan.deadlineAt) };
  const { shard } = options, root = resolve(options.out);
  options.signal?.throwIfAborted();
  const admitted = await admitPlan(options.plan, options), { plan, prepared: whole } = admitted;
  options = { ...options, product: admitted.product };
  if (!Number.isSafeInteger(shard) || shard < 0 || shard >= plan.groups.length) throw new Error('Invalid forecast shard');
  await mkdir(localPath(root, 'shards'), { recursive: true });
  const prefix = `shards/${shard}`;
  await mkdir(localPath(root, prefix));
  try {
    const capacity = admitWholeDomain(wholeDomainCapacityInput(options.product, options.provider, whole, [plan.groups[shard]], Boolean(plan.numericWind)));
    if (options.store) {
      const needTerrainReference = Boolean(whole.terrainReference && options.product.layers.some(isStarRatingLayer));
      await stagePlanTerrain(root, plan, whole, options.store, {
        needFineTerrain: capacity.mapFrames > 0 || !needTerrainReference,
        needTerrainReference
      }, options.signal);
    }
    const numericWriter = plan.numericWind && capacity.mapFrames ? createWindDataWriter(root, plan.model, plan.buildId, options.provider.maxLevels, whole.plan, capacity, options.signal, windSparsity(whole)) : undefined;
    const result = await buildWholeDomainFrames({ ...options, prepared: whole, buildId: plan.buildId, createdAt: plan.createdAt, cycle: plan.cycle,
      sourceStore: options.store, sourcePin: plan.sourcePin, hours: plan.groups[shard], deadlineAt: Date.parse(plan.deadlineAt), journalPrefix: prefix, sampleGroup: shard,
      ...(numericWriter ? { onNumericFrame: numericWriter.writeFrame } : {}) });
    const numericResult = numericWriter?.finishShard() ?? { frames: [], objects: [] };
    // Reject an over-budget shard before uploading objects that no receipt would reference.
    withProcessPeakRss({ ...result.metrics, phasesMs: { ...result.metrics.phasesMs, uploadMs: 0 } });
    const numericReader = createLocalFileReader(MAX_V5_SHARD_BYTES), validation = { reader: numericReader, signal: options.signal };
    for (const surface of result.surfaces) {
      const coverage = surface.kind === 'native' ? whole.native : whole.fine;
      await validateSampleGroup(root, surface, coverage.mask.coverage, createWholeDomainDescriptors(options.product), { channels: surface.layout.channelCount, shards: surface.shards! }, validation);
      if (surface.profiles) await validateSampleGroup(root, surface, coverage.mask.coverage, createWholeDomainDescriptors(options.product), {
        channels: surface.profiles.layout.channelCount, recordBytes: surface.profiles.recordBytes, shards: surface.profiles.shards
      }, validation);
    }
    const store = options.store;
    const provenance = store ? await Promise.all(result.receipts.map(reference => adoptStoredFrameProvenance(root, store, reference, options.signal))) : result.receipts;
    await assertWholeDomainProvenance(root, plan, shard, options.product, provenance);
    const uploadStarted = Date.now();
    let objects: ObjectReceipt[] = [], numericObjects: Omit<ObjectReceipt, 'etag'>[] = numericResult.objects.map(({ key, bytes, sha256 }) => ({ key, bytes, sha256 }));
    if (store) {
      const files: UploadFile[] = [...result.surfaces.flatMap(surface => [...surface.shards!, ...(surface.profiles?.shards ?? [])].map(item => ({ key: item.key, sha256: item.sha256, size: item.bytes, contentType: 'application/octet-stream' }))),
        ...provenance.map(item => ({ key: item.key, sha256: item.sha256, size: item.bytes, contentType: 'application/json' }))];
      const uploaded = await uploadShardFiles(root, store, [...files, ...numericResult.objects.map(({ key, sha256, bytes, contentType }) => ({ key, sha256, size: bytes, contentType }))], numericReader, options.signal);
      objects = uploaded.slice(0, files.length); numericObjects = uploaded.slice(files.length);
    }
    const metrics = { ...result.metrics, phasesMs: { ...result.metrics.phasesMs, uploadMs: Date.now() - uploadStarted } };
    const receipt: WholeDomainReceipt = wholeDomainReceiptSchema.parse({ version: 2, planHash: planHash(plan), shard,
      artifacts: [], provenance,
      surfaces: result.surfaces.map(surface => ({ id: surface.kind, channelCount: surface.layout.channelCount,
        shards: surface.shards!,
        ...(surface.profiles ? { profiles: { levelCount: surface.profiles.levelCount, recordBytes: surface.profiles.recordBytes, shards: surface.profiles.shards } } : {}) })), metrics: withProcessPeakRss(metrics), ...(objects.length ? { objects } : {}), ...(plan.numericWind ? { numeric: { frames: numericResult.frames, objects: numericObjects } } : {}) });
    options.signal?.throwIfAborted();
    return await writeReceipt(localPath(root, `${prefix}/receipt.json`), receipt);
  } catch (error) {
    await writeFile(localPath(root, `${prefix}/worker-failure.json`), JSON.stringify({ buildId: plan.buildId, shard, cancelled: options.signal?.aborted ?? false, error: failureReason(error) })).catch(() => {});
    throw error;
  }
}

/** The map-data root and shared layout that the shard receipts name, checked against every frame descriptor. */
async function readWindRoot(root: string, plan: BuildPlan, whole: WholeDomainPrepared, receipts: WholeDomainReceipt[], store?: ObjectStorage, signal?: AbortSignal) {
  const prefix = `builds/${plan.model}/${plan.buildId}`, frames = receipts.flatMap(receipt => receipt.numeric?.frames ?? []);
  const descriptors = new Map<string, Uint8Array>();
  const reads = receipts.flatMap(receipt => (receipt.numeric?.frames ?? []).map(frame => {
    const key = `${prefix}/map-data/${frame.id}.json`, recorded = receipt.numeric!.objects.find(object => object.key === key);
    if (!recorded) throw new Error('Numeric wind frame receipt missing');
    return { key, frame, recorded };
  }));
  await runConcurrent(reads, WIND_DESCRIPTOR_READS, async ({ key, frame, recorded }) => {
    const bytes = store ? (await store.get(key, undefined, frame.bytes, signal, undefined, recorded.etag ? { ...recorded, etag: recorded.etag } : undefined))?.bytes : await readLocalFile(localPath(root, key), WIND_FRAME_LIMIT, frame.bytes);
    if (!bytes) throw new Error('Numeric wind frame receipt missing');
    descriptors.set(key, bytes);
  });
  for (const receipt of receipts) {
    const numeric = receipt.numeric ?? { frames: [], objects: [] }, objects = new Map(numeric.objects.map(object => [object.key, object]));
    if (objects.size !== numeric.objects.length) throw new Error('Duplicate numeric wind receipt');
    const expected = new Map(numeric.frames.flatMap(frame => windFrameObjects(prefix, frame, descriptors.get(`${prefix}/map-data/${frame.id}.json`)!, whole.plan)).map(object => [object.key, object]));
    if (objects.size !== expected.size || [...expected].some(([key, value]) => { const object = objects.get(key); return !object || object.bytes !== value.bytes || object.sha256 !== value.sha256 || (store && !object.etag); })) throw new Error('Numeric wind object receipt set mismatch');
  }
  const layoutBytes = sharedWindLayoutBytes(frames.map(frame => parseWindFrame(descriptors.get(`${prefix}/map-data/${frame.id}.json`)!)));
  const layoutRef = layoutBytes ? { bytes: layoutBytes.length, sha256: sha256(layoutBytes) } : undefined;
  const rootBytes = encodeBoundedJson(windDataSchema.parse({
    version: 1, model: plan.model, buildId: plan.buildId, frames, layout: layoutRef ?? 'heterogeneous'
  }), WIND_ROOT_LIMIT);
  return { frames, layoutBytes, layoutRef, rootBytes, key: `${prefix}/map-data.json`, reference: { bytes: rootBytes.length, sha256: sha256(rootBytes) } };
}

async function assembleWindData(root: string, plan: BuildPlan, whole: WholeDomainPrepared, receipts: WholeDomainReceipt[], store?: ObjectStorage, signal?: AbortSignal, checkOnly = false) {
  if (!plan.numericWind) return;
  const { frames, layoutBytes, layoutRef, rootBytes, key, reference } = await readWindRoot(root, plan, whole, receipts, store, signal);
  const prefix = `builds/${plan.model}/${plan.buildId}`, layoutKey = `${prefix}/map-data/layout.json`;
  let rootReceipt: ObjectReceipt | undefined, layoutReceipt: ObjectReceipt | undefined;
  if (checkOnly) {
    const localBytes = await readLocalFile(localPath(root, key), WIND_ROOT_LIMIT, reference.bytes).catch((error: NodeJS.ErrnoException) => {
      if (error?.code === 'ENOENT' && store) return null;
      throw error;
    });
    const bytes = localBytes ?? (await store!.get(key, undefined, reference.bytes, signal))?.bytes;
    if (!bytes || !Buffer.from(bytes).equals(rootBytes)) throw new Error('Numeric wind root differs from shard receipts');
    if (layoutRef && layoutBytes) {
      const localLayout = await readLocalFile(localPath(root, layoutKey), WIND_FRAME_LIMIT, layoutRef.bytes).catch((error: NodeJS.ErrnoException) => {
        if (error?.code === 'ENOENT' && store) return null;
        throw error;
      });
      const remoteLayout = localLayout ?? (await store!.get(layoutKey, undefined, layoutRef.bytes, signal))?.bytes;
      if (!remoteLayout || !Buffer.from(remoteLayout).equals(layoutBytes)) throw new Error('Numeric wind layout differs from shard receipts');
    }
    if (store) {
      const head = await store.head(key, signal);
      if (!head || head.size !== reference.bytes || !head.etag) throw new Error('Numeric wind root receipt missing in remote store');
      rootReceipt = { key, bytes: reference.bytes, sha256: reference.sha256, etag: head.etag };
      if (layoutRef) {
        const layoutHead = await store.head(layoutKey, signal);
        if (!layoutHead || layoutHead.size !== layoutRef.bytes || !layoutHead.etag) throw new Error('Numeric wind layout receipt missing in remote store');
        layoutReceipt = { key: layoutKey, bytes: layoutRef.bytes, sha256: layoutRef.sha256, etag: layoutHead.etag };
      }
    }
  } else {
    await mkdir(localPath(root, `${prefix}/map-data`), { recursive: true });
    if (layoutBytes && layoutRef) await writeFile(localPath(root, layoutKey), layoutBytes);
    await writeFile(localPath(root, key), rootBytes);
    if (store) {
      if (layoutBytes && layoutRef) layoutReceipt = await writeImmutable(store, layoutKey, layoutBytes, { contentType: 'application/json', signal, expectedSha256: layoutRef.sha256, requireDigestMetadata: true });
      rootReceipt = await writeImmutable(store, key, rootBytes, { contentType: 'application/json', signal, expectedSha256: reference.sha256, requireDigestMetadata: true });
    }
  }
  if (!store) {
    const manifest = { model: plan.model, buildId: plan.buildId, frames: frames.map(frame => ({ id: frame.id })), mapFrameCount: frames.length,
      surfaces: [{ kind: 'native', grid: whole.plan.native }, { kind: 'fine', grid: whole.plan.fine }] } as ManifestV5;
    await localWindData(root, manifest, signal);
  }
  const windReceipts: ObjectReceipt[] = store
    ? [...receipts.flatMap(receipt => (receipt.numeric?.objects ?? []).map(object => ({ ...object, etag: object.etag! }))), ...(layoutReceipt ? [layoutReceipt] : []), rootReceipt!]
    : [];
  return { reference, objects: windReceipts };
}

const plannedFrames = (plan: BuildPlan, product: ForecastInputs['product']) =>
  plan.groups.flat().map(hour => forecastFrame(plan.cycle, hour, sourceIntervalHours(product, hour)));

/** What finished shards settle for the files derived from map data, while publication still merges their samples. */
export async function outlineBuild(options: ForecastInputs & { plan: BuildPlan; store: ObjectStorage } & Pick<BuildOptions, 'out' | 'signal'>) {
  const { out: root, store, signal, provider } = options, { plan, prepared: whole, product } = await admitPlan(options.plan, options);
  if (!plan.numericWind) throw new Error('Forecast plan has no map data');
  const receipts = await readShardReceipts(root, plan, product, whole, provider.maxLevels);
  const { key, rootBytes, reference: mapData } = await readWindRoot(root, plan, whole, receipts, store, signal);
  const layers = { native: whole.nativeSurfaceLayers, fine: whole.fineSurfaceLayers };
  return {
    manifest: {
      ...manifestOutline({ product, buildId: plan.buildId, createdAt: plan.createdAt, cycle: plan.cycle, frames: plannedFrames(plan, product), mapData }),
      surfaces: (['native', 'fine'] as const).filter(id => layers[id].length).map(id => ({ kind: id, grid: whole.plan[id], gridHash: whole[id].descriptor.gridHash }))
    },
    mapRoot: { key, bytes: rootBytes }
  };
}

/** Repack hour packs into serving groups, then use the ordinary full-build validator/publisher. */
export async function finalizeBuild(options: ForecastInputs & { plan: BuildPlan; store?: ObjectStorage } & Pick<BuildOptions, 'out' | 'signal' | 'onValidated'>): Promise<string> {
  options = { ...options, signal: untilDeadline(options.signal, options.plan.deadlineAt) };
  const assemblyStartedAt = Date.now();
  const root = resolve(options.out);
  options.signal?.throwIfAborted();
  const admitted = await admitPlan(options.plan, options), { plan, prepared: whole, identity } = admitted;
  options = { ...options, product: admitted.product };
  const entries = await readdir(localPath(root, 'shards'), { withFileTypes: true });
  const expected = plan.groups.map((_, i) => String(i));
  if (entries.some(entry => !entry.isDirectory()) || !sameJsonValue(entries.map(entry => entry.name).sort(), expected.sort())) throw new Error('Missing or extra forecast shard directories');
  if (options.store) await stagePlanTerrain(root, plan, whole, options.store, { needFineTerrain: true, needTerrainReference: false }, options.signal);
  const receipts = await readShardReceipts(root, plan, options.product, whole, options.provider.maxLevels);
  // A blank lift map must not replace the live build; any other empty layer publishes and is counted for the health check.
  const frameSummaries = receipts.flatMap(receipt => Object.values(receipt.metrics.frames));
  const blankLift = liftLayersWithoutData(frameSummaries);
  if (blankLift.length) throw new Error(`Forecast run has no valid ${blankLift.join(', ')} cell in any map hour`);
  const emptyLayers = emptyLayerFrames(frameSummaries);
  const assembledWind = await assembleWindData(root, plan, whole, receipts, options.store, options.signal);
  const mapData = assembledWind?.reference;
  const { capacity, layouts, profileLayout } = planWholeDomainCapacity(wholeDomainCapacityInput(options.product, options.provider, whole, plan.groups, false));
  if (capacity.violations.length) throw new Error(`Whole-domain build exceeds capacity: ${capacity.violations.join('; ')}`);
  const terrainData = await loadSparsePreparedTerrain({ ref: whole.terrain, out: root, grid: whole.plan.fine,
    coverage: whole.fine.mask.coverage, coverageDescriptor: whole.fine.bytes, signal: options.signal, collect: false });
  const surfaces: WholeDomainSurfaceResult[] = [];
  const sampleGroups: Partial<Record<'native' | 'fine', ManifestV5['surfaces'][number]['samples']['shards']>> = {};
  const servingObjects: ObjectReceipt[] = [];
  const scalarPhasesMs = { scalarStageMs: 0, scalarMergeMs: 0, scalarUploadMs: 0 };
  let profileGroups: NonNullable<ManifestV5['surfaces'][number]['profiles']>['groups'] | undefined;
  for (const id of ['native', 'fine'] as const) {
    const layout = id === 'native' ? layouts.native : layouts.fine, info = id === 'native' ? whole.native : whole.fine;
    const layers = id === 'native' ? whole.nativeSurfaceLayers : whole.fineSurfaceLayers;
    if (!layout || !layers.length) continue;
    const written = await writeServingGroups({ root, model: plan.model, buildId: plan.buildId, surfaceId: id,
      grid: id === 'native' ? whole.plan.native : whole.plan.fine, blockIds: info.mask.coverage.blockIds, layers: layers.length,
      parts: hourSampleParts(receipts, plan, options.product, id), store: options.store, signal: options.signal });
    sampleGroups[id] = written.shards;
    servingObjects.push(...written.objects);
    scalarPhasesMs.scalarStageMs += written.phasesMs.stageMs;
    scalarPhasesMs.scalarMergeMs += written.phasesMs.mergeMs;
    scalarPhasesMs.scalarUploadMs += written.phasesMs.uploadMs;
    const shards = written.shards;
    let profiles: WholeDomainSurfaceResult['profiles'];
    if (id === 'native' && profileLayout) {
      const recordBytes = profileLayout.recordBytes, groups: NonNullable<typeof profileGroups> = [];
      let profileFirstFrame = 0;
      for (const receipt of receipts) {
        const part = receipt.surfaces.find(surface => surface.id === 'native')?.profiles;
        if (!part) throw new Error('Forecast shard is missing native profiles');
        const frameCount = plan.groups[receipt.shard]!.length;
        groups.push({ firstFrame: profileFirstFrame, frameCount, shards: part.shards });
        profileFirstFrame += frameCount;
      }
      profileGroups = groups;
      profiles = { levelCount: options.provider.maxLevels, recordBytes, shards: groups.flatMap(group => group.shards),
        layout: profileLayout };
    }
    surfaces.push({ kind: id, grid: id === 'native' ? whole.plan.native : whole.plan.fine, gridHash: info.descriptor.gridHash,
      coverage: { id: info.descriptor.id, hash: info.hash, maskKey: `coverage/${info.hash}/manifest.json`, maxZoom: options.product.maxNativeZoom, gridHash: info.descriptor.gridHash },
      layers: [...layers], layout, shards, ...(profiles ? { profiles } : {}), ...(id === 'fine' ? { terrain: { dataId: terrainData.descriptor.dataId, verticalDatum: terrainData.descriptor.source.verticalDatum,
      surface: terrainData.descriptor.source.surface, ref: whole.terrain, layoutVersion: 1 as const } } : {}) });
  }
  const phasesMs = { acquireMs: 0, deriveMs: 0, packMs: 0, renderMs: 0, uploadMs: 0 };
  for (const receipt of receipts) for (const key of Object.keys(phasesMs) as (keyof typeof phasesMs)[]) phasesMs[key] += receipt.metrics.phasesMs[key];
  const frames = plannedFrames(plan, options.product);
  const result: FinishWholeDomainOptions['result'] = { cycle: plan.cycle, forcingCycle: plan.forcingCycle, forcingModel: plan.forcingModel, frames,
    receipts: receipts.flatMap(receipt => receipt.provenance), surfaces, capacity,
    metrics: { phasesMs: { ...phasesMs, ...scalarPhasesMs }, renderer: { shards: receipts.map(receipt => receipt.metrics.renderer) }, emptyLayers,
      peakRssBytes: Math.max(plan.preparation.peakRssBytes, process.resourceUsage().maxRSS * 1024, ...receipts.map(receipt => receipt.metrics.peakRssBytes)) } };
  const hourObjects = options.store ? receipts.flatMap(receipt => {
    if (!receipt.objects) throw new Error('Forecast shard lacks remote object receipts');
    return receipt.objects;
  }) : undefined;
  const hourSampleKeys = new Set(receipts.flatMap(receipt => receipt.surfaces.flatMap(surface => surface.shards.map(shard => shard.key))));
  const objects = hourObjects ? [...hourObjects.filter(object => !hourSampleKeys.has(object.key)), ...servingObjects, ...(assembledWind?.objects ?? [])] : undefined;
  options.signal?.throwIfAborted();
  if (objects) await writeReceipt(localPath(root, `builds/${plan.model}/${plan.buildId}/serving-receipts.json`), { version: 1, planHash: planHash(plan), objects: servingObjects });
  return finishWholeDomain({ ...options, prepared: whole, result, identity, buildId: plan.buildId, createdAt: plan.createdAt, preparation: plan.preparation, assemblyStartedAt, sampleGroups, profileGroups, mapData,
    ...(objects ? { remote: { store: options.store!, objects, signal: options.signal } } : {}) });
}

async function inputsFor(modelId: string, numericWind = false): Promise<ForecastInputs> {
  const product = getProduct(modelId);
  if (!product) throw new Error(`No forecast product for ${modelId}`);
  return { product, provider: getForecastProvider(modelId, { numericWind }), mask: await loadCoverage(product) };
}
export async function readBuildPlan(path: string): Promise<BuildPlan> {
  return planSchema.parse(parseBoundedJson(await readLocalFile(path, MAX_MANIFEST_BYTES)));
}
export async function createForecastPlan(modelId: string, options: PlanOptions): Promise<BuildPlan> {
  const inputs = await inputsFor(modelId, options.numericWind === true);
  return createBuildPlan({ ...options, ...inputs });
}
export async function buildForecastShard(planPath: string, shard: number, options: Pick<BuildOptions, 'out' | 'cacheDir' | 'signal'> & { store?: ObjectStorage }): Promise<string> {
  const plan = await readBuildPlan(planPath);
  return buildShard({ ...options, ...await inputsFor(plan.model, plan.numericWind === true), plan, shard });
}
export async function finalizeForecastBuild(planPath: string, options: Pick<BuildOptions, 'out' | 'signal' | 'onValidated'> & { store?: ObjectStorage }): Promise<string> {
  const plan = await readBuildPlan(planPath);
  return finalizeBuild({ ...options, ...await inputsFor(plan.model, plan.numericWind === true), plan });
}
export async function outlineForecastBuild(planPath: string, options: Pick<BuildOptions, 'out' | 'signal'> & { store: ObjectStorage }) {
  const plan = await readBuildPlan(planPath);
  return outlineBuild({ ...options, ...await inputsFor(plan.model, plan.numericWind === true), plan });
}

/** Match a build to its shard receipts. Callers pass the returned receipts to `validateBuild`, which HEADs them. */
export async function verifyBuildReceipts(root: string, manifest: ManifestV5, store: ObjectStorage, signal?: AbortSignal, trustedInputs?: ForecastInputs, onNumericReceipts?: (receipts: ObjectReceipt[]) => void): Promise<ObjectReceipt[]> {
  const plan = await readBuildPlan(localPath(root, 'plan.json'));
  const inputs = trustedInputs ?? await inputsFor(plan.model, plan.numericWind === true), admitted = await admitPlan(plan, { ...inputs, out: root, signal }, true);
  if (manifest.model !== plan.model || manifest.buildId !== plan.buildId || manifest.cycle !== plan.cycle
      || manifest.createdAt !== plan.createdAt || !sameJsonValue(manifest.recipe, plan.recipe)
      || manifest.source.forcingCycle !== plan.forcingCycle
      || manifest.source.forcingModel !== plan.forcingModel) throw new Error('Manifest forecast plan identity mismatch');
  const whole = admitted.prepared;
  await stagePlanTerrain(root, plan, whole, store, { needFineTerrain: true, needTerrainReference: Boolean(whole.terrainReference) }, signal);
  for (const [hash, reference] of Object.entries(manifest.tool.pagedCoverage ?? {})) {
    const dependency = plan.dependencies!.find(item => item.key === `coverage/${hash}/paged-v1/root.json`);
    if (!dependency || dependency.bytes !== reference.bytes || dependency.sha256 !== reference.sha256) throw new Error('Manifest paged coverage identity mismatch');
  }
  const receipts = await readShardReceipts(root, plan, admitted.product, whole, inputs.provider.maxLevels);
  if (receipts.some(receipt => !receipt.objects)) throw new Error('Forecast shard lacks remote object receipts');
  const assembledWind = await assembleWindData(root, plan, whole, receipts, store, signal, true);
  const mapData = assembledWind?.reference;
  if (manifest.mapData && (!mapData || !sameObjectRef(manifest.mapData, mapData))) throw new Error('Manifest numeric wind identity mismatch');
  if (plan.numericWind && assembledWind) onNumericReceipts?.(assembledWind.objects);
  const baseReceipts = await verifyPublicationReceipts({ root, manifest, store, plan, receipts, product: admitted.product, whole, signal });
  return [...baseReceipts, ...(assembledWind?.objects ?? [])];
}
