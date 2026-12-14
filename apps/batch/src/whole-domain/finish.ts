import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createWholeDomainDescriptors, encodeBoundedJson, liftRenderStyle, PALETTES, manifestV5Schema, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS,
  MAX_PROVENANCE_BYTES, MAX_PROVENANCE_JSON_TOKENS, PAGED_SPARSE_ROOT_LIMIT, PROFILE_PACK_FORMAT, RETENTION_DAYS, SAMPLE_BLOCK_SIZE, TERRAIN_CLEARANCE_METHOD, terrainColumnMethodForProduct,
  type ManifestV5 } from '@av/contracts';
import type { BuildStamp, ForecastInputs } from '../frame-build.js';
import { failureReason } from '../failure.js';
import { checkPerformance, rendererTotals } from '../capacity.js';
import { RASTER_SAMPLING } from '../raster.js';
import { finalizeValidatedMetrics, validateBuild, type ValidatedBuild } from '../validate.js';
import { localPath, readLocalFile, sha256 } from '../local-file.js';
import { writeServingGroups } from '../serving-groups.js';
import type { WholeDomainFrameResult } from './frames.js';
import type { WholeDomainPrepared } from './prepare.js';
import type { ObjectStorage } from '../storage.js';
import type { ObjectReceipt } from '../immutable-upload.js';

export interface FinishWholeDomainOptions extends ForecastInputs, BuildStamp {
  out: string; signal?: AbortSignal;
  prepared: WholeDomainPrepared;
  result: Omit<WholeDomainFrameResult, 'metrics'> & {
    metrics: Pick<WholeDomainFrameResult['metrics'], 'phasesMs' | 'renderer' | 'peakRssBytes'> & Partial<Pick<WholeDomainFrameResult['metrics'], 'frames'>>;
  };
  identity: { recipe: ManifestV5['recipe']; scienceHash: string; components: Record<string, string> };
  preparation?: { elapsedMs: number; peakRssBytes: number };
  assemblyStartedAt?: number;
  sampleGroups?: Partial<Record<'native' | 'fine', ManifestV5['surfaces'][number]['samples']['shards']>>;
  profileGroups?: NonNullable<ManifestV5['surfaces'][number]['profiles']>['groups'];
  mapData?: ManifestV5['mapData'];
  /** The parent run behind a regional model's cycle (`BuildPlan.forcingCycle`). */
  forcingCycle?: string;
  remote?: { store: ObjectStorage; objects: ObjectReceipt[]; signal?: AbortSignal };
  onValidated?: (result: ValidatedBuild, path: string) => Promise<void>;
}

export async function finishWholeDomain(options: FinishWholeDomainOptions): Promise<string> {
  const assemblyStartedAt = options.assemblyStartedAt ?? Date.now();
  const { product, provider, buildId, createdAt, result, prepared } = options;
  const root = resolve(options.out), started = Date.parse(createdAt), prefix = `builds/${product.modelId}/${buildId}`;
  await mkdir(localPath(root, prefix), { recursive: true });
  let phase = 'provenance';
  try {
    const descriptors = createWholeDomainDescriptors(product);
    const temporalApproximation = descriptors.layers['usable-lift-msl']!.timeSupport === 'valid-time'
      ? 'instantaneous flux with endpoint profile' : 'interval flux with endpoint profile';
    const provenanceKey = `${prefix}/provenance.json`, provenancePath = localPath(root, provenanceKey);
    const provenanceBytes = encodeBoundedJson({ version: 2, model: product.modelId, buildId, cycle: result.cycle, provider: provider.provider,
      temporalApproximation, frames: result.receipts }, MAX_PROVENANCE_BYTES, MAX_PROVENANCE_JSON_TOKENS);
    if (!('shards' in result.metrics.renderer)) await writeFile(localPath(root, `${prefix}/diagnostics.json`),
      encodeBoundedJson({ ...result.metrics, capacity: result.capacity }, MAX_PROVENANCE_BYTES, MAX_PROVENANCE_JSON_TOKENS), { flag: 'wx' });
    await mkdir(dirname(provenancePath), { recursive: true });
    await writeFile(provenancePath, provenanceBytes, { flag: 'wx' });
    const mapFrames = result.frames.filter(frame => product.mapEndHour === undefined || Date.parse(frame.validTime) - Date.parse(result.cycle) <= product.mapEndHour * 3_600_000).length;
    const refinementMethod = terrainColumnMethodForProduct(product);
    // A coarse raster pyramid is only publishable beside the numeric map-data that draws the detail.
    if (!options.mapData && result.artifacts.some(artifact => artifact.maxZoom !== undefined)) throw new Error('Coarse raster tiles require numeric map-data');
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
      version: 5 as const, descriptors, recipe: options.identity.recipe, model: product.modelId, buildId, cycle: result.cycle, createdAt,
      expiresAt: new Date(started + RETENTION_DAYS * 86400000).toISOString(),
      method: { id: [...new Set(product.layers.map(layer => descriptors.layers[layer].methodId))].join('+'), hash: options.identity.scienceHash },
      frames: result.frames, ...(product.mapEndHour === undefined ? {} : { mapFrameCount: mapFrames }),
      ...(options.mapData ? { mapData: options.mapData } : {}), layers: [...product.layers], artifacts: result.artifacts, surfaces,
      source: { provider: provider.provider, model: product.modelId, temporalApproximation,
        frameCount: result.frames.length, provenanceKey, provenanceSha256: sha256(provenanceBytes), ...(options.forcingCycle ? { forcingCycle: options.forcingCycle } : {}),
        terrain: { dataId: surfaces.find(surface => surface.terrain)?.terrain?.dataId ?? '', key: prepared.terrain.key, sha256: prepared.terrain.sha256, arrayBytes: prepared.terrain.arrayBytes } },
      tool: { pagedCoverage, components: options.identity.components, node: process.version,
        ...(result.artifacts.length ? { tileFormat: 'webp', liftRenderStyle: liftRenderStyle(PALETTES.lift.interpolation) } : {}),
        terrainMethod: refinementMethod.id, terrainClearance: TERRAIN_CLEARANCE_METHOD.id,
        ...(surfaces.some(surface => surface.profiles) ? { profileDewpointReference: 'liquid-vapor-pressure' as const } : {}),
        ...RASTER_SAMPLING },
      palettes: descriptors.palettes.map(palette => palette.id), metrics: {}
    };
    const tValidate = Date.now();
    phase = 'validate';
    const validated = await validateBuild(root, manifestV5Schema.parse(base), options.mask, product, options.remote);
    const belowGroundBridgeExceeded: Record<string, number> = {};
    for (const [frameId, summary] of Object.entries(result.metrics.frames ?? {})) {
      const tc = summary.terrainColumn;
      if (!tc || typeof tc !== 'object' || Array.isArray(tc)) continue;
      const observed = (tc as { belowGroundBridgeExceeded?: unknown }).belowGroundBridgeExceeded;
      if (typeof observed === 'number' && Number.isSafeInteger(observed) && observed >= 0) belowGroundBridgeExceeded[frameId] = observed;
    }
    const completed = finalizeValidatedMetrics(root, validated, {
      elapsedMs: Date.now() - started,
      renderer: rendererTotals(result.metrics.renderer),
      peakRssBytes: Math.max(result.metrics.peakRssBytes, options.preparation?.peakRssBytes ?? 0, process.resourceUsage().maxRSS * 1024),
      phasesMs: { ...result.metrics.phasesMs, ...(options.preparation ? { preparationMs: options.preparation.elapsedMs } : {}), assemblyMs: tValidate - assemblyStartedAt, validateMs: Date.now() - tValidate },
      active: prepared.acquisitionActive.length, capacity: result.capacity,
      packing: { nativeIndexBytes: result.surfaces.find(s => s.kind === 'native')?.layout.indexBytes ?? 0,
        fineIndexBytes: result.surfaces.find(s => s.kind === 'fine')?.layout.indexBytes ?? 0 },
      ...(Object.keys(belowGroundBridgeExceeded).length ? { terrainColumn: { belowGroundBridgeExceeded } } : {})
    });
    const performance = checkPerformance(completed.manifest);
    if (!performance.passed) throw new Error(`Whole-domain build exceeds performance budget: ${performance.failures.join('; ')}`);
    const path = localPath(root, `${prefix}/manifest.json`);
    phase = 'write-manifest';
    await writeFile(path, encodeBoundedJson(completed.manifest, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS), { flag: 'wx' });
    await writeFile(localPath(root, `${prefix}/progress.json`), JSON.stringify({ state: 'validated', buildId, elapsedMs: Date.now() - started, version: 5 }));
    options.signal?.throwIfAborted();
    phase = 'on-validated';
    await options.onValidated?.(completed, path);
    return path;
  } catch (error) {
    await writeFile(localPath(root, `${prefix}/failure.json`), JSON.stringify({ version: 1, state: 'failed', buildId, provider: provider.id,
      cycle: result.cycle, phase, failedFrameHour: null, completedFrames: result.frames.length, elapsedMs: Date.now() - started,
      cancelled: options.signal?.aborted ?? false, error: failureReason(error) })).catch(() => {});
    throw error;
  }
}
