import { availableParallelism } from 'node:os';
import { MAX_MODEL_WORKERS } from '@av/contracts';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

const WORKER_RESOURCE_LIMITS = Object.freeze({
  maxOldGenerationSizeMb: 64,
  maxYoungGenerationSizeMb: 16,
  stackSizeMb: 4
} as const);

// Reserve native/off-heap memory alongside the worker's V8 heap and stack.
export const DERIVE_WORKER_BYTES = (Object.values(WORKER_RESOURCE_LIMITS).reduce((sum, mb) => sum + mb, 0) + 44) * 1024 * 1024;

export function deriveWorkerCount(ceiling: number): number {
  if (!Number.isSafeInteger(ceiling) || ceiling < 0 || ceiling > MAX_MODEL_WORKERS) throw new RangeError('Invalid worker ceiling');
  const cpus = availableParallelism();
  return cpus === 1 ? 0 : Math.min(ceiling, cpus);
}

const BOOTSTRAP = 'import("node:worker_threads").then(async ({workerData}) => { const {tsImport} = await import(workerData.loader); await tsImport(workerData.entry, workerData.entry); })';
const LOADER = pathToFileURL(createRequire(import.meta.url).resolve('tsx/esm/api')).href;

interface WorkerGroup {
  workers: readonly Worker[];
  failure(): Error | undefined;
  /** Terminates every worker once, then rejects startup and calls `onFail`, so no worker writes shared memory after a waiter rejects. */
  fail(error: unknown): Promise<void>;
}

/**
 * Starts `count` TypeScript workers through tsx under the derive worker memory limits and resolves once each posts
 * `{ ready: true }`. Worker errors, unexpected exits, `signal` and `initTimeoutMs` fail the group.
 */
export async function startWorkers<M extends object>(entry: URL, count: number, dataFor: (index: number) => object, options: {
  name: string; signal?: AbortSignal; initTimeoutMs?: number;
  onMessage: (index: number, message: M, fail: (error: unknown) => Promise<void>) => void; onFail: (error: Error) => void;
}): Promise<WorkerGroup> {
  const { name, signal } = options, workers: Worker[] = [], starting = new Set<(error: Error) => void>();
  let failed: Error | undefined, closing: Promise<void> | undefined;
  const abort = () => void fail(signal?.reason ?? new Error(`${name} pool aborted`));
  const fail = (error: unknown): Promise<void> => {
    if (!closing) {
      const reason = failed = error instanceof Error ? error : new Error(String(error));
      signal?.removeEventListener('abort', abort);
      closing = Promise.all(workers.map(worker => worker.terminate())).then(() => {
        for (const reject of starting) reject(reason);
        starting.clear();
        options.onFail(reason);
      });
    }
    return closing;
  };
  signal?.addEventListener('abort', abort, { once: true });
  const timer = options.initTimeoutMs === undefined ? undefined : setTimeout(() => void fail(new Error(`${name} worker initialization timed out`)), options.initTimeoutMs);
  timer?.unref();
  try {
    await Promise.all(Array.from({ length: count }, (_, index) => new Promise<void>((resolve, reject) => {
      starting.add(reject);
      const worker = new Worker(BOOTSTRAP, { eval: true, resourceLimits: { ...WORKER_RESOURCE_LIMITS }, workerData: { ...dataFor(index), loader: LOADER, entry: entry.href } });
      workers.push(worker);
      worker.on('error', fail);
      worker.on('exit', code => { if (!closing) void fail(new Error(`${name} worker unexpectedly exited ${code}`)); });
      worker.on('message', (message: M | { ready: true }) => {
        if ('ready' in message) { starting.delete(reject); resolve(); return; }
        // A closing pool rejects its waiters; a late result must not resolve one.
        if (closing) return;
        try { options.onMessage(index, message, fail); } catch (error) { void fail(error); }
      });
    })));
    if (failed) throw failed;
    signal?.throwIfAborted();
  } catch (error) { await fail(error); throw failed ?? error; }
  finally { clearTimeout(timer); starting.clear(); }
  return { workers, failure: () => failed, fail };
}
