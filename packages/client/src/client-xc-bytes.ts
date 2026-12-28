/** Run-pinned transport shared by the XC Field and Route suggestions. */
import { DEFAULT_REQUEST_TIMEOUT_MS, isTransientStatus } from '@av/contracts/format';
import { runPath } from '@av/contracts/paths';
import { ApiError, assertNotExpired, readProblem } from './client-api.ts';
import { readBoundedBody } from './client-body.ts';
import type { ForecastRequestHandle, ForecastRequestSpec, RequestPriority } from './client-request-scheduler.ts';
import { retryDelayMs, waitForRetry } from './client-retry.ts';
import type { PinnedBuild } from './client-types.ts';

const RETRY_BACKOFF_MS = 400;
const MAX_RETRY_WAIT_MS = 3_000;

export interface XcClientOptions {
  readonly baseUrl: string;
  readonly fetchImpl?: typeof fetch;
  readonly request?: (spec: ForecastRequestSpec) => ForecastRequestHandle;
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
  const m = build.manifest, now = o.now ?? Date.now;
  assertNotExpired(m.expiresAt, reqNow ?? now());
  const url = `${o.baseUrl.replace(/\/+$/, '')}${runPath(m)}/${suffix}`;
  const timer = AbortSignal.timeout(o.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timer]) : timer;
  const init: RequestInit = { signal, headers: { Accept: accept } };
  let res: Response;
  for (let i = 0; ; i++) {
    try {
      res = await (o.request ? o.request({ url, priority, kind, maxResponseBytes, init }).response : (o.fetchImpl ?? fetch)(url, init));
      if (!res.ok && !i && isTransientStatus(res.status) && !signal.aborted) {
        const d = Math.min(MAX_RETRY_WAIT_MS, retryDelayMs(res.headers.get('retry-after'), RETRY_BACKOFF_MS, now()));
        await res.body?.cancel().catch(() => undefined);
        await waitForRetry(d, signal);
        continue;
      }
      break;
    } catch (e) {
      if (!i && !signal.aborted) { await waitForRetry(RETRY_BACKOFF_MS, signal); continue; }
      throw e;
    }
  }
  if (!res.ok) {
    const { title, detail } = await readProblem(res, signal);
    const code = title ?? `http-${res.status}`;
    throw new ApiError(res.status, code, detail ?? (res.statusText || code));
  }
  const { bytes } = await readBoundedBody(res, maxResponseBytes, signal);
  assertNotExpired(m.expiresAt, now());
  return bytes;
}
