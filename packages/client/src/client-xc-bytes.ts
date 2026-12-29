/** Run-pinned transport shared by the XC Field and Route suggestions. */
import { DEFAULT_REQUEST_TIMEOUT_MS, ESTIMATE_DEADLINE_MS, isTransientStatus } from '@av/contracts/format';
import { runPath } from '@av/contracts/paths';
import { ApiError, assertNotExpired, readProblem } from './client-api.ts';
import { readBoundedBody } from './client-body.ts';
import { ForecastCapacityError, type ForecastRequestHandle, type ForecastRequestSpec, type RequestPriority } from './client-request-scheduler.ts';
import { retryDelayMs, waitForRetry } from './client-retry.ts';
import type { PinnedBuild } from './client-types.ts';

const RETRY_BACKOFF_MS = 400;
const MAX_RETRY_WAIT_MS = 3_000;
const MISS_HEADER = 'x-av-miss';
const isAbortError = (e: unknown): boolean => (e instanceof DOMException || e instanceof Error) && e.name === 'AbortError';

export interface XcClientOptions {
  readonly baseUrl: string;
  readonly fetchImpl?: typeof fetch;
  readonly request?: (spec: ForecastRequestSpec) => ForecastRequestHandle;
  readonly retry?: boolean;
  readonly requestTimeoutMs?: number;
  readonly now?: () => number;
}

export async function fetchBuildBytes(
  o: XcClientOptions,
  build: PinnedBuild,
  reqNow: number | undefined,
  suffix: string,
  accept: string,
  kind: 'raster' | 'json',
  maxResponseBytes: number,
  priority: RequestPriority,
  callerSignal?: AbortSignal
): Promise<Uint8Array> {
  const m = build.manifest, now = o.now ?? Date.now, started = now();
  assertNotExpired(m.expiresAt, reqNow ?? started);
  const url = `${o.baseUrl.replace(/\/+$/, '')}${runPath(m)}/${suffix}`;
  const deadline = new AbortController();
  const timeoutMs = o.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const armDeadline = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => deadline.abort(new DOMException('The operation timed out.', 'TimeoutError')),
      timeoutMs
    );
  };
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline.signal]) : deadline.signal;
  try {
    const init: RequestInit = { signal, headers: { Accept: accept } };
    // The run URL does not pin airspace. Even an old immutable answer must recheck the current release.
    if (kind === 'json') init.cache = 'no-store';
    let res: Response;
    const canRetry = o.retry !== false && !build.fromDevice && (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine !== false;
    const retry = (delay: number) => canRetry && !signal.aborted && (kind === 'raster' || now() - started + delay < ESTIMATE_DEADLINE_MS);
    for (let i = 0; ; i++) {
      armDeadline();
      try {
        res = await (o.request ? o.request({ url, priority, kind, maxResponseBytes, init }).response : (o.fetchImpl ?? fetch)(url, init));
      } catch (e) {
        if (i || e instanceof ForecastCapacityError || isAbortError(e) || !retry(RETRY_BACKOFF_MS)) throw e;
        await waitForRetry(RETRY_BACKOFF_MS, signal);
        continue;
      }
      if (i || !isTransientStatus(res.status)) break;
      const d = Math.min(MAX_RETRY_WAIT_MS, retryDelayMs(res.headers.get('retry-after'), RETRY_BACKOFF_MS, now()));
      if (!retry(d)) break;
      await res.body?.cancel().catch(() => undefined);
      await waitForRetry(d, signal);
    }
    if (!res.ok) {
      if (res.status === 404 && res.headers.has(MISS_HEADER)) {
        void res.body?.cancel().catch(() => {});
        throw new ApiError(404, 'device-miss', 'Not held on this device');
      }
      const { title, detail } = await readProblem(res, signal);
      const code = title ?? `http-${res.status}`;
      throw new ApiError(res.status, code, detail ?? (res.statusText || code));
    }
    const { bytes } = await readBoundedBody(res, maxResponseBytes, signal);
    assertNotExpired(m.expiresAt, now());
    return bytes;
  } finally {
    clearTimeout(timer);
    deadline.abort(); // Releases the combined signal from a caller signal that outlives the request.
  }
}
