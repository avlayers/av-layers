import { CELL_BYTES, coverageAtZoom, rasterZoomFor, isConvergenceLayer, isStarRatingLayer, layerSurface, mapFrameCount, MAX_FORECAST_SHARDS, MAX_TILE_BYTES, publishesNativeProfiles, RASTER_TILE_SIZE, renderedLayers, TERRAIN_COLUMN_METHOD, type CoverageMask, type LayerId, type ProductDefinition, type SparseCoverageMask, type WholeDomainGrid } from '@av/contracts';
import { convergenceWorkingBytes, DENSE_FRAME_LAYERS, starRatingWorkingBytes, prepareShardedSamplePackLayout, profileRecordBytes, type ShardedSamplePackLayout } from '@av/forecast';
import type { PreparedPackedTerrainColumns } from '@av/forecast/refinement';
import { BUILD_BUDGETS, MAX_V5_SHARD_BYTES, normalizedFrameBytes } from '../capacity.js';
import { rasterWorkerCount, RASTER_WORKER_RESERVE_BYTES } from '../raster-pool.js';
import { ASSET_MAX_BYTES } from '../terrain/contract.js';
import { samplePackAssemblyBufferBytes, samplePackWriterBufferBytes } from '../sample-pack-v5.js';
import { PREPARED_TERRAIN_CELL_BYTES } from '../terrain/sparse.js';
import type { ForecastProvider } from '../provider.js';

export const MAX_PACKED_COLUMN_BYTES = 512 * 1024 * 1024;
const WIND_WORKING_SET_RESERVE_BYTES = 8 * 1024 * 1024;

interface WholeDomainCapacityInput {
  product: ProductDefinition;
  plan: WholeDomainGrid;
  nativeBlocks: Uint32Array;
  nativeActive: number;
  maxLevels?: number;
  retainedGeometryFields?: number;
  sourceMappingBytesPerCell?: number;
  auxiliarySurfaceFields?: number;
  auxiliaryLevelFields?: number;
  groupFrames?: number;
  /** Distinct `[frames, mapFrames]` of the shard groups; with more than one, the working set is that of the worst shard. */
  groupShapes?: readonly (readonly [number, number])[];
  fine: SparseCoverageMask;
  /** The dense native mask the build holds for derivation. */
  nativeMaskBytes: number;
  frames: number;
  mapFrames?: number;
  nativeLayers: number;
  fineLayers: number;
  columns: Pick<PreparedPackedTerrainColumns, 'byteLength' | 'workspaceBufferBytes' | 'workspaceObjectBudgetBytes' | 'outputBufferBytes'>;
  terrainBytes: number;
  windWorkingSetBytes?: number;
  /** Highest zoom of the fine raster pyramid; the coverage zoom when absent. */
  rasterMaxZoom?: number;
}

type CapacityGeometry = {
  plan: WholeDomainGrid;
  native: { mask: SparseCoverageMask };
  nativeMask: CoverageMask;
  fine: { mask: SparseCoverageMask };
  acquisitionActive: Uint32Array;
  columns: WholeDomainCapacityInput['columns'];
  terrain?: { arrayBytes: number };
};

function partitionForecastHours(hours: readonly number[], count: number): number[][] {
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_FORECAST_SHARDS) throw new Error('Invalid forecast shard count');
  const n = Math.min(count, hours.length);
  return Array.from({ length: n }, (_, i) => hours.slice(Math.ceil(i * hours.length / n), Math.ceil((i + 1) * hours.length / n)));
}

/**
 * The workflow shard groups for `hours`, the product's frame hours after `resolveProductFrameHours`. Without
 * `tailFramesPerShard` every hour shares one even split over `execution.shards` (or the test-only `shards` override).
 * With it, map hours (≤ `mapEndHour`) split evenly over the shards the tail does not take, and later hours are chunked
 * by `tailFramesPerShard` at their configured positions, so a dropped hour shrinks only its own group. The map/tail split
 * is read from `hours`.
 */
export function forecastShardGroups(product: Pick<ProductDefinition, 'frameHours' | 'mapEndHour' | 'tailFramesPerShard' | 'execution'>,
  hours: readonly number[], shards?: number): number[][] {
  const tailSize = product.tailFramesPerShard;
  if (tailSize === undefined) return partitionForecastHours(hours, shards ?? product.execution.shards);
  if (shards !== undefined) throw new Error('Forecast shard override requires a product without tail shards');
  const configuredMap = mapFrameCount(product), configuredTail = product.frameHours.length - configuredMap;
  const mapShards = product.execution.shards - Math.ceil(configuredTail / tailSize);
  const split = mapFrameCount({ frameHours: hours, mapEndHour: product.mapEndHour });
  const map = hours.slice(0, split), tail: number[][] = [];
  if (!Number.isSafeInteger(tailSize) || tailSize < 1 || (map.length && mapShards < 1)) throw new Error('Invalid forecast shard count');
  // Tail groups keep their configured boundaries, so companion hours stay together when an hour is dropped.
  let current = -1;
  for (const hour of hours.slice(split)) {
    const index = product.frameHours.indexOf(hour) - configuredMap;
    if (index < 0) throw new Error('Forecast hour is not a configured tail hour');
    const group = Math.floor(index / tailSize);
    if (group === current) tail.at(-1)!.push(hour);
    else { tail.push([hour]); current = group; }
  }
  const groups = [...(map.length ? partitionForecastHours(map, mapShards) : []), ...tail];
  if (!groups.length || groups.length > MAX_FORECAST_SHARDS) throw new Error('Invalid forecast shard count');
  return groups;
}

export function wholeDomainSurfaceLayers(product: ProductDefinition): { native: LayerId[]; fine: LayerId[] } {
  return { native: product.layers.filter(layer => layerSurface(layer) === 'native'), fine: product.layers.filter(layer => layerSurface(layer) === 'fine') };
}

export function wholeDomainCapacityInput(product: ProductDefinition, provider: Pick<ForecastProvider, 'maxLevels' | 'retainedGeometryFields' | 'sourceMappingBytesPerCell' | 'auxiliarySurfaceFields' | 'auxiliaryLevelFields'>,
  geometry: CapacityGeometry, groups: readonly (readonly number[])[], numericWind = false, coarseRaster = false): WholeDomainCapacityInput & { mapFrames: number } {
  const hours = groups.flat(), fine = geometry.fine.mask;
  const nativeBlocks = geometry.native.mask.coverage.blockIds, dense = geometry.nativeMask;
  const layers = wholeDomainSurfaceLayers(product), mapFrames = mapFrameCount({ ...product, frameHours: hours });
  const shapes = new Map(groups.map(group => [group.length, mapFrameCount({ ...product, frameHours: group })] as const).map(shape => [shape.join('/'), shape]));
  return {
    product, plan: geometry.plan, nativeBlocks, nativeActive: geometry.acquisitionActive.length,
    fine, columns: geometry.columns,
    nativeMaskBytes: dense.output.byteLength + dense.halo.byteLength + dense.tiles.byteLength,
    terrainBytes: geometry.terrain?.arrayBytes ?? fine.coverage.offsets[fine.coverage.blockIds.length]! * PREPARED_TERRAIN_CELL_BYTES,
    maxLevels: provider.maxLevels, retainedGeometryFields: provider.retainedGeometryFields ?? 0,
    sourceMappingBytesPerCell: provider.sourceMappingBytesPerCell ?? 0,
    auxiliarySurfaceFields: provider.auxiliarySurfaceFields ?? 0, auxiliaryLevelFields: provider.auxiliaryLevelFields ?? 0,
    frames: hours.length, mapFrames,
    groupFrames: Math.max(...groups.map(group => group.length)), ...(shapes.size > 1 ? { groupShapes: [...shapes.values()] } : {}), nativeLayers: layers.native.length, fineLayers: layers.fine.length,
    ...(numericWind && mapFrames ? { windWorkingSetBytes: WIND_WORKING_SET_RESERVE_BYTES } : {}),
    rasterMaxZoom: rasterZoomFor(product.maxNativeZoom, coarseRaster && mapFrames > 0)
  };
}

export function wholeDomainSampleGroupLayouts(input: Omit<WholeDomainCapacityInput, 'nativeMask'>): { native: ShardedSamplePackLayout | null; fine: ShardedSamplePackLayout | null } {
  const groupFrames = input.groupFrames ?? input.frames;
  const fineFrames = Math.min(input.mapFrames ?? input.frames, groupFrames);
  const fine = fineFrames ? prepareShardedSamplePackLayout(input.plan.fine, input.fine.coverage.blockIds, fineFrames * input.fineLayers, MAX_V5_SHARD_BYTES) : null;
  const native = input.nativeLayers ? prepareShardedSamplePackLayout(input.plan.native, input.nativeBlocks, groupFrames * input.nativeLayers, MAX_V5_SHARD_BYTES) : null;
  return { native, fine };
}

export interface WholeDomainCapacity {
  /** `shardMapFrames` bounds the map frames one shard's receipt lists. */
  frames: number; mapFrames: number; shardMapFrames: number; nativeLayers: number; fineLayers: number; tiles: number; rasterMaxZoom: number;
  nativeStoredCells: number; fineStoredCells: number; nativeSampleBytes: number; fineSampleBytes: number; profileBytes: number; numericBytes: number;
  rasterWorkers: number; deriveWorkers: number; prefetchFrameCount: 0 | 1; deriveFrameCopyBytes: number; rasterSharedInputBytes: number; workingSet: Record<string, number>; estimatedPeakBytes: number; violations: string[];
}

function coveredTiles(mask: Pick<CoverageMask, 'tiles' | 'maxZoom'>): number {
  const bits = (4 ** (mask.maxZoom + 1) - 1) / 3;
  let count = 0;
  for (let i = 0; i < bits; i++) count += (mask.tiles[i >> 3]! >> (i & 7)) & 1;
  return count;
}

export function admitWholeDomain(input: WholeDomainCapacityInput): WholeDomainCapacity {
  return planWholeDomainCapacity(input).capacity;
}

/**
 * Aggregate frames, tiles and numeric bytes cover every group. The working set, workers and prefetch are those of the
 * worst shard the plan runs: no shard holds both the largest group and the most map frames when those differ.
 */
export function planWholeDomainCapacity(input: WholeDomainCapacityInput) {
  const { groupShapes, windWorkingSetBytes, ...shared } = input;
  const { budgetViolations, shardViolations: _aggregate, ...planned } = planCapacity(input);
  if (!groupShapes || groupShapes.length < 2) return planned;
  const shards = groupShapes.map(([frames, mapFrames]) => planCapacity({ ...shared, frames, mapFrames, groupFrames: frames,
    ...(mapFrames && windWorkingSetBytes !== undefined ? { windWorkingSetBytes } : {}) }));
  const worst = shards.reduce((max, shard) => shard.capacity.estimatedPeakBytes > max.capacity.estimatedPeakBytes ? shard : max).capacity;
  const { workingSet, estimatedPeakBytes, prefetchFrameCount, rasterWorkers, deriveWorkers, deriveFrameCopyBytes } = worst;
  return { ...planned, capacity: { ...planned.capacity, shardMapFrames: Math.max(...groupShapes.map(([, mapFrames]) => mapFrames)),
    workingSet, estimatedPeakBytes, prefetchFrameCount, rasterWorkers, deriveWorkers, deriveFrameCopyBytes,
    violations: [...budgetViolations, ...new Set(shards.flatMap(shard => shard.shardViolations))] } };
}

function planCapacity(input: WholeDomainCapacityInput) {
  const { columns, fine, frames, nativeActive, nativeLayers, fineLayers, terrainBytes, nativeMaskBytes } = input;
  const mapFrames = input.mapFrames ?? frames;
  if (!Number.isSafeInteger(frames) || frames < 1 || !Number.isSafeInteger(mapFrames) || mapFrames < 0 || mapFrames > frames) throw new Error('Invalid frame capacity');
  const maxLevels = input.maxLevels ?? 256, retainedGeometryFields = input.retainedGeometryFields ?? 257;
  if (!Number.isSafeInteger(maxLevels) || maxLevels < 1 || maxLevels > 256 || !Number.isSafeInteger(retainedGeometryFields) || retainedGeometryFields < 0 || retainedGeometryFields > 257) throw new Error('Invalid provider capacity');
  const sourceMappingBytesPerCell = input.sourceMappingBytesPerCell ?? 0;
  if (!Number.isSafeInteger(sourceMappingBytesPerCell) || sourceMappingBytesPerCell < 0 || sourceMappingBytesPerCell > 32) throw new Error('Invalid source mapping capacity');
  const fineActive = fine.coverage.offsets[fine.coverage.blockIds.length]!;
  const layouts = wholeDomainSampleGroupLayouts(input);
  const nativeSampleBytes = (layouts.native?.storedCells ?? 0) * frames * nativeLayers * CELL_BYTES, fineSampleBytes = (layouts.fine?.storedCells ?? 0) * mapFrames * fineLayers * CELL_BYTES;
  const profiled = publishesNativeProfiles(input.product.layers);
  // deriveFrame fields are dense on the native grid; other native layers stay packed.
  const denseLayers = input.product.layers.filter(layer => DENSE_FRAME_LAYERS.includes(layer));
  const denseNativeLayers = denseLayers.filter(layer => layerSurface(layer) === 'native').length;
  // Only rendered fine-surface lift layers are published as image tiles.
  const renderedFineLayers = renderedLayers(input.product.layers).filter(layer => layerSurface(layer) === 'fine').length;
  const rasterMaxZoom = input.rasterMaxZoom ?? input.product.maxNativeZoom;
  if (!Number.isSafeInteger(rasterMaxZoom) || rasterMaxZoom < 0 || rasterMaxZoom > input.product.maxNativeZoom) throw new Error('Invalid raster zoom');
  const tiles = mapFrames * renderedFineLayers * coveredTiles(coverageAtZoom(fine, rasterMaxZoom));
  if (fineActive < 1 || fine.coverage.blockIds.length < 1) throw new Error('Fine coverage has no sample blocks');
  const nativeCells = input.plan.native.width * input.plan.native.height;
  const nativeFields = nativeCells * (mapFrames ? denseLayers.length : denseNativeLayers) * CELL_BYTES;
  const fineFields = mapFrames ? fineActive * TERRAIN_COLUMN_METHOD.outputs.length * CELL_BYTES : 0;
  const coverageBytes = (mask: SparseCoverageMask) => mask.tiles.byteLength + mask.coverage.blockIds.byteLength + mask.coverage.offsets.byteLength + mask.coverage.output.byteLength + mask.coverage.halo.byteLength;
  const fineMaskBytes = coverageBytes(fine);
  const sharedInputBytes = fineActive * fineLayers * CELL_BYTES + fineMaskBytes;
  const profileLayout = profiled ? prepareShardedSamplePackLayout(input.plan.native, input.nativeBlocks, input.groupFrames ?? frames, MAX_V5_SHARD_BYTES, profileRecordBytes(maxLevels)) : null;
  const profileBytes = (profileLayout?.storedCells ?? 0) * frames * profileRecordBytes(maxLevels);
  const numericBytes = nativeSampleBytes + fineSampleBytes + profileBytes;
  const shards = [...(layouts.native?.shards ?? []), ...(layouts.fine?.shards ?? []), ...(profileLayout?.shards ?? [])];
  const largestShard = samplePackAssemblyBufferBytes(shards);
  const largestShardBlocks = shards.reduce((max, shard) => Math.max(max, shard.blockCount), 0);
  const auxiliarySurface = input.auxiliarySurfaceFields ?? 0, auxiliaryLevels = input.auxiliaryLevelFields ?? 0;
  if (![auxiliarySurface, auxiliaryLevels].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 32)) throw new RangeError('Invalid auxiliary field capacity');
  const nativeFrame = normalizedFrameBytes(nativeActive, input.product.capabilities.verticalCoordinate, { maxLevels, auxiliarySurfaceFields: auxiliarySurface, auxiliaryLevelFields: auxiliaryLevels });
  const stars = input.product.layers.some(isStarRatingLayer);
  const workingSet = {
    nativeFrame,
    prefetchFrame: nativeFrame,
    nativeFields,
    packedNativeFields: nativeActive * (nativeLayers - denseNativeLayers) * CELL_BYTES,
    profiles: profiled ? nativeCells * 4 + profileRecordBytes(maxLevels) : 0,
    // The star rating shares the convergence pass's cached grid neighbourhood.
    convergence: input.product.layers.some(layer => isConvergenceLayer(layer) || isStarRatingLayer(layer)) ? convergenceWorkingBytes(nativeCells, nativeActive) : 0,
    starRating: stars ? starRatingWorkingBytes(nativeActive) : 0,
    // deriveFrame's storm level beside the dense precip-rate field.
    stormLevels: mapFrames && stars ? nativeCells : 0,
    // Map frames' Cloud base bits beside the packed surface-LCL field, counted per active cell as the packed fields are.
    cloudBits: stars && mapFrames && input.product.layers.includes('surface-lcl-msl') ? nativeActive : 0,
    diagnostics: mapFrames ? nativeCells * 9 : 0,
    retainedGeometry: nativeActive * retainedGeometryFields * CELL_BYTES,
    sourceMapping: nativeActive * sourceMappingBytesPerCell,
    rawCompanions: nativeActive * 6 * 9,
    // Star-only shards hold the terrain only before acquisition (terrainPhaseBytes).
    terrain: mapFrames ? terrainBytes : 0,
    terrainValidation: mapFrames ? Math.min(terrainBytes, ASSET_MAX_BYTES * 1.25) : 0,
    terrainReference: stars ? nativeCells * 8 : 0,
    columns: columns.byteLength + (mapFrames ? columns.workspaceBufferBytes + columns.workspaceObjectBudgetBytes + columns.outputBufferBytes : 0),
    coverage: fineMaskBytes + nativeMaskBytes + input.nativeBlocks.length * 72 + 4 + 2 * Math.ceil(nativeCells / 8),
    indices: nativeActive * 4 + nativeCells * 4,
    layouts: (layouts.native?.indexBytes ?? 0) + (layouts.fine?.indexBytes ?? 0) + (profileLayout?.indexBytes ?? 0),
    rasterInline: mapFrames && renderedFineLayers ? 2 * 24 * 1024 * 1024 + 8 * (RASTER_TILE_SIZE * RASTER_TILE_SIZE * 4 + MAX_TILE_BYTES) : 0,
    rasterSharedInputs: 0,
    rasterWorkerRuntimes: 0,
    deriveWorkerRuntimes: 0,
    deriveWorkerColumns: 0,
    deriveSharedInputs: 0,
    shardAssembly: largestShard + largestShardBlocks * 64,
    packBuffers: [layouts.native, layouts.fine, profileLayout].reduce((bytes, layout) => bytes + (layout ? samplePackWriterBufferBytes(layout) : 0), 0),
    archivesAndValidation: largestShard + 64 * 1024 * 1024,
    runtimeAndNativeReserve: 256 * 1024 * 1024
  };
  const windReserveBytes = input.windWorkingSetBytes ?? 0;
  let inlinePeakBytes = Object.values(workingSet).reduce((sum, bytes) => sum + bytes, 0);
  let prefetchFrameCount: 0 | 1 = 1;
  // A one-frame group has no next frame to prefetch.
  if ((input.groupFrames ?? frames) < 2 || inlinePeakBytes + windReserveBytes > BUILD_BUDGETS.workingSetBytes) {
    prefetchFrameCount = 0;
    inlinePeakBytes -= workingSet.prefetchFrame;
    workingSet.prefetchFrame = 0;
  }
  const maximumWorkers = mapFrames ? rasterWorkerCount(undefined, input.product.execution.workers) : 0;
  const maxRasterWorkers = renderedFineLayers ? maximumWorkers : 0;
  let rasterWorkers = 0, deriveWorkers = 0, selectedTotal = -1, selectedImbalance = Number.POSITIVE_INFINITY;
  const deriveJobCopyBytes = nativeActive * Uint32Array.BYTES_PER_ELEMENT + nativeCells * (2 * Float32Array.BYTES_PER_ELEMENT + 2 * Uint8Array.BYTES_PER_ELEMENT);
  const deriveSharedInputs = terrainBytes + fine.coverage.blockIds.byteLength + fine.coverage.offsets.byteLength + fine.coverage.output.byteLength + fine.coverage.halo.byteLength
    + nativeActive * Uint32Array.BYTES_PER_ELEMENT + deriveJobCopyBytes;
  const workerColumns = columns.byteLength + columns.workspaceBufferBytes + columns.workspaceObjectBudgetBytes;
  for (let raster = 0; raster <= maxRasterWorkers; raster++) for (let derive = 0; derive <= maximumWorkers; derive++) {
    const peak = inlinePeakBytes + (raster ? sharedInputBytes + raster * RASTER_WORKER_RESERVE_BYTES - workingSet.rasterInline : 0) +
      (derive ? deriveSharedInputs + derive * (RASTER_WORKER_RESERVE_BYTES + workerColumns) : 0);
    const total = raster + derive, imbalance = Math.abs(raster - derive);
    if (peak + windReserveBytes > BUILD_BUDGETS.workingSetBytes || total < selectedTotal || (total === selectedTotal &&
        (imbalance > selectedImbalance || (imbalance === selectedImbalance && raster <= rasterWorkers)))) continue;
    rasterWorkers = raster; deriveWorkers = derive; selectedTotal = total; selectedImbalance = imbalance;
  }
  if (rasterWorkers) workingSet.rasterInline = 0;
  workingSet.rasterSharedInputs = rasterWorkers ? sharedInputBytes : 0;
  workingSet.rasterWorkerRuntimes = rasterWorkers * RASTER_WORKER_RESERVE_BYTES;
  workingSet.deriveSharedInputs = deriveWorkers ? deriveSharedInputs : 0;
  workingSet.deriveWorkerColumns = deriveWorkers * workerColumns;
  workingSet.deriveWorkerRuntimes = deriveWorkers * RASTER_WORKER_RESERVE_BYTES;
  const estimatedPeakBytes = Object.values(workingSet).reduce((sum, bytes) => sum + bytes, 0);
  const budgetViolations: string[] = [], shardViolations: string[] = [];
  if (!Number.isSafeInteger(tiles) || tiles > BUILD_BUDGETS.tiles) budgetViolations.push('tile budget exceeded');
  if (!Number.isSafeInteger(numericBytes) || numericBytes > BUILD_BUDGETS.numericBytes) budgetViolations.push('aggregate scalar and profile bytes exceed the build budget');
  // Star-only shards load the terrain and build the reference before acquiring any frame: a phase of its own.
  const terrainPhaseBytes = stars && !mapFrames ? terrainBytes + Math.min(terrainBytes, ASSET_MAX_BYTES * 1.25) + workingSet.terrainReference
    + workingSet.coverage + workingSet.indices + workingSet.runtimeAndNativeReserve : 0;
  if (Math.max(estimatedPeakBytes, terrainPhaseBytes) > BUILD_BUDGETS.workingSetBytes) shardViolations.push(`whole-domain working set exceeds the ${BUILD_BUDGETS.workingSetBytes / 1024 ** 3} GiB process budget`);
  if (fineFields > 512 * 1024 * 1024) shardViolations.push('live fine packed fields exceed the inline budget');
  const violations = [...budgetViolations, ...shardViolations];
  const capacity: WholeDomainCapacity = { frames, mapFrames, shardMapFrames: Math.min(mapFrames, input.groupFrames ?? frames), nativeLayers, fineLayers, tiles, rasterMaxZoom, nativeStoredCells: layouts.native?.storedCells ?? 0, fineStoredCells: layouts.fine?.storedCells ?? 0,
    nativeSampleBytes, fineSampleBytes, profileBytes, numericBytes, rasterWorkers, deriveWorkers, prefetchFrameCount,
    deriveFrameCopyBytes: deriveWorkers ? deriveJobCopyBytes + Math.max(0, BUILD_BUDGETS.workingSetBytes - estimatedPeakBytes) : 0,
    rasterSharedInputBytes: sharedInputBytes, workingSet, estimatedPeakBytes, violations };
  return { capacity, layouts, profileLayout, assemblyBufferBytes: largestShard, budgetViolations, shardViolations };
}
