/** Bounded precomputed XC tile and route-estimate readers; isolated from `client-api` so startup bundles stay untouched. */
import { isTransientStatus } from '@av/contracts/format';
import { XC_POLARS, type XcPolarId } from '@av/contracts/layers';
import { decodeXcTile, XC_TILE_BYTES, type XcTile } from '@av/contracts/xc-file';
import {
  MAX_XC_RESPONSE_BYTES, routeEstimateResponseSchema, XC_QUERY_MODES,
  type RouteEstimateResponse, type XcQueryMode
} from '@av/contracts/xc-route';
import { ApiError, assertNotExpired, InvalidApiResponseError } from './client-api.ts';
import { readBoundedBody } from './client-body.ts';
import type { ForecastRequestHandle, ForecastRequestSpec, RequestPriority } from './client-request-scheduler.ts';
import { retryDelayMs, waitForRetry } from './client-retry.ts';
import type { PinnedBuild } from './client-types.ts';

const DEFAULT_XC_TIMEOUT_MS = 15_000;
const RETRY_BACKOFF_MS = 400;
const MAX_RETRY_WAIT_MS = 3_000;

interface XcClientOptions {
  readonly baseUrl: string;
  readonly fetchImpl?: typeof fetch;
  readonly request?: (spec: ForecastRequestSpec) => ForecastRequestHandle;
  readonly requestTimeoutMs?: number;
  readonly now?: () => number;
}

interface RouteEstimateRequest {
  readonly lat: number;
  readonly lon: number;
  readonly time?: string;
  readonly mode?: XcQueryMode;
  readonly polar?: XcPolarId;
  readonly speed?: number;
  readonly name?: string;
  readonly ground?: number;
  readonly priority?: RequestPriority;
  readonly signal?: AbortSignal;
  readonly now?: number;
}

interface XcTileRequest {
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly priority?: RequestPriority;
  readonly signal?: AbortSignal;
  readonly now?: number;
}

async function fetchBuildBytes(
  options: XcClientOptions,
  build: PinnedBuild,
  reqNow: number | undefined,
  suffix: string,
  accept: string,
  kind: 'raster' | 'json',
  maxResponseBytes: number,
  priority: RequestPriority,
  callerSignal?: AbortSignal
): Promise<Uint8Array> {
  const now = options.now ?? Date.now;
  assertNotExpired(build.manifest.expiresAt, reqNow ?? now());
  const url = `${options.baseUrl.replace(/\/+$/, '')}/v1/models/${encodeURIComponent(build.manifest.model)}/runs/${encodeURIComponent(build.manifest.buildId)}/${suffix}`;
  const timer = AbortSignal.timeout(options.requestTimeoutMs ?? DEFAULT_XC_TIMEOUT_MS);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timer]) : timer;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const init: RequestInit = { signal, headers: { Accept: accept } };
  let response: Response;
  for (let attempt = 0; ; attempt++) {
    try {
      response = await (options.request ? options.request({ url, priority, kind, maxResponseBytes, init }).response : fetchImpl(url, init));
      if (!response.ok && attempt === 0 && isTransientStatus(response.status) && !signal.aborted) {
        const delay = Math.min(MAX_RETRY_WAIT_MS, retryDelayMs(response.headers.get('retry-after'), RETRY_BACKOFF_MS, now()));
        await response.body?.cancel().catch(() => undefined);
        await waitForRetry(delay, signal);
        continue;
      }
      break;
    } catch (error) {
      if (attempt === 0 && !signal.aborted) { await waitForRetry(RETRY_BACKOFF_MS, signal); continue; }
      throw error;
    }
  }
  if (!response.ok) {
    const b = await response.json().catch(() => null) as { title?: unknown; detail?: unknown } | null;
    const c = typeof b?.title === 'string' ? b.title : `http-${response.status}`;
    throw new ApiError(response.status, c, typeof b?.detail === 'string' ? b.detail : (response.statusText || c));
  }
  const { bytes } = await readBoundedBody(response, maxResponseBytes, signal);
  assertNotExpired(build.manifest.expiresAt, now());
  return bytes;
}

const sanitizeQueryName = (raw?: string) => raw ? [...raw.trim().replace(/[\u0000-\u001f\u007f]/g, '')].slice(0, 64).join('') || undefined : undefined;

export async function fetchXcTile(
  options: XcClientOptions,
  build: PinnedBuild,
  request: XcTileRequest
): Promise<XcTile> {
  const bytes = await fetchBuildBytes(
    options, build, request.now, `xc/${request.z}/${request.x}/${request.y}`,
    'application/octet-stream', 'raster', XC_TILE_BYTES, request.priority ?? 'foreground', request.signal
  );
  let tile: XcTile;
  try { tile = await decodeXcTile(bytes); }
  catch { throw new InvalidApiResponseError('Invalid XC tile'); }
  if (tile.model !== build.manifest.model || tile.buildId !== build.manifest.buildId
    || tile.z !== request.z || tile.x !== request.x || tile.y !== request.y
    || !XC_POLARS.every(p => tile.polars.includes(p))) {
    throw new InvalidApiResponseError('XC tile mismatch for build or tile address');
  }
  return tile;
}

export async function fetchRouteEstimate(
  options: XcClientOptions,
  build: PinnedBuild,
  request: RouteEstimateRequest
): Promise<RouteEstimateResponse> {
  if (!Number.isFinite(request.lat) || Math.abs(request.lat) > 90 || !Number.isFinite(request.lon) || Math.abs(request.lon) > 180
    || (request.mode !== undefined && !(XC_QUERY_MODES as readonly string[]).includes(request.mode))
    || (request.polar !== undefined && !(XC_POLARS as readonly string[]).includes(request.polar))) {
    throw new RangeError('Invalid XC query');
  }

  const params = new URLSearchParams({ lat: request.lat.toFixed(5), lon: request.lon.toFixed(5) });
  for (const [k, v] of [['time', request.time], ['mode', request.mode], ['polar', request.polar], ['name', sanitizeQueryName(request.name)]] as const) {
    if (v) params.set(k, v);
  }
  if (request.speed !== undefined && Number.isFinite(request.speed)) params.set('speed', String(Math.round(request.speed)));
  if (request.ground !== undefined && Number.isFinite(request.ground)) params.set('ground', String(Math.round(request.ground)));

  const bytes = await fetchBuildBytes(
    options, build, request.now, `route-estimate?${params}`,
    'application/json', 'json', MAX_XC_RESPONSE_BYTES, request.priority ?? 'background', request.signal
  );
  let json: unknown;
  try { json = JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new InvalidApiResponseError('Invalid route-estimate JSON'); }
  const parsed = routeEstimateResponseSchema.safeParse(json);
  if (!parsed.success || parsed.data.model !== build.manifest.model || parsed.data.buildId !== build.manifest.buildId) {
    throw new InvalidApiResponseError('route-estimate build mismatch');
  }
  return parsed.data;
}
