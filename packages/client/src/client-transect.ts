/** Bounded single-frame atmospheric transect reader; kept outside client-api so entry/first-forecast stay untouched. */
import {
  DEFAULT_TRANSECT_COLUMNS, MAX_TRANSECT_COLUMNS, MAX_TRANSECT_RESPONSE_BYTES,
  transectResponseSchema, type TransectResponse
} from '@av/contracts/transect';
import { runPath } from '@av/contracts/paths';
import { assertNotExpired, InvalidApiResponseError, readError, validatePoint } from './client-api.ts';
import { readBoundedBody } from './client-body.ts';
import type { GeoPoint, PinnedBuild } from './client-types.ts';

interface TransectRequest {
  readonly points: readonly GeoPoint[];
  readonly frame: string;
  readonly columns?: number;
  readonly signal?: AbortSignal;
  readonly now?: number;
}

interface TransectClientOptions {
  readonly baseUrl: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}

function canRequestTransect(build: PinnedBuild | null | undefined): boolean {
  return build?.manifest.surfaces.some(surface => surface.kind === 'native' && surface.profiles !== undefined) ?? false;
}

export async function fetchTransect(
  options: TransectClientOptions,
  build: PinnedBuild,
  request: TransectRequest
): Promise<TransectResponse> {
  const now = options.now ?? Date.now;
  assertNotExpired(build.manifest.expiresAt, request.now ?? now());
  if (!canRequestTransect(build)) throw new RangeError('Build has no native profiles');
  if (request.points.length < 2 || request.points.length > MAX_TRANSECT_COLUMNS) {
    throw new RangeError(`Select 2–${MAX_TRANSECT_COLUMNS} transect points`);
  }
  for (const point of request.points) validatePoint(point);
  const expectedFrame = build.manifest.frames.find(frame => frame.id === request.frame);
  if (!expectedFrame) throw new RangeError('Unknown transect frame');
  const columns = request.columns ?? DEFAULT_TRANSECT_COLUMNS;
  if (!Number.isSafeInteger(columns) || columns < 2 || columns > MAX_TRANSECT_COLUMNS) {
    throw new RangeError(`Select 2–${MAX_TRANSECT_COLUMNS} transect columns`);
  }
  const params = new URLSearchParams({
    points: request.points.map(point => `${point.lat},${point.lon}`).join(';'),
    frame: request.frame,
    columns: String(columns)
  });
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const url = `${baseUrl}${runPath(build.manifest)}/transect?${params}`;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const response = await fetchImpl(url, { signal: request.signal, headers: { Accept: 'application/json' } });
  if (!response.ok) throw await readError(response, request.signal);
  const { bytes } = await readBoundedBody(response, MAX_TRANSECT_RESPONSE_BYTES, request.signal);
  let json: unknown;
  try { json = JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new InvalidApiResponseError('Transect response is not valid JSON'); }
  const parsed = transectResponseSchema.safeParse(json);
  assertNotExpired(build.manifest.expiresAt, now());
  if (!parsed.success) throw new InvalidApiResponseError('Transect response does not match contract schema');
  const payload = parsed.data;
  if (payload.model !== build.manifest.model || payload.buildId !== build.manifest.buildId
    || payload.cycle !== build.manifest.cycle || payload.createdAt !== build.manifest.createdAt
    || payload.frame.id !== expectedFrame.id || payload.frame.validTime !== expectedFrame.validTime
    || payload.columns.length !== columns) {
    throw new InvalidApiResponseError('Transect response does not match pinned build or request');
  }
  return payload;
}
