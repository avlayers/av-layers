import { ApiError, ExpiredBuildError } from './client-api.ts';

// Its own module, so it ships with the code that reads it rather than in the start-up bundle beside the client.
/** Why a request failed, in a reader's terms: the server was not reached (network, deadline, rate limit, 5xx), the run is gone (404, 410) or past its expiry. */
export function failureKind(error: unknown): 'unreachable' | 'missing' | 'expired' | null {
  if (error instanceof ExpiredBuildError) return 'expired';
  if (error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError') || (error instanceof ApiError && (error.status === 408 || error.status === 429 || error.status >= 500))) return 'unreachable';
  if (error instanceof ApiError && (error.status === 404 || error.status === 410)) return 'missing';
  return null;
}
