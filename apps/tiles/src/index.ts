import {
  completedSeasonYear,
  fnv1aHex,
  MAX_SUPPORTED_ZOOM,
  parseSatelliteMode,
  resolveCatalog,
  validateUpstreamUrl,
  type MosaicSearchCacheEntry,
  type SatelliteMode,
  type SatelliteRule,
  type TileCache,
  type TilesEnv,
  type TilesWaitContext
} from './catalog';

export { resolveCatalog, type TilesEnv, type TilesWaitContext };

const TILE_CACHE_CONTROL = 'public, max-age=604800, stale-while-revalidate=86400';
const DEGRADED_CACHE_CONTROL = 'public, max-age=300';
const META_CACHE_CONTROL = 'public, max-age=3600, stale-while-revalidate=600';
const MISSING_CACHE_CONTROL = 'public, max-age=3600';
/** Disables Cloudflare Front Cache so every request passes through `authorizeOrigin` and `TILE_RATE_LIMITER`. */
const NO_FRONT_CACHE = 'no-store';
/** Hard upper bound per upstream tile payload (`1 MiB`), keeping 96 active misses under `96 MiB` within a `128 MiB` isolate. */
const MAX_TILE_BYTES = 1024 * 1024;
/** Maximum concurrent cold upstream cascades per Worker isolate; excess callers receive uncached HTTP 503. */
const MAX_INFLIGHT_MISSES = 96;
const MAX_STREAM_CHUNKS = 2048;
const MAX_REDIRECT_HOPS = 2;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 8_000;
const AUTH_QUOTA_COOLDOWN_MS = 5 * 60_000;
const TRANSIENT_COOLDOWN_MS = 15_000;
const TRANSIENT_BREAKER_THRESHOLD = 3;
const MAX_BREAKER_ENTRIES = 64;
const CANONICAL_UINT = /^(0|[1-9][0-9]{0,6})$/;
const LEGACY_TILE_ROUTE = /^\/v1\/satellite\/([^/]+)\/([^/]+)\/([^/.]+)(?:\.(?:webp|jpg|jpeg|png))?$/;
const MODE_TILE_ROUTE = /^\/v1\/satellite\/([^/]+)\/([^/]+)\/([^/]+)\/([^/.]+)(?:\.(?:webp|jpg|jpeg|png))?$/;

function parseOrigin(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null;
  } catch {
    return null;
  }
}

function isLocalhostOrigin(origin: string): boolean {
  try {
    const { protocol, hostname } = new URL(origin);
    return (protocol === 'http:' || protocol === 'https:') && (hostname === 'localhost' || hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

/**
 * Normalizes bare-IP `CF-Connecting-IP` values (no brackets or ports): IPv4/IPv4-mapped IPv6 map to the embedded
 * IPv4 address, and native IPv6 addresses normalize to `/64` (first 4 hextets).
 */
function rateLimitClientKey(ip: string): string {
  const trimmed = ip.trim().toLowerCase();
  if (trimmed.includes('.')) return trimmed.slice(trimmed.lastIndexOf(':') + 1);
  if (!trimmed.includes(':')) return trimmed;
  const [left = '', right = ''] = trimmed.split('::');
  const head = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  const fill = Math.max(0, 8 - head.length - tail.length);
  const full = [...head, ...Array<string>(fill).fill('0'), ...tail].slice(0, 4).map(h => h.padStart(4, '0'));
  return `${full.join(':')}::/64`;
}

/**
 * Verifies the caller's `Origin` (or `Referer` only when `Origin` is absent) against `AV_ALLOWED_ORIGINS`.
 * Any explicit `Origin` header (including `Origin: null` from sandboxed frames) must match directly without falling back to `Referer`.
 */
function authorizeOrigin(request: Request, env: TilesEnv): { allowed: true; corsOrigin: string | null; upstreamOrigin: string | null } | { allowed: false } {
  const local = env.AV_LOCAL_DEVELOPMENT === 'true';
  const configured = new Set(
    (env.AV_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map(item => parseOrigin(item.trim()))
      .filter((item): item is string => item !== null)
  );
  const primaryOrigin = configured.values().next().value ?? null;
  const isAllowed = (origin: string) => configured.has(origin) || (local && isLocalhostOrigin(origin));

  const rawOrigin = request.headers.get('origin');
  if (rawOrigin !== null) {
    const parsedOrigin = parseOrigin(rawOrigin);
    if (parsedOrigin && isAllowed(parsedOrigin)) {
      return { allowed: true, corsOrigin: parsedOrigin, upstreamOrigin: primaryOrigin ?? parsedOrigin };
    }
    return { allowed: false };
  }

  const refererOrigin = parseOrigin(request.headers.get('referer'));
  if (refererOrigin) {
    return isAllowed(refererOrigin)
      ? { allowed: true, corsOrigin: null, upstreamOrigin: primaryOrigin ?? refererOrigin }
      : { allowed: false };
  }
  if (local && request.headers.get('sec-fetch-site') !== 'cross-site') {
    return { allowed: true, corsOrigin: null, upstreamOrigin: primaryOrigin };
  }
  return { allowed: false };
}

function corsHeaders(corsOrigin: string | null): Record<string, string> {
  return corsOrigin
    ? {
        'access-control-allow-origin': corsOrigin,
        'access-control-expose-headers': 'ETag, X-Av-Tile-Cache, X-Av-Tile-Source, X-Av-Tile-Mode, X-Av-Tile-Degraded',
        'cloudflare-cdn-cache-control': NO_FRONT_CACHE,
        vary: 'Origin'
      }
    : {
        'cloudflare-cdn-cache-control': NO_FRONT_CACHE,
        vary: 'Origin, Referer'
      };
}

function jsonResponse(status: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'cloudflare-cdn-cache-control': NO_FRONT_CACHE,
      ...extraHeaders
    }
  });
}

function matchesIfNoneMatch(header: string | null, etag: string | null): boolean {
  if (!header || !etag) return false;
  const target = etag.replace(/^W\//i, '').trim();
  return header.split(',').some(token => {
    const cleaned = token.trim().replace(/^W\//i, '');
    return cleaned === '*' || cleaned === target;
  });
}

async function tileRepresentationEtag(contentType: string, bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  let hex = '';
  for (let i = 0; i < 16; i++) hex += digest[i]!.toString(16).padStart(2, '0');
  return `"t-${fnv1aHex(contentType)}-${hex}"`;
}

type ReadBodyResult =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: 'too-large' | 'read-failed' };

async function readBoundedBytes(response: Response, maxBytes: number): Promise<ReadBodyResult> {
  const declared = response.headers.get('content-length');
  let initialCap = 16_384;
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length)) {
      if (length > maxBytes) {
        void response.body?.cancel?.().catch(() => {});
        return { ok: false, reason: 'too-large' };
      }
      if (length > 0) initialCap = Math.min(maxBytes, Math.max(4096, Math.ceil(length)));
    }
  }
  if (!response.body) return { ok: true, bytes: new Uint8Array(0) };
  const reader = response.body.getReader();
  let buffer = new Uint8Array(initialCap);
  let total = 0;
  let chunkCount = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      chunkCount += 1;
      if (chunkCount > MAX_STREAM_CHUNKS) {
        void reader.cancel().catch(() => {});
        return { ok: false, reason: 'read-failed' };
      }
      const nextTotal = total + value.byteLength;
      if (nextTotal > maxBytes) {
        void reader.cancel().catch(() => {});
        return { ok: false, reason: 'too-large' };
      }
      if (nextTotal > buffer.byteLength) {
        let nextCap = buffer.byteLength * 2;
        while (nextCap < nextTotal) nextCap *= 2;
        const grown = new Uint8Array(Math.min(maxBytes, nextCap));
        grown.set(buffer.subarray(0, total), 0);
        buffer = grown;
      }
      buffer.set(value, total);
      total = nextTotal;
    }
  } catch {
    void reader.cancel().catch(() => {});
    return { ok: false, reason: 'read-failed' };
  }
  return { ok: true, bytes: total === buffer.byteLength ? buffer : buffer.slice(0, total) };
}

const WORKER_USER_AGENT = 'WindmarkTiles/1.0 (+https://www.windmark.app)';

async function fetchValidatedUpstream(
  initialUrl: string,
  localDev: boolean,
  upstreamOrigin: string | null,
  upstreamFetch: typeof fetch,
  signal: AbortSignal
): Promise<{ readonly ok: true; readonly response: Response } | { readonly ok: false; readonly code: string; readonly message: string }> {
  let currentUrl = initialUrl;
  const headers: Record<string, string> = {
    accept: 'image/webp,image/avif,image/*,*/*;q=0.8',
    'user-agent': WORKER_USER_AGENT
  };
  if (upstreamOrigin && !localDev) {
    headers.origin = upstreamOrigin;
    headers.referer = `${upstreamOrigin}/`;
  }
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const urlErr = validateUpstreamUrl(currentUrl, localDev);
    if (urlErr) return { ok: false, code: 'upstream-disallowed', message: urlErr };
    const response = await upstreamFetch(currentUrl, {
      headers,
      redirect: 'manual',
      signal
    });
    if (response.status === 301 || response.status === 302 || response.status === 307 || response.status === 308) {
      const location = response.headers.get('location');
      void response.body?.cancel?.().catch(() => {});
      if (!location || hop === MAX_REDIRECT_HOPS) {
        return { ok: false, code: 'upstream-redirect-blocked', message: 'Upstream redirect rejected' };
      }
      try { currentUrl = new URL(location, currentUrl).href; } catch {
        return { ok: false, code: 'upstream-redirect-blocked', message: 'Malformed redirect location' };
      }
      continue;
    }
    return { ok: true, response };
  }
  return { ok: false, code: 'upstream-redirect-blocked', message: 'Upstream redirect limit exceeded' };
}

type CascadeOutcome =
  | {
      readonly kind: 'tile';
      readonly bytes: Uint8Array;
      readonly contentType: string;
      readonly sourceId: string;
      readonly degraded: boolean;
    }
  | { readonly kind: 'missing' }
  | { readonly kind: 'error'; readonly code: string; readonly message: string };

interface BreakerState {
  consecutiveTransient: number;
  cooldownUntil: number;
}

interface BreakerHooks {
  isCoolingDown(ruleId: string, nowMs: number): boolean;
  recordSuccess(ruleId: string): void;
  recordAuthOrQuotaFailure(ruleId: string, nowMs: number): void;
  recordTransientFailure(ruleId: string, nowMs: number): void;
}

/** True for regional (`bounds`) or seasonal (`q1`..`q4`) rules whose transient outage must use short `DEGRADED_CACHE_CONTROL`. */
function isSpecializedRule(rule: SatelliteRule): boolean {
  return Boolean(rule.bounds?.length || (rule.seasons && rule.seasons.some(s => s !== 'base')));
}

async function fetchCascade(
  candidates: readonly SatelliteRule[],
  mode: SatelliteMode,
  z: number,
  x: number,
  y: number,
  localDev: boolean,
  upstreamOrigin: string | null,
  upstreamFetch: typeof fetch,
  callerSignal: AbortSignal,
  timeoutMs: number,
  maxBytes: number,
  entryNowMs: number,
  now: () => number,
  breaker: BreakerHooks,
  cache: TileCache | null,
  ctx: TilesWaitContext,
  pcSearchCache: Map<string, MosaicSearchCacheEntry>
): Promise<CascadeOutcome> {
  let degraded = false;
  let lastError: { code: string; message: string } | null = null;

  for (let i = 0; i < candidates.length; i++) {
    const rule = candidates[i]!;
    const hasNext = rule.fallback && i + 1 < candidates.length;
    const specialized = isSpecializedRule(rule);

    if (hasNext && breaker.isCoolingDown(rule.id, now())) {
      if (specialized) degraded = true;
      continue;
    }

    const attemptSignal = AbortSignal.any([callerSignal, AbortSignal.timeout(timeoutMs)]);

    let targetUrl: string;
    try {
      targetUrl = await rule.resolveUrl(mode, z, x, y, upstreamFetch, attemptSignal, entryNowMs, cache, ctx, pcSearchCache);
    } catch (error) {
      if (callerSignal.aborted) throw error;
      const status = (error as { status?: unknown } | null)?.status;
      const isAuthOrQuota = status === 401 || status === 403 || status === 429;
      lastError = isAuthOrQuota
        ? { code: 'upstream-error', message: `Upstream status ${status}` }
        : { code: 'upstream-unreachable', message: `Failed to resolve ${rule.id}` };
      if (hasNext) {
        if (isAuthOrQuota) breaker.recordAuthOrQuotaFailure(rule.id, now());
        else breaker.recordTransientFailure(rule.id, now());
        if (specialized) degraded = true;
        continue;
      }
      return { kind: 'error', ...lastError };
    }

    let upstream: Response;
    try {
      const fetched = await fetchValidatedUpstream(targetUrl, localDev, upstreamOrigin, upstreamFetch, attemptSignal);
      if (!fetched.ok) {
        lastError = { code: fetched.code, message: fetched.message };
        if (hasNext) {
          breaker.recordTransientFailure(rule.id, now());
          if (specialized) degraded = true;
          continue;
        }
        return { kind: 'error', ...lastError };
      }
      upstream = fetched.response;
    } catch (error) {
      if (callerSignal.aborted) throw error;
      lastError = { code: 'upstream-unreachable', message: 'Satellite upstream unreachable' };
      if (hasNext) {
        breaker.recordTransientFailure(rule.id, now());
        if (specialized) degraded = true;
        continue;
      }
      return { kind: 'error', ...lastError };
    }

    if (upstream.status === 404 || upstream.status === 204 || (upstream.status === 400 && Boolean(rule.bounds?.length)) || rule.isMissingTile(upstream)) {
      breaker.recordSuccess(rule.id);
      void upstream.body?.cancel?.().catch(() => {});
      if (hasNext) continue;
      return { kind: 'missing' };
    }

    if (upstream.status === 401 || upstream.status === 403 || upstream.status === 429) {
      void upstream.body?.cancel?.().catch(() => {});
      lastError = { code: 'upstream-error', message: `Upstream status ${upstream.status}` };
      if (hasNext) {
        breaker.recordAuthOrQuotaFailure(rule.id, now());
        if (specialized) degraded = true;
        continue;
      }
      return { kind: 'error', ...lastError };
    }

    if (!upstream.ok) {
      void upstream.body?.cancel?.().catch(() => {});
      lastError = { code: 'upstream-error', message: `Upstream status ${upstream.status}` };
      if (hasNext) {
        breaker.recordTransientFailure(rule.id, now());
        if (specialized) degraded = true;
        continue;
      }
      return { kind: 'error', ...lastError };
    }

    const rawType = upstream.headers.get('content-type') ?? 'image/jpeg';
    const contentType = rawType.split(';')[0]!.trim().toLowerCase();
    if (!contentType.startsWith('image/')) {
      void upstream.body?.cancel?.().catch(() => {});
      lastError = { code: 'upstream-invalid-type', message: 'Upstream returned non-image payload' };
      if (hasNext) {
        breaker.recordTransientFailure(rule.id, now());
        if (specialized) degraded = true;
        continue;
      }
      return { kind: 'error', ...lastError };
    }

    const bodyResult = await readBoundedBytes(upstream, maxBytes);
    if (!bodyResult.ok) {
      if (callerSignal.aborted) throw new DOMException('Aborted', 'AbortError');
      lastError = bodyResult.reason === 'too-large'
        ? { code: 'upstream-too-large', message: 'Upstream tile exceeded size budget' }
        : { code: 'upstream-unreachable', message: 'Upstream body stream failed' };
      if (hasNext) {
        breaker.recordTransientFailure(rule.id, now());
        if (specialized) degraded = true;
        continue;
      }
      return { kind: 'error', ...lastError };
    }

    if (bodyResult.bytes.byteLength === 0 || rule.isMissingTile(upstream, bodyResult.bytes.byteLength)) {
      breaker.recordSuccess(rule.id);
      if (hasNext) continue;
      return { kind: 'missing' };
    }

    breaker.recordSuccess(rule.id);
    return {
      kind: 'tile',
      bytes: bodyResult.bytes,
      contentType,
      sourceId: rule.id,
      degraded
    };
  }

  return lastError ? { kind: 'error', ...lastError } : { kind: 'missing' };
}

/** @internal */
export interface WorkerOptions {
  readonly fetchImpl?: typeof fetch;
  readonly cache?: TileCache | null;
  readonly upstreamTimeoutMs?: number;
  readonly maxTileBytes?: number;
  readonly maxInflightMisses?: number;
  readonly now?: () => number;
}

export function createTilesWorker(options: WorkerOptions = {}) {
  const upstreamFetch = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const timeoutMs = options.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
  const maxBytes = options.maxTileBytes ?? MAX_TILE_BYTES;
  const maxInflight = options.maxInflightMisses ?? MAX_INFLIGHT_MISSES;
  const now = options.now ?? (() => Date.now());
  // Self-expiring per-request leases ensure cancelled Cloudflare Worker IoContexts release capacity even when `finally` skips.
  const activeLeases = new Map<symbol, number>();
  const breakers = new Map<string, BreakerState>();
  const pcSearchCache = new Map<string, MosaicSearchCacheEntry>();

  const resolveCache = (env: TilesEnv): TileCache | null => {
    if (env.AV_TILE_CACHE === 'off') return null;
    if (options.cache !== undefined) return options.cache;
    const storage = (globalThis as { caches?: CacheStorage & { default?: Cache } }).caches;
    return storage?.default ?? null;
  };

  function acquireLease(nowMs: number, leaseMs: number, signal: AbortSignal): (() => void) | null {
    for (const [token, expiresAt] of activeLeases) {
      if (expiresAt <= nowMs) activeLeases.delete(token);
    }
    if (activeLeases.size >= maxInflight) return null;
    const token = Symbol();
    activeLeases.set(token, nowMs + leaseMs);
    const onAbort = () => { activeLeases.delete(token); };
    signal.addEventListener('abort', onAbort, { once: true });
    return () => {
      signal.removeEventListener('abort', onAbort);
      activeLeases.delete(token);
    };
  }

  function breakerFor(cacheFingerprint: string): BreakerHooks {
    const keyOf = (ruleId: string) => `${cacheFingerprint}:${ruleId}`;
    const upsert = (key: string, nowMs: number): BreakerState => {
      const existing = breakers.get(key);
      if (existing) return existing;
      if (breakers.size >= MAX_BREAKER_ENTRIES) {
        for (const [k, v] of breakers) {
          if (v.cooldownUntil <= nowMs) breakers.delete(k);
        }
        if (breakers.size >= MAX_BREAKER_ENTRIES) {
          const oldest = breakers.keys().next().value;
          if (oldest !== undefined) breakers.delete(oldest);
        }
      }
      const created: BreakerState = { consecutiveTransient: 0, cooldownUntil: 0 };
      breakers.set(key, created);
      return created;
    };
    return {
      isCoolingDown(ruleId, nowMs) {
        const entry = breakers.get(keyOf(ruleId));
        return entry !== undefined && entry.cooldownUntil > nowMs;
      },
      recordSuccess(ruleId) {
        breakers.delete(keyOf(ruleId));
      },
      recordAuthOrQuotaFailure(ruleId, nowMs) {
        const entry = upsert(keyOf(ruleId), nowMs);
        entry.consecutiveTransient = 0;
        entry.cooldownUntil = nowMs + AUTH_QUOTA_COOLDOWN_MS;
      },
      recordTransientFailure(ruleId, nowMs) {
        const entry = upsert(keyOf(ruleId), nowMs);
        entry.consecutiveTransient += 1;
        if (entry.consecutiveTransient >= TRANSIENT_BREAKER_THRESHOLD) {
          entry.consecutiveTransient = 0;
          entry.cooldownUntil = nowMs + TRANSIENT_COOLDOWN_MS;
        }
      }
    };
  }

  return {
    async fetch(request: Request, env: TilesEnv, ctx: TilesWaitContext = { waitUntil: () => {} }): Promise<Response> {
      const url = new URL(request.url);
      if (request.url.length > 4096 || url.pathname.includes('%')) {
        return jsonResponse(400, { code: 'invalid-request', message: 'Invalid tile URL' });
      }
      if (request.method === 'OPTIONS') {
        const auth = authorizeOrigin(request, env);
        if (!auth.allowed) return jsonResponse(403, { code: 'origin-forbidden', message: 'Origin denied' }, { vary: 'Origin, Referer' });
        return new Response(null, {
          status: 204,
          headers: {
            ...corsHeaders(auth.corsOrigin),
            'access-control-allow-methods': 'GET, HEAD, OPTIONS',
            'access-control-allow-headers': 'If-None-Match',
            'access-control-max-age': '86400'
          }
        });
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return jsonResponse(405, { code: 'method-not-allowed', message: 'Use GET or HEAD' }, { allow: 'GET, HEAD, OPTIONS' });
      }
      const head = request.method === 'HEAD';
      const finish = (res: Response) => {
        if (!head) return res;
        void res.body?.cancel?.().catch(() => {});
        return new Response(null, { status: res.status, headers: res.headers });
      };

      if (url.pathname === '/healthz') {
        if (url.search) return finish(jsonResponse(400, { code: 'invalid-query', message: 'Unexpected query parameters' }));
        const resolved = resolveCatalog(env);
        if (!resolved.ok) return finish(jsonResponse(503, { ok: false, code: 'invalid-catalog-config', message: resolved.error }));
        if (!resolved.catalog) return finish(jsonResponse(503, { ok: false, code: 'provider-unconfigured', ...(env.AV_DEPLOYMENT_ID ? { deploymentId: env.AV_DEPLOYMENT_ID } : {}) }));
        const { catalog } = resolved;
        return finish(jsonResponse(200, {
          ok: true,
          ...(env.AV_DEPLOYMENT_ID ? { deploymentId: env.AV_DEPLOYMENT_ID } : {}),
          maxZoom: catalog.maxZoom,
          seasonalMaxZoom: catalog.seasonalMaxZoom,
          tileSize: catalog.tileSize,
          seasons: catalog.seasons,
          attribution: catalog.attribution,
          sources: catalog.sources.map(s => s.id)
        }));
      }

      // All `/v1/satellite/*` routes authorize Origin/Referer first so error responses carry consistent Vary/CORS headers.
      const auth = authorizeOrigin(request, env);
      if (!auth.allowed) {
        return finish(jsonResponse(403, { code: 'origin-forbidden', message: 'Origin denied' }, { vary: 'Origin, Referer' }));
      }
      const cors = corsHeaders(auth.corsOrigin);

      if (url.pathname === '/v1/satellite/meta') {
        if (url.search) return finish(jsonResponse(400, { code: 'invalid-query', message: 'Unexpected query parameters' }, cors));
        const resolved = resolveCatalog(env);
        if (!resolved.ok) return finish(jsonResponse(503, { code: 'invalid-catalog-config', message: resolved.error }, cors));
        if (!resolved.catalog) return finish(jsonResponse(503, { code: 'provider-unconfigured', message: 'Satellite provider unconfigured' }, cors));
        const { catalog } = resolved;
        const etag = `"meta-${catalog.publicFingerprint}"`;
        const headers = {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': META_CACHE_CONTROL,
          etag,
          ...cors
        };
        if (matchesIfNoneMatch(request.headers.get('if-none-match'), etag)) {
          return new Response(null, { status: 304, headers });
        }
        return finish(new Response(JSON.stringify({
          maxZoom: catalog.maxZoom,
          seasonalMaxZoom: catalog.seasonalMaxZoom,
          tileSize: catalog.tileSize,
          seasons: catalog.seasons,
          attribution: catalog.attribution,
          sources: catalog.sources
        }), { status: 200, headers }));
      }

      let mode: SatelliteMode = 'base';
      let rawZ: string | undefined, rawX: string | undefined, rawY: string | undefined;
      const modeMatch = MODE_TILE_ROUTE.exec(url.pathname);
      if (modeMatch) {
        const parsedMode = parseSatelliteMode(modeMatch[1]!);
        if (!parsedMode) return finish(jsonResponse(400, { code: 'invalid-mode', message: 'Unknown satellite mode' }, cors));
        mode = parsedMode;
        [, , rawZ, rawX, rawY] = modeMatch;
      } else {
        const legacyMatch = LEGACY_TILE_ROUTE.exec(url.pathname);
        if (!legacyMatch) return finish(jsonResponse(404, { code: 'not-found', message: 'Route not found' }, cors));
        [, rawZ, rawX, rawY] = legacyMatch;
      }
      if (url.search) return finish(jsonResponse(400, { code: 'invalid-query', message: 'Unexpected query parameters' }, cors));

      const resolved = resolveCatalog(env);
      if (!resolved.ok) {
        return finish(jsonResponse(503, { code: 'invalid-catalog-config', message: resolved.error }, cors));
      }
      if (!resolved.catalog) {
        return finish(jsonResponse(503, { code: 'provider-unconfigured', message: 'Satellite provider unconfigured' }, cors));
      }
      const { catalog } = resolved;

      if (!CANONICAL_UINT.test(rawZ!) || !CANONICAL_UINT.test(rawX!) || !CANONICAL_UINT.test(rawY!)) {
        return finish(jsonResponse(400, { code: 'invalid-tile', message: 'Invalid tile coordinates' }, cors));
      }
      const z = Number(rawZ), x = Number(rawX), y = Number(rawY);
      if (z > MAX_SUPPORTED_ZOOM) {
        return finish(jsonResponse(400, { code: 'invalid-zoom', message: 'Zoom out of bounds' }, cors));
      }
      const span = 2 ** z;
      if (x >= span || y >= span) {
        return finish(jsonResponse(400, { code: 'invalid-tile', message: 'Tile out of bounds for zoom' }, cors));
      }

      const localDev = env.AV_LOCAL_DEVELOPMENT === 'true';
      if (env.TILE_RATE_LIMITER) {
        const rawIp = request.headers.get('CF-Connecting-IP') ?? (localDev ? 'localhost' : null);
        if (!rawIp) return finish(jsonResponse(503, { code: 'rate-limit-unavailable', message: 'Client IP unavailable' }, cors));
        const verdict = await env.TILE_RATE_LIMITER.limit({ key: rateLimitClientKey(rawIp) });
        if (!verdict.success) {
          return finish(jsonResponse(429, { code: 'rate-limit-exceeded', message: 'Tile rate limit exceeded' }, cors));
        }
      }

      const candidates = catalog.candidates(mode, z, x, y);
      if (candidates.length === 0) {
        return finish(new Response(null, { status: 404, headers: { 'cache-control': MISSING_CACHE_CONTROL, 'x-av-tile-mode': mode, ...cors } }));
      }

      const nowMs = now();
      const modeKey = mode === 'base' ? 'base' : `${mode}-${completedSeasonYear(mode, nowMs)}`;
      const cache = resolveCache(env);
      const tileIdentity = `${catalog.cacheFingerprint}/${modeKey}/${z}/${x}/${y}`;
      const cacheKey = new Request(`https://tiles.windmark.internal/v1/satellite/${tileIdentity}`);
      const ifNoneMatch = request.headers.get('if-none-match');
      if (cache) {
        const hit = await cache.match(cacheKey).catch(() => undefined);
        if (hit) {
          const etag = hit.headers.get('etag');
          const headers = new Headers(hit.headers);
          for (const [k, v] of Object.entries(cors)) headers.set(k, v);
          headers.set('x-av-tile-cache', 'hit');
          headers.set('x-av-tile-mode', mode);
          if (matchesIfNoneMatch(ifNoneMatch, etag)) {
            void hit.body?.cancel?.().catch(() => {});
            return new Response(null, { status: 304, headers });
          }
          return finish(new Response(hit.body, { status: hit.status, headers }));
        }
      }

      const leaseMs = Math.min(30_000, Math.max(1_000, timeoutMs * Math.min(candidates.length, 3) + 1_000));
      const releaseLease = acquireLease(now(), leaseMs, request.signal);
      if (!releaseLease) {
        return finish(jsonResponse(503, { code: 'tile-busy', message: 'Tile proxy at concurrency cap' }, { 'retry-after': '1', ...cors }));
      }

      let outcome: CascadeOutcome;
      try {
        outcome = await fetchCascade(
          candidates,
          mode,
          z,
          x,
          y,
          localDev,
          auth.upstreamOrigin,
          upstreamFetch,
          request.signal,
          timeoutMs,
          maxBytes,
          nowMs,
          now,
          breakerFor(catalog.cacheFingerprint),
          cache,
          ctx,
          pcSearchCache
        );
      } catch (error) {
        if (request.signal.aborted) throw error;
        return finish(jsonResponse(502, { code: 'upstream-unreachable', message: 'Satellite upstream unreachable' }, cors));
      } finally {
        releaseLease();
      }

      if (outcome.kind === 'missing') {
        return finish(new Response(null, {
          status: 404,
          headers: {
            'cache-control': MISSING_CACHE_CONTROL,
            'x-av-tile-mode': mode,
            ...cors
          }
        }));
      }
      if (outcome.kind === 'error') {
        return finish(jsonResponse(502, { code: outcome.code, message: outcome.message }, cors));
      }

      const etag = await tileRepresentationEtag(outcome.contentType, outcome.bytes);
      const baseHeaders = new Headers({
        'content-type': outcome.contentType,
        'cache-control': outcome.degraded ? DEGRADED_CACHE_CONTROL : TILE_CACHE_CONTROL,
        'x-content-type-options': 'nosniff',
        'x-av-tile-source': outcome.sourceId,
        etag
      });

      // Write non-degraded tiles into the 7-day Workers Cache while keeping transient regional/seasonal fallbacks short-lived.
      if (cache && !outcome.degraded) {
        ctx.waitUntil(cache.put(cacheKey, new Response(outcome.bytes as BodyInit, { status: 200, headers: baseHeaders })).catch(() => {}));
      }

      const responseHeaders = new Headers(baseHeaders);
      for (const [k, v] of Object.entries(cors)) responseHeaders.set(k, v);
      responseHeaders.set('x-av-tile-cache', 'miss');
      responseHeaders.set('x-av-tile-mode', mode);
      if (outcome.degraded) responseHeaders.set('x-av-tile-degraded', '1');

      if (matchesIfNoneMatch(ifNoneMatch, etag)) {
        return new Response(null, { status: 304, headers: responseHeaders });
      }
      return finish(new Response(outcome.bytes as BodyInit, { status: 200, headers: responseHeaders }));
    }
  };
}

export default createTilesWorker();
