const FIRST_MS = 1000;
const MAX_MS = 30_000;
/** Loads that failed at their last attempt. */
const failed = new Set<unknown>();
/** Marks a lazy chunk as failed so `hasMissingParts()` can trigger recovery on reconnect/redeploy. */
export const markMissingPart = (token: unknown): void => {
  failed.add(token);
};
export const clearMissingPart = (token: unknown): void => {
  failed.delete(token);
};
/** Whether the app waits for a part that did not load. */
export const hasMissingParts = (): boolean => failed.size > 0;
export const waitMs = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((done, fail) => {
    signal?.throwIfAborted();
    const onAbort = (): void => {
      clearTimeout(timer);
      fail(signal!.reason as Error);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      done();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

/** Loads a part that the app cannot start without. After a failure it calls `onFail` and tries again, with longer and longer pauses. */
export async function loadWithRetry<T>(load: () => Promise<T>, onFail?: () => void, signal?: AbortSignal): Promise<T> {
  for (let wait = FIRST_MS; !signal?.aborted; wait = Math.min(wait * 2, MAX_MS)) {
    try {
      const part = await load();
      if (!signal?.aborted) {
        failed.delete(load);
        return part;
      }
    } catch {
      if (signal?.aborted) break;
      failed.add(load);
      onFail?.();
      await waitMs(wait, signal).catch(() => {});
    }
  }
  failed.delete(load);
  throw signal!.reason as Error;
}
