import { isXcPolar, type XcPolarId } from '@av/contracts/layers';
import {
  MAX_XC_RESPONSE_BYTES, routeEstimateResponseSchema, cleanOriginName, XC_QUERY_MODES,
  type RouteEstimateResponse, type XcQueryMode
} from '@av/contracts/xc-route';
import { InvalidApiResponseError } from './client-api.ts';
import type { RequestPriority } from './client-request-scheduler.ts';
import type { PinnedBuild } from './client-types.ts';
import { fetchBuildBytes, type XcClientOptions } from './client-xc-bytes.ts';

interface RouteEstimateRequest {
  readonly lat: number;
  readonly lon: number;
  readonly time?: string;
  readonly mode?: XcQueryMode;
  readonly controlled?: RouteEstimateResponse['controlled'];
  readonly polar?: XcPolarId;
  readonly speed?: number;
  readonly name?: string;
  readonly ground?: number;
  readonly priority?: RequestPriority;
  readonly signal?: AbortSignal;
  readonly now?: number;
}

const roundInt = (n?: number) => Number.isFinite(n) ? String(Math.round(n!)) : undefined;

/** The planner and transport key the same serialized selection, including launch overrides. */
export function routeEstimateQuery(r: RouteEstimateRequest): string {
  if (
    !(Math.abs(r.lat) <= 90 && Math.abs(r.lon) <= 180)
    || (r.mode !== undefined && !(XC_QUERY_MODES as readonly string[]).includes(r.mode))
    || (r.controlled !== undefined && r.controlled !== 'include')
    || (r.polar !== undefined && !isXcPolar(r.polar))
  ) {
    throw new RangeError('Invalid XC query');
  }
  const p = new URLSearchParams({ lat: r.lat.toFixed(5), lon: r.lon.toFixed(5) });
  for (const [k, v] of [['time', r.time], ['mode', r.mode], ['controlled', r.controlled], ['polar', r.polar], ['name', cleanOriginName(r.name)], ['speed', roundInt(r.speed)], ['ground', roundInt(r.ground)]] as const) {
    if (v) p.set(k, v);
  }
  return p.toString();
}

export async function fetchRouteEstimate(o: XcClientOptions, build: PinnedBuild, r: RouteEstimateRequest): Promise<RouteEstimateResponse> {
  const bytes = await fetchBuildBytes(o, build, r.now, `route-estimate?${routeEstimateQuery(r)}`, 'application/json', 'json', MAX_XC_RESPONSE_BYTES, r.priority ?? 'background', r.signal);
  let json: unknown;
  try { json = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new InvalidApiResponseError('Invalid JSON'); }
  const parsed = routeEstimateResponseSchema.safeParse(json), m = build.manifest;
  if (!parsed.success || parsed.data.model !== m.model || parsed.data.buildId !== m.buildId || parsed.data.controlled !== r.controlled) {
    throw new InvalidApiResponseError('route-estimate mismatch');
  }
  return parsed.data;
}
