import { DAY_MS, HOUR_MS } from '@av/contracts/time';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createWholeDomainDescriptors, encodeBoundedJson, manifestV5Schema, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS,
  MAX_PROVENANCE_BYTES, MAX_PROVENANCE_JSON_TOKENS, PAGED_SPARSE_ROOT_LIMIT, parseBoundedJson, PROFILE_PACK_FORMAT, renderedFrames, RETENTION_DAYS, sameJsonValue, SAMPLE_BLOCK_SIZE, TERRAIN_CLEARANCE_METHOD, terrainColumnMethodForProduct,
  type ManifestV5 } from '@av/contracts';
import type { BuildStamp, ForecastInputs } from '../frame-build.js';
import { failureReason } from '../failure.js';
import { BUILD_BUDGETS, checkPerformance, rendererTotals } from '../capacity.js';
import { finalizeValidatedMetrics, validateBuild, type ValidatedBuild } from '../validate.js';
import { localPath, readLocalFile, sha256 } from '../local-file.js';
import { writeServingGroups } from '../serving-groups.js';
import type { EmptyLayers } from '../summary.js';
import type { WholeDomainFrameResult } from './frames.js';
import type { WholeDomainPrepared } from './prepare.js';
import type { ObjectStorage } from '../storage.js';
import type { ObjectReceipt } from '../immutable-upload.js';

export interface FinishWholeDomainOptions extends ForecastInputs, BuildStamp {
  out: string; signal?: AbortSignal;
  prepared: WholeDomainPrepared;
  result: Omit<WholeDomainFrameResult, 'metrics'> & {
    metrics: Pick<WholeDomainFrameResult['metrics'], 'phasesMs' | 'renderer' | 'peakRssBytes'> & { emptyLayers?: EmptyLayers };
  };
  identity: { recipe: ManifestV5['recipe']; scienceHash: string; components: Record<string, string> };
  preparation?: { elapsedMs: number; peakRssBytes: number };
  assemblyStartedAt?: number;
  sampleGroups?: Partial<Record<'native' | 'fine', ManifestV5['surfaces'][number]['samples']['shards']>>;
  profileGroups?: NonNullable<ManifestV5['surfaces'][number]['profiles']>['groups'];
  mapData?: ManifestV5['mapData'];
  remote?: { store: ObjectStorage; objects: ObjectReceipt[]; signal?: AbortSignal };
  onValidated?: (result: ValidatedBuild, path: string) => Promise<void>;
}

const FINALIZE_PHASE_KEYS = new Set(['scalarStageMs', 'scalarMergeMs', 'scalarUploadMs', 'assemblyMs', 'validateMs']);
const isNonNegativeNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isPlainRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function sameDeterministicMetrics(local: ManifestV5['metrics'], stored: ManifestV5['metrics']): boolean {
  const localKeys = Object.keys(local).sort(), storedKeys = Object.keys(stored).sort();
  if (!sameJsonValue(localKeys, storedKeys)) return false;
  for (const key of localKeys) {
    if (key === 'elapsedMs' || key === 'peakRssBytes') {
      if (!isNonNegativeNumber(stored[key])) return false;
      continue;
    }
    if (key === 'phasesMs') {
      if (!isPlainRecord(local.phasesMs) || !isPlainRecord(stored.phasesMs)) return false;
      const localPhases = Object.keys(local.phasesMs).sort(), storedPhases = Object.keys(stored.phasesMs).sort();
      if (!sameJsonValue(localPhases, storedPhases)) return false;
      for (const phase of localPhases) {
        if (!isNonNegativeNumber(stored.phasesMs[phase])) return false;
        if (FINALIZE_PHASE_KEYS.has(phase)) {
          if (stored.phasesMs[phase] > BUILD_BUDGETS.elapsedMs) return false;
        } else if (!sameJsonValue(local.phasesMs[phase], stored.phasesMs[phase])) return false;
      }
      continue;
    }
    if (!sameJsonValue(local[key], stored[key])) return false;
  }
  return true;
}

/**
 * A retried finalize pass measures new timings and RSS. When an earlier attempt already stored
 * `manifest.json` in R2 and its bytes differ only in finalize runtime metrics while still passing
 * performance budgets, adopt those bytes so the immutable write reconciles; any other difference
 * keeps the local manifest for `writeImmutable` to reject.
 */
async function adoptStoredManifest(
  root: string,
  store: Pick<ObjectStorage, 'head' | 'get'>,
  validated: ValidatedBuild,
  local: ManifestV5,
  signal?: AbortSignal
): Promise<ValidatedBuild | null> {
  const key = `builds/${local.model}/${local.buildId}/manifest.json`;
  const head = await store.head(key, signal);
  if (!head || !Number.isSafeInteger(head.size) || head.size < 1 || head.size > MAX_MANIFEST_BYTES || !head.etag) return null;
  const stored = await store.get(key, undefined, head.size, signal, undefined, { etag: head.etag, bytes: head.size });
  if (!stored || stored.bytes.byteLength !== head.size) return null;
  let parsed: ManifestV5;
  try { parsed = manifestV5Schema.parse(parseBoundedJson(stored.bytes, MAX_MANIFEST_JSON_TOKENS)); }
  catch { return null; }
  if (!sameJsonValue({ ...parsed, metrics: {} }, { ...local, metrics: {} })) return null;
  if (!sameDeterministicMetrics(local.metrics, parsed.metrics)) return null;
  if (!checkPerformance(parsed).passed) return null;
  const adopted = finalizeValidatedMetrics(root, validated, parsed.metrics);
  if (Buffer.compare(encodeBoundedJson(adopted.manifest, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS), stored.bytes) !== 0) return null;
  return adopted;
}

/** Manifest fields the plan and the map data settle, before publication merges the samples. */
export function manifestOutline({ product, buildId, createdAt, cycle, frames, mapData }: {
  product: ForecastInputs['product']; buildId: string; createdAt: string; cycle: string; frames: ManifestV5['frames']; mapData?: ManifestV5['mapData'];
}) {
  const { mapEndHour } = product;
  return {
    descriptors: createWholeDomainDescriptors(product), model: product.modelId, buildId, frames,
    expiresAt: new Date(Date.parse(createdAt) + RETENTION_DAYS * DAY_MS).toISOString(),
    ...(mapEndHour === undefined ? {} : { mapFrameCount: frames.filter(frame => Date.parse(frame.validTime) - Date.parse(cycle) <= mapEndHour * HOUR_MS).length }),
    ...(mapData ? { mapData } : {})
  };
}

export async function finishWholeDomain(options: FinishWholeDomainOptions): Promise<string> {
  const assemblyStartedAt = options.assemblyStartedAt ?? Date.now();
  const { product, provider, buildId, createdAt, result, prepared } = options;
  const root = resolve(options.out), started = Date.parse(createdAt), prefix = `builds/${product.modelId}/${buildId}`;
  await mkdir(localPath(root, prefix), { recursive: true });
  let phase = 'provenance';
  try {
    const outline = manifestOutline({ product, buildId, createdAt, cycle: result.cycle, frames: result.frames, mapData: options.mapData });
    const { descriptors } = outline, mapFrames = renderedFrames(outline).length;
    const temporalApproximation = descriptors.layers['usable-lift-msl']!.timeSupport === 'valid-time'
      ? 'instantaneous flux with endpoint profile' : 'interval flux with endpoint profile';
    const provenanceKey = `${prefix}/provenance.json`, provenancePath = localPath(root, provenanceKey);
    const provenanceBytes = encodeBoundedJson({ version: 2, model: product.modelId, buildId, cycle: result.cycle, provider: provider.provider,
      temporalApproximation, frames: result.receipts }, MAX_PROVENANCE_BYTES, MAX_PROVENANCE_JSON_TOKENS);
    if (!('shards' in result.metrics.renderer)) await writeFile(localPath(root, `${prefix}/diagnostics.json`),
      encodeBoundedJson({ ...result.metrics, capacity: result.capacity }, MAX_PROVENANCE_BYTES, MAX_PROVENANCE_JSON_TOKENS), { flag: 'wx' });
    await mkdir(dirname(provenancePath), { recursive: true });
    await writeFile(provenancePath, provenanceBytes, { flag: 'wx' });
    if (result.forcingModel !== undefined && result.forcingModel !== product.forcingModel) {
      throw new Error(`Forecast build forcingModel ${result.forcingModel} differs from configured forcingModel ${product.forcingModel ?? 'none'}`);
    }
    const refinementMethod = terrainColumnMethodForProduct(product);
    // In sequence: each compaction admits itself against the same free disk and memory.
    const surfaces = [];
    for (const surface of result.surfaces) {
      const surfaceFrames = surface.kind === 'fine' ? mapFrames : result.frames.length;
      const layout = surface.layout, channelCount = surfaceFrames * surface.layers.length;
      const baseSamples = { blockSize: SAMPLE_BLOCK_SIZE, channelOrder: 'frame-then-layer' as const,
        channelCount, coverageHash: surface.coverage.hash, blockCount: layout.blockCount, storedCells: layout.storedCells };
      const groups = options.sampleGroups?.[surface.kind] ?? (surfaceFrames > 24
        ? (await writeServingGroups({ root, model: product.modelId, buildId, surfaceId: surface.kind, grid: surface.grid,
            blockIds: (surface.kind === 'native' ? prepared.native : prepared.fine).mask.coverage.blockIds, layers: surface.layers.length,
            parts: [{ firstFrame: 0, frameCount: surfaceFrames, shards: surface.shards! }], signal: options.signal })).shards
        : surface.shards!.map((shard, blockShard) => ({ group: 0, firstFrame: 0, frameCount: surfaceFrames, blockShard,
            firstBlock: shard.firstBlock, blockCount: shard.blockCount, storedCells: shard.storedCells,
            bytes: shard.bytes, key: shard.key, sha256: shard.sha256 })));
      const samples = { ...baseSamples, format: 'frame-group-block-shards-v1' as const, shards: groups };
      surfaces.push({ id: surface.kind, kind: surface.kind, grid: surface.grid, gridHash: surface.gridHash,
        coverage: { ...surface.coverage }, layers: [...surface.layers], samples,
        ...(surface.profiles ? { profiles: { format: PROFILE_PACK_FORMAT, blockSize: SAMPLE_BLOCK_SIZE,
          levelCount: surface.profiles.levelCount, recordBytes: surface.profiles.recordBytes, coverageHash: surface.coverage.hash,
          blockCount: surface.profiles.layout.blockCount, storedCells: surface.profiles.layout.storedCells,
          groups: options.profileGroups ?? [{ firstFrame: 0, frameCount: result.frames.length, shards: surface.profiles.shards }] } } : {}),
        ...(surface.terrain ? { terrain: { dataId: surface.terrain.dataId, key: surface.terrain.ref.key, sha256: surface.terrain.ref.sha256,
          verticalDatum: surface.terrain.verticalDatum, surface: surface.terrain.surface, gridHash: surface.gridHash,
          coverageHash: surface.coverage.hash, layoutVersion: 1 as const } } : {}) });
    }
    const pagedCoverage: NonNullable<ManifestV5['tool']['pagedCoverage']> = {};
    for (const { coverage } of surfaces) {
      const bytes = await readLocalFile(localPath(root, `coverage/${coverage.hash}/paged-v1/root.json`), PAGED_SPARSE_ROOT_LIMIT);
      pagedCoverage[coverage.hash] = { sha256: sha256(bytes), bytes: bytes.length };
    }
    const base = {
      version: 5 as const, ...outline, recipe: options.identity.recipe, cycle: result.cycle, createdAt,
      method: { id: [...new Set(product.layers.map(layer => descriptors.layers[layer].methodId))].join('+'), hash: options.identity.scienceHash },
      layers: [...product.layers], artifacts: [], surfaces,
      source: { provider: provider.provider, model: product.modelId, temporalApproximation,
        frameCount: result.frames.length, provenanceKey, provenanceSha256: sha256(provenanceBytes),
        ...(result.forcingModel ? { forcingModel: result.forcingModel } : {}),
        ...(result.forcingCycle ? { forcingCycle: result.forcingCycle } : {}),
        terrain: { dataId: surfaces.find(surface => surface.terrain)?.terrain?.dataId ?? '', key: prepared.terrain.key, sha256: prepared.terrain.sha256, arrayBytes: prepared.terrain.arrayBytes } },
      tool: { pagedCoverage, components: options.identity.components, node: process.version,
        terrainMethod: refinementMethod.id, terrainClearance: TERRAIN_CLEARANCE_METHOD.id,
        ...(surfaces.some(surface => surface.profiles) ? { profileDewpointReference: 'liquid-vapor-pressure' as const } : {}),
        useStoredMslNoLift: true },
      palettes: descriptors.palettes.map(palette => palette.id), metrics: {}
    };
    const tValidate = Date.now();
    phase = 'validate';
    const validated = await validateBuild(root, manifestV5Schema.parse(base), options.mask, product, options.remote);
    const completed = finalizeValidatedMetrics(root, validated, {
      elapsedMs: Date.now() - started,
      renderer: rendererTotals(result.metrics.renderer),
      peakRssBytes: Math.max(result.metrics.peakRssBytes, options.preparation?.peakRssBytes ?? 0, process.resourceUsage().maxRSS * 1024),
      phasesMs: { ...result.metrics.phasesMs, ...(options.preparation ? { preparationMs: options.preparation.elapsedMs } : {}), assemblyMs: tValidate - assemblyStartedAt, validateMs: Date.now() - tValidate },
      active: prepared.acquisitionActive.length, capacity: result.capacity,
      packing: { nativeIndexBytes: result.surfaces.find(s => s.kind === 'native')?.layout.indexBytes ?? 0,
        fineIndexBytes: result.surfaces.find(s => s.kind === 'fine')?.layout.indexBytes ?? 0 },
      ...(Object.keys(result.metrics.emptyLayers ?? {}).length ? { emptyLayers: result.metrics.emptyLayers } : {})
    });
    const performance = checkPerformance(completed.manifest);
    if (!performance.passed) throw new Error(`Whole-domain build exceeds performance budget: ${performance.failures.join('; ')}`);
    const adoptSignal = options.remote && options.signal && options.remote.signal && options.signal !== options.remote.signal
      ? AbortSignal.any([options.signal, options.remote.signal])
      : (options.remote?.signal ?? options.signal);
    const finalBuild = (options.remote ? await adoptStoredManifest(root, options.remote.store, validated, completed.manifest, adoptSignal) : null) ?? completed;
    const path = localPath(root, `${prefix}/manifest.json`);
    phase = 'write-manifest';
    await writeFile(path, encodeBoundedJson(finalBuild.manifest, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS), { flag: 'wx' });
    await writeFile(localPath(root, `${prefix}/progress.json`), JSON.stringify({ state: 'validated', buildId, elapsedMs: Date.now() - started, version: 5 }));
    options.signal?.throwIfAborted();
    phase = 'on-validated';
    await options.onValidated?.(finalBuild, path);
    return path;
  } catch (error) {
    await writeFile(localPath(root, `${prefix}/failure.json`), JSON.stringify({ version: 1, state: 'failed', buildId, provider: provider.id,
      cycle: result.cycle, phase, failedFrameHour: null, completedFrames: result.frames.length, elapsedMs: Date.now() - started,
      cancelled: options.signal?.aborted ?? false, error: failureReason(error) })).catch(() => {});
    throw error;
  }
}
