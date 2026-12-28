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
  const url = `${o.baseUrl.replace(/\/+$/, '')}/v1/models/${encodeURIComponent(m.model)}/runs/${encodeURIComponent(m.buildId)}/${suffix}`;
  const timer = AbortSignal.timeout(o.requestTimeoutMs ?? DEFAULT_XC_TIMEOUT_MS);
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
    const b = await res.json().catch(() => null) as { title?: unknown; detail?: unknown } | null;
    const c = typeof b?.title === 'string' ? b.title : `http-${res.status}`;
    throw new ApiError(res.status, c, typeof b?.detail === 'string' ? b.detail : (res.statusText || c));
  }
  const { bytes } = await readBoundedBody(res, maxResponseBytes, signal);
  assertNotExpired(m.expiresAt, now());
  return bytes;
}

const cleanName = (s?: string) => s ? [...s.trim().replace(/[\u0000-\u001f\u007f]/g, '')].slice(0, 64).join('') || undefined : undefined;
const roundInt = (n?: number) => Number.isFinite(n) ? String(Math.round(n!)) : undefined;

export async function fetchXcTile(o: XcClientOptions, build: PinnedBuild, r: XcTileRequest): Promise<XcTile> {
  const bytes = await fetchBuildBytes(o, build, r.now, `xc/${r.z}/${r.x}/${r.y}`, 'application/octet-stream', 'raster', XC_TILE_BYTES, r.priority ?? 'foreground', r.signal);
  const tile = await decodeXcTile(bytes).catch(() => { throw new InvalidApiResponseError('Invalid XC tile'); });
  const m = build.manifest;
  if (tile.model !== m.model || tile.buildId !== m.buildId || tile.z !== r.z || tile.x !== r.x || tile.y !== r.y || !XC_POLARS.every(p => tile.polars.includes(p))) {
    throw new InvalidApiResponseError('XC tile address mismatch');
  }
  return tile;
}

export async function fetchRouteEstimate(o: XcClientOptions, build: PinnedBuild, r: RouteEstimateRequest): Promise<RouteEstimateResponse> {
  if (!Number.isFinite(r.lat) || Math.abs(r.lat) > 90 || !Number.isFinite(r.lon) || Math.abs(r.lon) > 180
    || (r.mode !== undefined && !(XC_QUERY_MODES as readonly string[]).includes(r.mode))
    || (r.polar !== undefined && !(XC_POLARS as readonly string[]).includes(r.polar))) {
    throw new RangeError('Invalid XC query');
  }
  const p = new URLSearchParams({ lat: r.lat.toFixed(5), lon: r.lon.toFixed(5) });
  for (const [k, v] of [['time', r.time], ['mode', r.mode], ['polar', r.polar], ['name', cleanName(r.name)], ['speed', roundInt(r.speed)], ['ground', roundInt(r.ground)]] as const) {
    if (v) p.set(k, v);
  }
  const bytes = await fetchBuildBytes(o, build, r.now, `route-estimate?${p}`, 'application/json', 'json', MAX_XC_RESPONSE_BYTES, r.priority ?? 'background', r.signal);
  let json: unknown;
  try { json = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new InvalidApiResponseError('Invalid JSON'); }
  const parsed = routeEstimateResponseSchema.safeParse(json), m = build.manifest;
  if (!parsed.success || parsed.data.model !== m.model || parsed.data.buildId !== m.buildId) {
    throw new InvalidApiResponseError('route-estimate mismatch');
  }
  return parsed.data;
}
