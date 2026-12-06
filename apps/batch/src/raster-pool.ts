import { availableParallelism } from 'node:os';
import { createSparseCoverage, MAX_MODEL_WORKERS, MAX_TILE_BYTES, RASTER_TILE_SIZE, type LayerId, type PaletteInterpolation } from '@av/contracts';
import { validateSamplingField, type GridField, type SamplingMask } from '@av/forecast';
import { BUILD_BUDGETS } from './capacity.js';
import type { RasterMetrics, RasterPixels } from './raster.js';
import { RASTER_WORKER_RESOURCE_LIMITS, startWorkers } from './ts-worker.js';
import { toShared } from './shared-memory.js';
export type { RasterMetrics, RasterPixels } from './raster.js';

export const MAX_RASTER_WORKERS = MAX_MODEL_WORKERS;
export const MAX_RASTER_SHARED_INPUT_BYTES = 64 * 1024 * 1024;
export { RASTER_WORKER_RESOURCE_LIMITS };
export const RASTER_WORKER_NATIVE_RESERVE_MB = 44;
/** Admission reserve per worker: 84 MiB V8 heap/stack ceiling plus 44 MiB native/off-heap allowance. */
export const RASTER_WORKER_RESERVE_BYTES =
  (RASTER_WORKER_RESOURCE_LIMITS.maxOldGenerationSizeMb +
    RASTER_WORKER_RESOURCE_LIMITS.maxYoungGenerationSizeMb +
    RASTER_WORKER_RESOURCE_LIMITS.stackSizeMb +
    RASTER_WORKER_NATIVE_RESERVE_MB) *
  1024 *
  1024;
export class RasterCapacityError extends RangeError {}
export function rasterWorkerCount(cpus = availableParallelism(), ceiling = MAX_RASTER_WORKERS): number {
  if (!Number.isSafeInteger(cpus) || cpus < 1) throw new RangeError('Invalid available CPU count');
  if (!Number.isSafeInteger(ceiling) || ceiling < 0 || ceiling > MAX_RASTER_WORKERS) throw new RangeError('Invalid worker ceiling');
  return cpus === 1 ? 0 : Math.min(ceiling, cpus);
}
export interface RasterWorkerData { mask: SamplingMask; fields: GridField[]; layers: LayerId[]; geometryCacheBytes: number; liftInterpolation?: PaletteInterpolation }
export interface RasterJob { id: number; field: number; z: number; x: number; y: number }
export interface RasterResult extends RasterPixels { id: number; metrics: RasterMetrics }

/** One frame, immutable shared inputs, bounded admission and tile-to-worker affinity. */
export async function createRasterPool(mask: SamplingMask, targets: readonly { field: GridField; layer: LayerId }[], options: {
  workers: number; geometryCacheBytes: number; maxPending: number; signal?: AbortSignal;
  onMetrics?: (worker: number, metrics: RasterMetrics) => void;
  liftInterpolation?: PaletteInterpolation;
  maxSharedInputBytes?: number;
}) {
  const { workers: count, maxPending, geometryCacheBytes, signal, maxSharedInputBytes = MAX_RASTER_SHARED_INPUT_BYTES } = options;
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_RASTER_WORKERS || !Number.isSafeInteger(maxPending) || maxPending < 1 || maxPending > 32
      || !Number.isSafeInteger(geometryCacheBytes) || geometryCacheBytes < 0 || !Number.isSafeInteger(maxSharedInputBytes) || maxSharedInputBytes < 0 || maxSharedInputBytes > BUILD_BUDGETS.workingSetBytes || targets.length < 1 || targets.length > 3) throw new RangeError('Invalid raster pool limits');
  signal?.throwIfAborted();
  for (const { field } of targets) validateSamplingField(mask.grid, field, mask);
  if ('coverage' in mask) createSparseCoverage(mask.coverage);
  const maskViews = 'coverage' in mask
    ? [mask.coverage.blockIds, mask.coverage.offsets, mask.coverage.output, mask.coverage.halo]
    : [mask.output, mask.halo];
  const inputViews = [...targets.flatMap(({ field }) => [field.values, field.flags]), mask.tiles, ...maskViews];
  const sharedInputBytes = inputViews.reduce((sum, view) => sum + view.byteLength, 0);
  if (!Number.isSafeInteger(sharedInputBytes) || sharedInputBytes > maxSharedInputBytes) throw new RasterCapacityError('Raster shared input byte budget exceeded');
  const copiedInputBytes = inputViews.reduce((sum, view) => sum + (view.buffer instanceof SharedArrayBuffer ? 0 : view.byteLength), 0);
  const admittedPeakBytes = process.memoryUsage.rss() + copiedInputBytes + count * RASTER_WORKER_RESERVE_BYTES + geometryCacheBytes + maxPending * (RASTER_TILE_SIZE * RASTER_TILE_SIZE * 4 + MAX_TILE_BYTES);
  if (!Number.isSafeInteger(admittedPeakBytes) || admittedPeakBytes > BUILD_BUDGETS.workingSetBytes) throw new RasterCapacityError('Raster process working-set budget exceeded');
  const tiles = toShared(mask.tiles);
  const sharedMask: SamplingMask = 'coverage' in mask ? { ...mask, tiles, coverage: {
    ...mask.coverage, blockIds: toShared(mask.coverage.blockIds), offsets: toShared(mask.coverage.offsets),
    output: toShared(mask.coverage.output), halo: toShared(mask.coverage.halo)
  } } : { ...mask, tiles, output: toShared(mask.output), halo: toShared(mask.halo) };
  const fields: GridField[] = targets.map(({ field }) => {
    return { values: toShared(field.values), flags: toShared(field.flags),
      ...('coverage' in sharedMask ? { coverage: sharedMask.coverage } : {}) };
  });
  const layers = targets.map(target => target.layer);
  const waiting = new Map<number, { resolve: (value: RasterPixels) => void; reject: (error: Error) => void }>();
  let nextId = 0;
  const data: RasterWorkerData = { mask: sharedMask, fields, layers, geometryCacheBytes: Math.floor(geometryCacheBytes / count), liftInterpolation: options.liftInterpolation };
  const group = await startWorkers<RasterResult | { id: number; error: Error }>(new URL('./raster-worker.ts', import.meta.url), count, () => data, {
    name: 'Raster', signal, initTimeoutMs: 30_000,
    onMessage(index, message, fail) {
      if ('error' in message) { void fail(message.error); return; }
      options.onMetrics?.(index, message.metrics);
      const promise = waiting.get(message.id); waiting.delete(message.id); promise?.resolve(message);
    },
    onFail(error) { for (const promise of waiting.values()) promise.reject(error); waiting.clear(); }
  });
  const close = () => group.fail(new Error('Raster pool closed'));
  return {
    sharedInputBytes, copiedInputBytes, admittedPeakBytes, close,
    render(tileIndex: number, field: number, z: number, x: number, y: number): Promise<RasterPixels> {
      return new Promise((resolve, reject) => {
        const failed = group.failure();
        if (failed) { reject(failed); return; }
        if (waiting.size >= maxPending) { reject(new Error('Raster pending job budget exceeded')); return; }
        if (!Number.isSafeInteger(tileIndex) || tileIndex < 0 || !Number.isSafeInteger(field) || field < 0 || field >= targets.length) { reject(new RangeError('Invalid raster job')); return; }
        const id = nextId++;
        waiting.set(id, { resolve, reject });
        try { group.workers[tileIndex % count]!.postMessage({ id, field, z, x, y } satisfies RasterJob); }
        catch (error) { void group.fail(error); }
      });
    }
  };
}
