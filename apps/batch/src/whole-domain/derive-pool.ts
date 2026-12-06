import { STATUS_OUTSIDE, type SparseCoverage, type WholeDomainGrid } from '@av/contracts';
import type { GridField } from '@av/forecast';
import type { NormalizedFrame } from '@av/forecast/inputs';
import type { PreparedPackedTerrainColumns, TerrainColumnDerivation, TerrainColumnNativeClearance } from '@av/forecast/refinement';
import { MAX_PACKED_COLUMN_BYTES } from './capacity.js';
import { MAX_RASTER_WORKERS } from '../raster-pool.js';
import { startWorkers } from '../ts-worker.js';
import { toShared } from '../shared-memory.js';

type Output = { 'usable-lift-msl': GridField; 'usable-lift-agl': GridField };
interface DerivePoolInput {
  plan: WholeDomainGrid; coverage: SparseCoverage; activeIndices: Uint32Array; maxLevels: number;
  terrain: { elevationM: Float32Array; valid: Uint8Array }; output: Output; workers: number;
  /** Bytes copied into shared buffers for the frame and native clearance together. */
  maxFrameCopyBytes: number; signal?: AbortSignal;
}
interface DeriveJob {
  generation: number; frame: NormalizedFrame; time: { intervalStart: string; validTime: string };
  daylightOnly?: boolean; nativeClearance?: TerrainColumnNativeClearance; deadlineAt?: number;
}
export interface DeriveWorkerData extends Omit<DerivePoolInput, 'signal' | 'workers' | 'maxFrameCopyBytes'> { index: number; count: number; maxBytes: number }
export interface DeriveWorkerJob extends DeriveJob { phase: 'derive'; jobId: number }
export type DeriveWorkerMessage = { ready: true } | { generation: number; phase: 'derive'; jobId: number; result: Omit<TerrainColumnDerivation, 'fields'> } | { generation: number; phase: 'derive'; jobId: number; error: Error };

function share<T>(value: T): T {
  if (value instanceof Float32Array || value instanceof Uint32Array || value instanceof Uint8Array) return toShared(value);
  if (Array.isArray(value)) return value.map(share) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, share(item)])) as T;
  return value;
}

function copyBytes(value: unknown): number {
  if (ArrayBuffer.isView(value)) return value.buffer instanceof SharedArrayBuffer ? 0 : value.byteLength;
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + copyBytes(item), 0);
  if (value && typeof value === 'object') return Object.values(value).reduce<number>((sum, item) => sum + copyBytes(item), 0);
  return 0;
}

export async function createWholeDomainDerivePool(input: DerivePoolInput) {
  const { workers: count, signal, output } = input;
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_RASTER_WORKERS) throw new RangeError('Invalid derive worker count');
  if (!Number.isSafeInteger(input.maxFrameCopyBytes) || input.maxFrameCopyBytes < 0) throw new RangeError('Invalid derive frame copy budget');
  signal?.throwIfAborted();
  for (const field of Object.values(output)) if (!(field.values.buffer instanceof SharedArrayBuffer) || !(field.flags.buffer instanceof SharedArrayBuffer)) throw new RangeError('Derive output must use shared buffers');
  const data = share({ plan: input.plan, coverage: input.coverage, activeIndices: input.activeIndices,
    maxLevels: input.maxLevels, terrain: { elevationM: input.terrain.elevationM, valid: input.terrain.valid }, output });
  let active = false, nextGeneration = 0, jobId = 0;
  const pending = new Map<number, { resolve: (value: Omit<TerrainColumnDerivation, 'fields'>) => void; reject: (error: Error) => void }>();
  // No start timeout: workers prepare their terrain columns before `ready`, bounded by the build signal.
  const group = await startWorkers<Exclude<DeriveWorkerMessage, { ready: true }>>(new URL('./derive-worker.ts', import.meta.url), count,
    index => ({ ...data, index, count, maxBytes: MAX_PACKED_COLUMN_BYTES }), {
      name: 'Derive', signal,
      onMessage(index, message, fail) {
        if (!active || message.phase !== 'derive' || message.generation !== nextGeneration || message.jobId !== jobId || !pending.has(index)) {
          void fail(new Error('Unexpected derive worker generation or job')); return;
        }
        if ('error' in message) { void fail(message.error); return; }
        pending.get(index)!.resolve(message.result); pending.delete(index);
      },
      onFail(error) { for (const waiter of pending.values()) waiter.reject(error); pending.clear(); }
    });
  return {
    async derive(job: DeriveJob): Promise<ReturnType<PreparedPackedTerrainColumns['derive']>> {
      const failed = group.failure();
      if (failed) throw failed;
      if (active || job.generation !== nextGeneration) throw new Error('Invalid derive generation');
      const frame = { ...job.frame };
      delete frame.auxSurface; delete frame.auxLevels; frame.receipt = {};
      if (copyBytes(frame) + copyBytes(job.nativeClearance) > input.maxFrameCopyBytes) throw new RangeError('Derive frame copy budget exceeded');
      if (job.deadlineAt !== undefined && (!Number.isFinite(job.deadlineAt) || Date.now() >= job.deadlineAt)) throw new Error('Terrain column deadline exceeded');
      signal?.throwIfAborted();
      active = true; jobId++;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        for (const field of Object.values(output)) { field.values.fill(NaN); field.flags.fill(STATUS_OUTSIDE); }
        const shared = share({ ...job, frame, phase: 'derive' as const, jobId });
        if (job.deadlineAt !== undefined) timer = setTimeout(() => void group.fail(new Error('Terrain column deadline exceeded')), Math.max(0, job.deadlineAt - Date.now()));
        const results = await Promise.all(group.workers.map((worker, index) => new Promise<Omit<TerrainColumnDerivation, 'fields'>>((resolve, reject) => {
          pending.set(index, { resolve, reject });
          try { worker.postMessage(shared); } catch (error) { void group.fail(error); }
        })));
        const metrics = { ...results[0]!.metrics };
        for (const result of results.slice(1)) for (const key of Object.keys(metrics) as (keyof typeof metrics)[]) metrics[key] = (metrics[key] ?? 0) + (result.metrics[key] ?? 0);
        const probes = results.flatMap(result => result.probes);
        nextGeneration++;
        return { fields: { 'usable-lift-msl': { ...output['usable-lift-msl'], coverage: input.coverage }, 'usable-lift-agl': { ...output['usable-lift-agl'], coverage: input.coverage } }, metrics, probes, daylightBufferBytes: results[0]!.daylightBufferBytes };
      } catch (error) { await group.fail(error); throw group.failure() ?? error; }
      finally { if (timer) clearTimeout(timer); active = false; }
    },
    close: () => group.fail(new Error('Derive pool closed'))
  };
}
