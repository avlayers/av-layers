import type { Context } from 'hono';
import fresh from 'fresh';
import { CoverageError } from './coverage';
import { countCacheHit, reserveAllocation, boundCachedResponse, createBoundedResponse, forkResponseForCache, transferBodyLease, estimateJsonBytes, ResourceLimitError, waitFor, type WaitContext } from './resources';

const IMMUTABLE_TTL = 86400;

export class Problem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    detail: string
  ) {
    super(detail);
  }
}

export function fail(status: number, code: string, detail: string): never {
  throw new Problem(status, code, detail);
}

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

export function query(url: URL, allowed: string[]): void {
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!allowed.includes(key) || seen.has(key)) fail(400, 'invalid-query', 'Unknown or duplicate query parameter');
    seen.add(key);
  }
}

export function response(body: BodyInit | null, type: string, expiresAt?: string, etag?: string, immutable = true): Response {
  if (expiresAt) ensureLive(expiresAt);
  const headers = new Headers({
    'content-type': type,
    'cache-control': cacheControl(expiresAt, undefined, immutable)
  });
  let size = body instanceof ArrayBuffer || ArrayBuffer.isView(body) ? body.byteLength : 1024 * 1024;
  if (typeof body === 'string') {
    size = 0;
    for (const character of body) {
      const codePoint = character.codePointAt(0)!;
      size += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    }
  }
  if (etag) headers.set('etag', `"${etag}"`);
  return createBoundedResponse(size, () => {
    const payload = typeof body === 'string' ? new TextEncoder().encode(body) : body;
    if (payload instanceof ArrayBuffer || ArrayBuffer.isView(payload)) headers.set('content-length', String(payload.byteLength));
    return new Response(payload, { headers });
  });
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

export function json(value: unknown, expiresAt?: string, etag?: string): Response {
  const release = reserveAllocation(Math.max(1024, estimateJsonBytes(value) * 2));
  try { return response(JSON.stringify(value), 'application/json; charset=utf-8', expiresAt, etag); }
  finally { release(); }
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
  headers.set('access-control-expose-headers', 'ETag, Cache-Control, Cf-Cache-Status, Age, Server-Timing, Content-Encoding, Content-Length, Timing-Allow-Origin, X-Av-R2-Reads, X-Av-R2-Bytes, X-Av-Cache-Hits, X-Av-Coalesced, X-Av-Response-Cache');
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

export async function cached(request: Request, expiresAt: string | undefined, ctx: WaitContext, build: () => Promise<Response>, representation?: string, edgeUntil?: number): Promise<Response> {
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
  let hit = cache ? await waitFor(cache.match(key), request.signal, value => { void value?.body?.cancel().catch(() => {}); }) : undefined;
  if (hit && edgeUntil !== undefined && !fresh()) { void hit.body?.cancel().catch(() => {}); hit = undefined; }
  if (ctx.metrics) ctx.metrics.responseCache = hit ? 'hit' : 'miss';
  if (hit) { countCacheHit(ctx); return finish(request, boundCachedResponse(hit), expiresAt, edgeUntil); }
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

export function handleError(error: Error, c: Context): Response {
  const canceled = canceledRequest(c.req.raw, error);
  if (canceled) return canceled;
  let problem: Problem;
  if (error instanceof Problem) problem = error;
  else if (error instanceof CoverageError) problem = new Problem(503, 'coverage-unavailable', error.message);
  else if (error instanceof ResourceLimitError) problem = new Problem(503, 'resource-limit', 'Serving resource budget exceeded');
  else {
    console.error('Worker request failed', error);
    problem = new Problem(503, 'publication-unavailable', 'Publication or archive unavailable');
  }
  const metrics = (c.executionCtx as WaitContext).metrics;
  if (metrics) metrics.problemCode = problem.code;
  const result = response(JSON.stringify({ type: `urn:windy-av:${problem.code}`, title: problem.code, status: problem.status, detail: problem.message }), 'application/problem+json; charset=utf-8');
  const out = new Response(result.body, { status: problem.status, headers: result.headers });
  transferBodyLease(result.body, out.body);
  return out;
}
