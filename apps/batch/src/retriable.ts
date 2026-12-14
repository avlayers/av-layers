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
