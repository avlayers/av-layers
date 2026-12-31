import pRetry, { type Options as RetryOptions } from 'p-retry';

class RetryableTypeError extends Error {
  constructor(override readonly cause: TypeError) {
    super(cause.message, { cause });
    this.name = 'RetryableTypeError';
  }
}

const unwrap = (error: unknown): unknown => error instanceof RetryableTypeError ? error.cause : error;

/**
 * Retries a network attempt with `p-retry`, keeping any non-aborted `TypeError` retryable
 * (Safari's `Load failed` with a stack and service-worker `FetchEvent.respondWith` errors are not in `is-network-error`)
 * and rethrowing the original error after the last attempt.
 */
export async function retryAttempt<T>(
  attempt: (attemptNumber: number) => Promise<T>,
  options: RetryOptions & { signal: AbortSignal }
): Promise<T> {
  const { onFailedAttempt, shouldRetry } = options;
  try {
    return await pRetry(async attemptNumber => {
      try { return await attempt(attemptNumber); }
      catch (error) {
        if (error instanceof TypeError && !options.signal.aborted) throw new RetryableTypeError(error);
        throw error;
      }
    }, {
      ...options,
      ...(onFailedAttempt ? { onFailedAttempt: context => onFailedAttempt({ ...context, error: unwrap(context.error) as Error }) } : {}),
      ...(shouldRetry ? { shouldRetry: context => shouldRetry({ ...context, error: unwrap(context.error) as Error }) } : {})
    });
  } catch (error) {
    throw unwrap(error);
  }
}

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
