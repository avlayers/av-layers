import { ApiClient } from '@av/client';

/** Most API requests one tool call may make; past this the call stops. A 7-day `point` on one model makes a few, Auto adds a catalog and each covering model's latest. */
export const MAX_UPSTREAM_REQUESTS = 200;

export class UpstreamLimitError extends Error {
  constructor() { super(`A tool call may make at most ${MAX_UPSTREAM_REQUESTS} forecast requests`); }
}

/** Counts every request a tool call makes, retries included: the units the budget charges. Closed once the call is settled. */
export interface Meter { units: number; closed: boolean }

/** The service binding failed before the API answered: a `TypeError`, so the client retries it as a network failure. */
export class UpstreamUnreachableError extends TypeError {}

/**
 * An API client that reaches the forecast API over the service binding, as the caller. The API rate-limits by
 * `CF-Connecting-IP`; Cloudflare sets that header on internet requests, so only this Worker can set it, and it passes the
 * caller's address on, which keeps the API's per-address limits in force for assistant traffic.
 */
export function upstreamClient(api: Fetcher, callerIp: string, meter: Meter, origin = 'https://api.internal'): ApiClient {
  const fetchImpl: typeof fetch = (input, init) => {
    if (meter.closed || meter.units >= MAX_UPSTREAM_REQUESTS) return Promise.reject(new UpstreamLimitError());
    meter.units++;
    const request = new Request(input, init);
    request.headers.set('cf-connecting-ip', callerIp);
    return api.fetch(request).catch((error: unknown) => {
      if ((error as Error)?.name === 'AbortError') throw error;
      // p-retry retries a TypeError only with a known network message.
      throw new UpstreamUnreachableError('Network connection lost', { cause: error });
    });
  };
  // The binding ignores the host; the API's public origin keeps its cache keys shared with the app's reads.
  return new ApiClient({ baseUrl: origin, fetchImpl });
}
