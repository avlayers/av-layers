import type { Context } from 'hono';
import fresh from 'fresh';
import { CoverageError } from './coverage';
import { sha256Hex } from '@av/contracts';
import { countCacheHit, reserveAllocation, boundCachedResponse, createBoundedResponse, forkResponseForCache, matchCache, transferBodyLease, estimateJsonBytes, ObjectSizeError, ResourceLimitError, StorageUnavailableError, waitFor, type WaitContext } from './resources';
import { Problem, fail } from './problem';

const IMMUTABLE_TTL = 86400;

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export function validateId(value: string): string {
  if (!idPattern.test(value)) fail(400, 'invalid-parameter', 'Invalid resource identifier');
  return value;
}

function ttl(expiresAt: string): number {
  return Math.max(0, Math.min(IMMUTABLE_TTL, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000)));
}

function cacheControl(expiresAt?: string, edgeUntil?: number, immutable = true): string {
  if (edgeUntil !== undefined) return `public, max-age=0, s-maxage=${Math.max(0, Math.floor((edgeUntil - Date.now()) / 1000))}, must-revalidate`;
  if (!expiresAt) return 'no-store';
  const header = `public, max-age=${ttl(expiresAt)}`;
  return immutable ? `${header}, immutable` : header;
}

export function ensureLive(expiresAt: string): void {
  if (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now()) {
    fail(404, 'not-retained', 'Build is expired or not retained');
  }
}

/** 400 `invalid-query` naming `key`, cut to 64 characters. */
export function unknownQuery(key: string): Problem {
  return new Problem(400, 'invalid-query', `Unknown query parameter: ${key.slice(0, 64)}`);
}

export function query(url: URL, allowed: string[]): void {
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!allowed.includes(key)) throw unknownQuery(key);
    if (seen.has(key)) fail(400, 'invalid-query', `Duplicate query parameter: ${key.slice(0, 64)}`);
    seen.add(key);
  }
}

export function response(body: Uint8Array | ArrayBuffer, type: string, expiresAt?: string, etag?: string, immutable = true): Response {
  if (expiresAt) ensureLive(expiresAt);
  const headers = new Headers({
    'content-type': type,
    'cache-control': cacheControl(expiresAt, undefined, immutable),
    'content-length': String(body.byteLength)
  });
  if (etag) headers.set('etag', `"${etag}"`);
  return createBoundedResponse(body.byteLength, () => new Response(body, { headers }), undefined, true);
}

/**
 * Marks a finished 200 response for gzip. The Workers runtime compresses a plain body whose
 * headers say `content-encoding: gzip` when it sends it. Call this on the response leaving the
 * Worker, after `cached`: the response cache then stores plain bytes, and verification and
 * memory accounting see the true size. Binary map-data is not on the edge's compressible types.
 */
export function gzipOnSend(res: Response): Response {
  if (res.status !== 200 || !res.body) return res;
  res.headers.set('content-encoding', 'gzip');
  // Content-Length would describe the plain bytes.
  res.headers.delete('content-length');
  res.headers.append('vary', 'Accept-Encoding');
  return res;
}

/**
 * Lets the edge front-cache a verified immutable response. Workers Cache skips the Worker on hits; revalidation prevents
 * stale-on-error past expiry. https://developers.cloudflare.com/workers/cache/configuration/
 */
export function edgeRevalidate(res: Response): Response {
  res.headers.set('cloudflare-cdn-cache-control', res.headers.get('cache-control')!.replace(', immutable', ', must-revalidate'));
  return res;
}

/** `request` with only `params` as its query, in this order, so equal selections share one cache entry. */
export function canonicalRequest(request: Request, url: URL, params: Record<string, string>): Request {
  const canonical = new URL(url.origin + url.pathname);
  for (const [key, value] of Object.entries(params)) canonical.searchParams.set(key, value);
  return new Request(canonical, { headers: request.headers, signal: request.signal });
}

const JSON_TYPE = 'application/json; charset=utf-8';
/** `value` as JSON; the reservation covers the string and its UTF-8 bytes. */
function encodeJson(value: unknown): Uint8Array {
  const release = reserveAllocation(Math.max(1024, estimateJsonBytes(value) * 2));
  try { return new TextEncoder().encode(JSON.stringify(value)); }
  finally { release(); }
}
export function json(value: unknown, expiresAt?: string, etag?: string): Response {
  return response(encodeJson(value), JSON_TYPE, expiresAt, etag);
}
/** `json` with the SHA-256 of its body as ETag. */
export async function taggedJson(value: unknown, expiresAt?: string, maxBytes?: number): Promise<Response> {
  const body = encodeJson(value);
  if (maxBytes !== undefined && body.byteLength > maxBytes) throw new ResourceLimitError('Response exceeds byte budget');
  return response(body, JSON_TYPE, expiresAt, await sha256Hex(body));
}

export function finish(request: Request, res: Response, expiresAt?: string, edgeUntil?: number): Response {
  if (expiresAt) {
    try { ensureLive(expiresAt); }
    catch (error) { void res.body?.cancel().catch(() => {}); throw error; }
  }
  const headers = new Headers(res.headers);
  if (expiresAt || edgeUntil !== undefined) headers.set('cache-control', cacheControl(expiresAt, edgeUntil));
  if (edgeUntil !== undefined) headers.set('date', new Date().toUTCString());
  headers.set('access-control-allow-origin', '*');
  headers.set('timing-allow-origin', '*');
  headers.set('access-control-expose-headers', 'ETag, Cache-Control, Cf-Cache-Status, Age, Date, Retry-After, Server-Timing, Content-Encoding, Content-Length, Timing-Allow-Origin, X-Av-R2-Reads, X-Av-R2-Bytes, X-Av-Cache-Hits, X-Av-Coalesced, X-Av-Response-Cache');
  // RFC 9110 §13.1.2: If-None-Match uses the weak comparison, so `W/"x"` (as an edge that compresses
  // the body sends back) and `*` both revalidate.
  if (res.status === 200 && headers.has('etag') && request.headers.has('if-none-match')
      && fresh({ 'if-none-match': request.headers.get('if-none-match')! }, { etag: headers.get('etag')! })) {
    void res.body?.cancel().catch(() => {});
    return new Response(null, { status: 304, headers });
  }
  if (request.method === 'HEAD') void res.body?.cancel().catch(() => {});
  const out = new Response(request.method === 'HEAD' ? null : res.body, { status: res.status, headers });
  transferBodyLease(res.body, out.body);
  return out;
}

/** Response cache representation variant for map-data-bound answers. Bump to invalidate cached variants. */
const MAP_CACHE_VARIANT = 'map-v1';

/** Builds a Cache API representation key bound to the admitted map-data digest and byte length. */
export function mapCacheRepresentation(
  mapData: { readonly sha256: string; readonly bytes: number } | undefined,
  base?: string
): string {
  const suffix = mapData ? `${MAP_CACHE_VARIANT}:${mapData.sha256}:${mapData.bytes}` : `${MAP_CACHE_VARIANT}:none`;
  return base ? `${base}:${suffix}` : suffix;
}

export async function cached(request: Request, expiresAt: string | undefined, ctx: WaitContext, build: () => Promise<Response>, representation?: string, edgeUntil?: number, maxBytes?: number): Promise<Response> {
  if (expiresAt) ensureLive(expiresAt);
  request.signal.throwIfAborted();
  const fresh = () => edgeUntil === undefined ? expiresAt !== undefined && ttl(expiresAt) > 0 : edgeUntil - Date.now() >= 1000;
  if (ctx.responseCacheEnabled === false || (edgeUntil !== undefined && !fresh())) {
    if (ctx.metrics) ctx.metrics.responseCache = 'bypass';
    return finish(request, await build(), expiresAt, edgeUntil);
  }
  const cache = typeof caches !== 'undefined' ? (caches as CacheStorage & { default?: Cache }).default : undefined;
  const cacheUrl = new URL(request.url);
  if (representation) cacheUrl.searchParams.set('__representation', representation);
  const key = new Request(cacheUrl, { method: 'GET' });
  // A failed or stalled Cache API read is a miss.
  let hit = cache ? await waitFor(matchCache(cache, key, ctx.metrics), request.signal, value => { void value?.body?.cancel().catch(() => {}); }) : undefined;
  if (hit && edgeUntil !== undefined && !fresh()) { void hit.body?.cancel().catch(() => {}); hit = undefined; }
  if (ctx.metrics) ctx.metrics.responseCache = hit ? 'hit' : 'miss';
  // A hit that ends short of its stored length errors; dropping it lets the next request rebuild.
  if (hit) { countCacheHit(ctx); return finish(request, boundCachedResponse(hit, undefined, () => ctx.waitUntil(cache!.delete(key).catch(() => false)), maxBytes), expiresAt, edgeUntil); }
  let result = await build();
  if (expiresAt || edgeUntil !== undefined) result.headers.set('cache-control', cacheControl(expiresAt, edgeUntil));
  if (edgeUntil !== undefined) result.headers.set('date', new Date().toUTCString());
  if (cache && result.status === 200 && fresh()) {
    const branches = forkResponseForCache(result);
    result = branches.client;
    ctx.waitUntil(cache.put(key, branches.cache).finally(() => { void branches.cache.body?.cancel().catch(() => {}); }));
  }
  return finish(request, result, expiresAt, edgeUntil);
}

export function validIp(ip: string): boolean {
  const ipv4 = (value: string) => {
    const parts = value.split('.');
    return parts.length === 4 && parts.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
  };
  if (!ip.includes(':')) return ipv4(ip);
  if (ip.length > 45 || !/^[0-9a-f:.]+$/i.test(ip)) return false;
  if (ip.includes('.') && !ipv4(ip.slice(ip.lastIndexOf(':') + 1))) return false;
  try {
    new URL(`http://[${ip}]/`);
    return true;
  } catch {
    return false;
  }
}

export function canceledRequest(request: Request, error: unknown): Response | undefined {
  if (!request.signal.aborted || error !== request.signal.reason) return;
  return new Response(null, { status: 499, headers: { 'cache-control': 'no-store' } });
}

/** Seconds a client waits before retrying: the limiter's 10 s window, or one second for a transient 503. */
const RETRY_AFTER: Record<string, string> = { 'rate-limit-exceeded': '10', 'resource-limit': '1', 'rate-limit-unavailable': '1', 'publication-unavailable': '1', 'airspace-unavailable': '1' };

/** `error` as a Problem; a storage failure, oversized object, budget or coverage error is 503 and anything else 500 `internal-error`. */
export function asProblem(error: unknown): Problem {
  if (error instanceof Problem) return error;
  if (error instanceof StorageUnavailableError) {
    console.error('Storage read failed', error.cause ?? error.message);
    return new Problem(503, 'publication-unavailable', 'Publication or archive unavailable');
  }
  if (error instanceof CoverageError) return new Problem(503, 'coverage-unavailable', error.message);
  if (error instanceof ObjectSizeError) return new Problem(503, 'publication-invalid', 'Stored object exceeds its byte budget');
  if (error instanceof ResourceLimitError) return new Problem(503, 'resource-limit', 'Serving resource budget exceeded');
  console.error('Worker request failed', error);
  return new Problem(500, 'internal-error', 'Internal server error');
}

/** The uncached `application/problem+json` response for `problem`; `bounded` false skips the outgoing byte pool. */
export function problemResponse(problem: Problem, extra: Record<string, string> = {}, bounded = true): Response {
  const body = new TextEncoder().encode(JSON.stringify({ type: `urn:windy-av:${problem.code}`, title: problem.code, status: problem.status, detail: problem.message }));
  const headers = new Headers({ 'content-type': 'application/problem+json; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(body.byteLength), ...extra });
  const retryAfter = RETRY_AFTER[problem.code];
  if (retryAfter && (problem.status === 429 || problem.status === 503)) headers.set('retry-after', retryAfter);
  const create = () => new Response(body, { status: problem.status, headers });
  return bounded ? createBoundedResponse(body.byteLength, create) : create();
}

export function handleError(error: Error, c: Context): Response {
  const canceled = canceledRequest(c.req.raw, error);
  if (canceled) return canceled;
  const problem = asProblem(error);
  const metrics = (c.executionCtx as WaitContext).metrics;
  if (metrics) metrics.problemCode = problem.code;
  return problemResponse(problem);
}
