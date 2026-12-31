/**
 * `node:timers/promises` `setTimeout` on the global timer, so `vi.useFakeTimers` controls it:
 * `vi.mock('node:timers/promises', async original => ({ ...await original(), setTimeout: (await import('~tests/fakeable-delay.js')).fakeableSetTimeout }))`.
 */
export function fakeableSetTimeout<T = void>(ms?: number, value?: T, { signal }: { signal?: AbortSignal } = {}): Promise<T> {
  // Node rejects an aborted wait with an AbortError whose cause is the signal's reason.
  const aborted = () => Object.assign(new Error('The operation was aborted', { cause: signal!.reason }), { name: 'AbortError', code: 'ABORT_ERR' });
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(aborted()); return; }
    const abort = () => { globalThis.clearTimeout(timer); reject(aborted()); };
    const timer = globalThis.setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(value as T); }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

/** Runs `run` on a fake clock that steps 0.1 s at a time until it settles; `Date.now()` inside reads that clock. */
export async function onFakeClock<T>(run: () => Promise<T>): Promise<T> {
  const { vi } = await import('vitest');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  try {
    let settled = false;
    const result = run().finally(() => { settled = true; });
    while (!settled) await vi.advanceTimersByTimeAsync(100);
    return await result;
  } finally { vi.useRealTimers(); }
}
