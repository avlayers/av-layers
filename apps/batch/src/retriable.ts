import { setTimeout as delay } from 'node:timers/promises';

/**
 * p-retry stops at once on a TypeError it does not recognise as a network error
 * and on a thrown non-Error. Loops that retry every failure wrap those here.
 */
export function retriable(error: unknown): unknown {
  if (error instanceof Error && !(error instanceof TypeError)) return error;
  return new Error(error instanceof Error ? error.message : String(error), { cause: error });
}

/** Socket codes of a try that never connected: nothing was sent, so waiting and asking again is safe. */
const CONNECT_FAILURE_CODES = new Set(['UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED', 'ETIMEDOUT', 'ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH', 'EAI_AGAIN']);

/** True when `error` or a cause is a connect failure; Node's dual-stack connect reports an AggregateError of one per address. */
export function connectFailure(error: unknown, depth = 0): boolean {
  if (!(error instanceof Error) || depth > 5) return false;
  if ('code' in error && typeof error.code === 'string' && CONNECT_FAILURE_CODES.has(error.code)) return true;
  if (error instanceof AggregateError && error.errors.some(inner => connectFailure(inner, depth + 1))) return true;
  return connectFailure(error.cause, depth + 1);
}

/** Statuses of a busy or briefly failing server, where asking again later can succeed. */
const RETRYABLE_HTTP_STATUS = new Set([408, 429, 500, 502, 503, 504]);
export const retryableHttpStatus = (status: number): boolean => RETRYABLE_HTTP_STATUS.has(status);

/** Longest wait a server's `Retry-After` may set before the next try: a minute keeps a shard well inside its job deadline. */
const MAX_RETRY_AFTER_MS = 60_000;

/** A retryable status, with the wait the server asked for in `Retry-After` (0 without a usable one). */
export class RetryableHttpError extends Error {
  readonly retryAfterMs: number;
  constructor(message: string, response: Response) {
    super(message);
    const after = response.headers.get('retry-after')?.trim() ?? '';
    const ms = /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now();
    this.retryAfterMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  }
}

/**
 * For p-retry's `onFailedAttempt`: when another try follows a `RetryableHttpError`, wait out the rest of its
 * `Retry-After` beyond p-retry's own backoff, at most a minute and `remainingMs`, the reader's time left.
 */
export async function waitRetryAfter({ error, retryDelay, retriesLeft }: { readonly error: unknown; readonly retryDelay: number; readonly retriesLeft: number },
  { remainingMs = Infinity, signal }: { readonly remainingMs?: number; readonly signal?: AbortSignal } = {}): Promise<void> {
  if (!retriesLeft || !(error instanceof RetryableHttpError)) return;
  const extra = Math.min(error.retryAfterMs, MAX_RETRY_AFTER_MS, remainingMs) - retryDelay;
  if (extra > 0) await delay(Math.ceil(extra), undefined, { signal });
}
