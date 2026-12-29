/** Maximum server recovery interval and base backoff, in milliseconds. */
export function retryDelayMs(header: string | null, backoffMs: number, now = Date.now()): number {
  const value = header?.trim();
  const advertised = value ? (/^\d+$/.test(value) ? Math.min(Number(value) * 1000, Number.MAX_SAFE_INTEGER) : Date.parse(value) - now) : 0;
  return Math.max(backoffMs, Number.isFinite(advertised) ? advertised : 0);
}

/** Waits before retry; the caller owns the request deadline and cancellation. */
export function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (ms <= 0) return Promise.resolve();
  if (!Number.isFinite(ms) || ms > 2_147_483_647) return Promise.reject(new RangeError('Retry interval exceeds timer budget'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    const stop = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); reject(signal!.reason); };
    signal?.addEventListener('abort', stop, { once: true });
  });
}
