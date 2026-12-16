import { computed, effect, signal, type ReadonlySignal } from '@preact/signals';
import { solveGlide } from './glide-model';
import type { ReachJob } from './glide-reach.worker';

const start = () => new Worker(new URL('./glide-reach.worker.ts', import.meta.url), { type: 'module' });

/** Keep one solve in flight. Only the latest request can replace the visible reach. */
export function createReach(request: ReadonlySignal<Parameters<typeof solveGlide>[0] | null>, active: ReadonlySignal<boolean>, spawn = start) {
  const result = signal<{ job: NonNullable<typeof request.value>; data: ReturnType<typeof solveGlide> } | null>(null);
  const failed = signal(false);
  // Readiness follows the request synchronously, even before the worker effect runs.
  const pending = computed(() => active.value && !failed.value && !!request.value && result.value?.job !== request.value);
  const stop = effect(() => {
    if (!active.value || failed.value) return;
    let worker: Worker;
    try { worker = spawn(); }
    catch { failed.value = true; return; }
    worker.onerror = event => { event.preventDefault(); failed.value = true; };
    let terrainSent: Float32Array | undefined, busy = false, disposed = false;
    function send() {
      const job = request.peek();
      if (!job || busy) return;
      busy = true;
      worker.onmessage = ({ data }: MessageEvent<ReturnType<typeof solveGlide>>) => {
        if (disposed) return;
        busy = false;
        if (request.peek() !== job) { send(); return; }
        result.value = { job, data };
      };
      worker.postMessage((terrainSent === job.ground ? { ...job, ground: undefined } : job) satisfies ReachJob);
      terrainSent = job.ground;
    }
    const observe = effect(() => {
      const job = request.value;
      if (!job || job.ground !== terrainSent) result.value = null;
      if (job) send();
    });
    return () => {
      disposed = true;
      observe();
      worker.terminate();
      result.value = null;
    };
  });
  const reach = computed(() => {
    const job = active.value && request.value;
    if (!job) return null;
    if (failed.value) return solveGlide(job);
    const last = result.value;
    return last?.job.ground === job.ground ? last.data : null;
  });
  return { reach, pending, stop };
}
