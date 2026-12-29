import { describe, expect, it, vi } from 'vitest';
import { bboxesIntersect, completedSeasonYear, normalizeLinzApiKey, tileToGeoBBox, validateUpstreamUrl } from '../src/catalog';
import { createTilesWorker, resolveCatalog, type TilesEnv } from '../src/index';

const WEBP_STUB = new Uint8Array([82, 73, 70, 70, 20, 0, 0, 0, 87, 69, 66, 80]);

function memoryCache() {
  const map = new Map<string, Response>();
  return {
    map,
    async match(req: RequestInfo | URL) {
      const key = req instanceof Request ? req.url : String(req);
      const hit = map.get(key);
      return hit ? hit.clone() : undefined;
    },
    async put(req: RequestInfo | URL, res: Response) {
      const key = req instanceof Request ? req.url : String(req);
      map.set(key, res.clone());
    }
  };
}

function latLonToTile(lat: number, lon: number, z: number): { z: number; x: number; y: number } {
  const span = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * span);
  const rad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * span);
  return { z, x, y };
}

describe('@av/tiles multi-source & seasonal router', () => {
  it('resolves commercial, regional, seasonal, and custom SATELLITE_CONFIG catalogs while blocking SSRF tricks', () => {
    expect(resolveCatalog({})).toEqual({ ok: true, catalog: null });

    const local = resolveCatalog({ AV_LOCAL_DEVELOPMENT: 'true' });
    expect(local.ok && local.catalog?.seasons).toBe(true);
    expect(local.ok && local.catalog?.seasonalMaxZoom).toBe(14);
    expect(local.ok && local.catalog?.maxZoom).toBe(19);
    expect(local.ok && local.catalog?.sources.map(s => s.id)).toEqual([
      'sentinel2-seasonal',
      'modis-seasonal',
      'linz-nz',
      'swisstopo-ch',
      'ign-fr',
      'usgs-us',
      'local-world-imagery'
    ]);

    const maptilerOnly = resolveCatalog({ MAPTILER_API_KEY: 'mt-key', AV_REGIONAL_ORTHO: 'off' });
    expect(maptilerOnly.ok && maptilerOnly.catalog?.tileSize).toBe(512);
    expect(maptilerOnly.ok && maptilerOnly.catalog?.seasons).toBe(false);

    // When both MAPBOX_ACCESS_TOKEN and MAPTILER_API_KEY are set, Mapbox leads and cascades to MapTiler on failure, keeping 512 px tileSize when no 256 px regional/seasonal rule is active.
    const dualBase = resolveCatalog({ MAPBOX_ACCESS_TOKEN: 'mb-key', MAPTILER_API_KEY: 'mt-key', AV_REGIONAL_ORTHO: 'off' });
    expect(dualBase.ok && dualBase.catalog?.sources.map(s => s.id)).toEqual(['mapbox', 'maptiler']);
    expect(dualBase.ok && dualBase.catalog?.tileSize).toBe(512);

    // Rejects SSRF private/http URLs, subdomain authority smuggle, trailing-dot localhost, CGNAT, and invalid keyEnv.
    for (const bad of [
      { rules: [{ id: 'http', url: 'http://169.254.169.254/latest/{z}/{x}/{y}', attribution: 'x' }] },
      { rules: [{ id: 'sub-ip', url: 'https://{s}69.254.169.254/{z}/{x}/{y}', subdomains: ['1'], attribution: 'x' }] },
      { rules: [{ id: 'sub-local', url: 'https://{s}/{z}/{x}/{y}', subdomains: ['localhost'], attribution: 'x' }] },
      { rules: [{ id: 'host-token', url: 'https://{key}.example.com/{z}/{x}/{y}', attribution: 'x' }] },
      { rules: [{ id: 'leak', url: 'https://cdn.example/{z}/{x}/{y}?k={key}', attribution: 'x', keyEnv: 'AV_ALLOWED_ORIGINS' }] }
    ]) {
      expect(resolveCatalog({ SATELLITE_CONFIG: JSON.stringify(bad) }).ok).toBe(false);
    }
    expect(validateUpstreamUrl('https://localhost./tile.webp', false)).not.toBeNull();
    expect(validateUpstreamUrl('https://100.64.0.1/tile.webp', false)).not.toBeNull();
    expect(validateUpstreamUrl('https://user:pass@tiles.example.com/tile.webp', false)).not.toBeNull();
  });

  it('blocks SSRF via 302 redirects to private/link-local addresses', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('https://cdn.example/')) {
        return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } });
      }
      throw new Error('Should not follow redirect to link-local');
    });
    const worker = createTilesWorker({ fetchImpl, cache: null });
    const env: TilesEnv = {
      AV_ALLOWED_ORIGINS: 'https://www.windmark.app',
      SATELLITE_TILE_URL: 'https://cdn.example/{z}/{x}/{y}.webp'
    };
    const res = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/4/2/3', {
      headers: { origin: 'https://www.windmark.app' }
    }), env);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ code: 'upstream-disallowed' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('computes Web Mercator tile bboxes, antimeridian intersections, and completed season years', () => {
    const chatham = latLonToTile(-43.95, -176.55, 10);
    const chathamBox = tileToGeoBBox(chatham.z, chatham.x, chatham.y);
    expect(bboxesIntersect(chathamBox, [166.0, -47.5, -175.5, -34.0])).toBe(true);
    expect(bboxesIntersect(chathamBox, [5.95, 45.81, 10.50, 47.81])).toBe(false);

    expect(completedSeasonYear('q1', Date.parse('2027-02-15T00:00:00Z'))).toBe(2026);
    expect(completedSeasonYear('q1', Date.parse('2027-05-01T00:00:00Z'))).toBe(2027);
    expect(completedSeasonYear('q3', Date.parse('2026-12-22T00:00:00Z'))).toBe(2026);
    // Q4 completes only after Jan 1 of the next year so Dec 22 still uses the last complete Q4 (2025).
    expect(completedSeasonYear('q4', Date.parse('2026-12-22T00:00:00Z'))).toBe(2025);
    expect(completedSeasonYear('q4', Date.parse('2027-01-05T00:00:00Z'))).toBe(2026);
  });

  it('enforces Origin allowlists, OPTIONS/HEAD/healthz, Cloudflare-CDN-Cache-Control: no-store, and Referer Vary', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(WEBP_STUB, { status: 200, headers: { 'content-type': 'image/webp' } }));
    const worker = createTilesWorker({ fetchImpl, cache: null });
    const env: TilesEnv = {
      AV_DEPLOYMENT_ID: 'deadbeef-1-1',
      AV_ALLOWED_ORIGINS: 'https://www.windmark.app,https://windy-av-preview.pages.dev',
      MAPTILER_API_KEY: 'secret-key',
      AV_REGIONAL_ORTHO: 'off'
    };

    const health = await worker.fetch(new Request('https://tiles.windmark.app/healthz'), env);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, deploymentId: 'deadbeef-1-1', maxZoom: 20, tileSize: 512 });

    const preflight = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/5/10/12', {
      method: 'OPTIONS',
      headers: { origin: 'https://www.windmark.app' }
    }), env);
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('https://www.windmark.app');

    const nullOrigin = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/5/10/12', {
      headers: { origin: 'null', referer: 'https://www.windmark.app/' }
    }), env);
    expect(nullOrigin.status).toBe(403);
    expect(fetchImpl).not.toHaveBeenCalled();

    // Referer-authorized request sets Vary: Origin, Referer and Cloudflare-CDN-Cache-Control: no-store.
    const refererAllowed = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/5/10/12', {
      method: 'HEAD',
      headers: { referer: 'https://www.windmark.app/map' }
    }), env);
    expect(refererAllowed.status).toBe(200);
    expect(refererAllowed.headers.get('cloudflare-cdn-cache-control')).toBe('no-store');
    expect(refererAllowed.headers.get('vary')).toBe('Origin, Referer');
    expect((await refererAllowed.arrayBuffer()).byteLength).toBe(0);
  });

  it('serves Workers Cache hits, 304 If-None-Match revalidation, IPv6 /64 rate limiting, and key-rotation cache isolation', async () => {
    const cache = memoryCache();
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(WEBP_STUB, {
      status: 200,
      headers: { 'content-type': 'image/webp', etag: 'W/"tile-v1"', 'set-cookie': 'leak=1' }
    }));
    const seenRateKeys: string[] = [];
    let remaining = 3;
    const baseEnv: TilesEnv = {
      AV_ALLOWED_ORIGINS: 'https://www.windmark.app,https://windy-av-preview.pages.dev',
      MAPTILER_API_KEY: 'key-v1',
      AV_REGIONAL_ORTHO: 'off',
      TILE_RATE_LIMITER: { limit: async ({ key }) => { seenRateKeys.push(key); return { success: remaining-- > 0 }; } }
    };
    const worker = createTilesWorker({ fetchImpl, cache });
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };

    // Missing CF-Connecting-IP in production with rate limiter configured returns 503.
    const noIp = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/3/4/5', {
      headers: { origin: 'https://www.windmark.app' }
    }), baseEnv, ctx);
    expect(noIp.status).toBe(503);

    // Cold miss populates Workers Cache, uses documented .jpg extension, and forwards primary Origin/Referer headers for origin-restricted keys.
    const miss = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/3/4/5', {
      headers: { origin: 'https://windy-av-preview.pages.dev', 'cf-connecting-ip': '2001:db8:abcd:0012::1' }
    }), baseEnv, ctx);
    await Promise.all(pending);
    expect(miss.status).toBe(200);
    expect(miss.headers.get('x-av-tile-cache')).toBe('miss');
    expect(miss.headers.get('set-cookie')).toBeNull();
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.maptiler.com/tiles/satellite-v2/3/4/5.jpg?key=key-v1',
      expect.objectContaining({
        redirect: 'manual',
        headers: expect.objectContaining({
          origin: 'https://www.windmark.app',
          referer: 'https://www.windmark.app/'
        })
      })
    );

    // Warm hit + weak ETag 304 revalidation across second allowed origin using the worker's public representation validator.
    const missEtag = miss.headers.get('etag');
    expect(missEtag).toBeTruthy();
    expect(missEtag).not.toBe('W/"tile-v1"');
    const hit304 = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/3/4/5', {
      headers: { origin: 'https://windy-av-preview.pages.dev', 'cf-connecting-ip': '2001:db8:abcd:12::99', 'if-none-match': `W/${missEtag}` }
    }), baseEnv, ctx);
    expect(hit304.status).toBe(304);
    expect(hit304.headers.get('x-av-tile-cache')).toBe('hit');
    expect(hit304.headers.get('access-control-allow-origin')).toBe('https://windy-av-preview.pages.dev');
    expect(seenRateKeys).toEqual(['2001:0db8:abcd:0012::/64', '2001:0db8:abcd:0012::/64']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Rotating MAPTILER_API_KEY isolates cacheFingerprint so stale entries from the previous key are bypassed.
    const rotated = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/3/4/5', {
      headers: { origin: 'https://www.windmark.app', 'cf-connecting-ip': '203.0.113.9' }
    }), { ...baseEnv, MAPTILER_API_KEY: 'key-v2' }, ctx);
    expect(rotated.status).toBe(200);
    expect(rotated.headers.get('x-av-tile-cache')).toBe('miss');
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    // 4th request exceeds remaining (3) -> 429.
    const limited = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/3/4/5', {
      headers: { origin: 'https://www.windmark.app', 'cf-connecting-ip': '203.0.113.9' }
    }), baseEnv, ctx);
    expect(limited.status).toBe(429);
  });

  it('routes New Zealand tiles to cloud-free LINZ Aerial, falls back to daily ULID when LINZ_API_KEY is a non-Basemaps hex key, and cascades offshore empty tiles', async () => {
    expect(normalizeLinzApiKey('d01kda03s800123456789abcdef\n')).toBe('d01kda03s800123456789abcdef');
    expect(normalizeLinzApiKey('0123456789abcdef0123456789abcdef')).toBeNull();

    // Normalized LINZ secret fingerprinting rotates away from raw invalid hex keys and stays stable across valid ULID whitespace trimming.
    const catInvalidHex = resolveCatalog({ LINZ_API_KEY: '0123456789abcdef0123456789abcdef', MAPTILER_API_KEY: 'mt-key' });
    const catValidUlid = resolveCatalog({ LINZ_API_KEY: 'd01kda03s800123456789abcdef', MAPTILER_API_KEY: 'mt-key' });
    const catValidTrimmed = resolveCatalog({ LINZ_API_KEY: '  D01KDA03S800123456789ABCDEF\n', MAPTILER_API_KEY: 'mt-key\n' });
    expect(catInvalidHex.ok && catValidUlid.ok && catInvalidHex.catalog?.cacheFingerprint !== catValidUlid.catalog?.cacheFingerprint).toBe(true);
    expect(catValidUlid.ok && catValidTrimmed.ok && catValidUlid.catalog?.cacheFingerprint === catValidTrimmed.catalog?.cacheFingerprint).toBe(true);

    const wanaka = latLonToTile(-44.695, 169.135, 15);
    const offshore = latLonToTile(-36.0, 167.0, 14);
    const seenLinzUrls: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('basemaps.linz.govt.nz')) {
        seenLinzUrls.push(url);
        const apiParam = new URL(url).searchParams.get('api') ?? '';
        if (!/^[cd][0-9a-hjkmnp-tv-z]{26}$/.test(apiParam)) {
          return new Response('{"status":400,"message":"API Key Invalid: malformed"}', { status: 400, headers: { 'content-type': 'application/json' } });
        }
        if (url.includes(`/${offshore.z}/${offshore.x}/${offshore.y}.webp`)) {
          return new Response(new Uint8Array(204), {
            status: 200,
            headers: { 'content-type': 'image/webp', etag: 'W/"HN2F15LHPwQz47oodeENHj4QFvEUrg6zTCsJfLwNNuCF"' }
          });
        }
      }
      return new Response(WEBP_STUB, { status: 200, headers: { 'content-type': 'image/webp', etag: '"ok"' } });
    });
    const worker = createTilesWorker({ fetchImpl, cache: null });
    const env: TilesEnv = {
      AV_ALLOWED_ORIGINS: 'https://www.windmark.app',
      LINZ_API_KEY: '0123456789abcdef0123456789abcdef',
      MAPTILER_API_KEY: 'mt-key'
    };

    const nzHit = await worker.fetch(new Request(`https://tiles.windmark.app/v1/satellite/base/${wanaka.z}/${wanaka.x}/${wanaka.y}`, {
      headers: { origin: 'https://www.windmark.app' }
    }), env);
    expect(nzHit.status).toBe(200);
    expect(nzHit.headers.get('x-av-tile-source')).toBe('linz-nz');
    expect(seenLinzUrls[0]).toMatch(/\?api=c[0-9a-hjkmnp-tv-z]{26}$/);

    const offshoreHit = await worker.fetch(new Request(`https://tiles.windmark.app/v1/satellite/base/${offshore.z}/${offshore.x}/${offshore.y}`, {
      headers: { origin: 'https://www.windmark.app' }
    }), env);
    expect(offshoreHit.status).toBe(200);
    expect(offshoreHit.headers.get('x-av-tile-source')).toBe('maptiler');
  });

  it('cascades Swiss/French border misses cleanly and marks transient 503 or timeout fallbacks degraded without 7-day cache poisoning', async () => {
    const cache = memoryCache();
    const border = latLonToTile(46.02, 6.95, 15);
    let swissBehavior: '400' | '503' | 'hang' = '503';
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('swisstopo')) {
        if (swissBehavior === 'hang') {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new DOMException('Timeout', 'TimeoutError')), { once: true });
          });
        }
        return new Response('out of bounds', { status: Number(swissBehavior), headers: { 'content-type': 'application/json' } });
      }
      return new Response(WEBP_STUB, { status: 200, headers: { 'content-type': 'image/jpeg', etag: '"ign-1"' } });
    });
    const worker = createTilesWorker({ fetchImpl, cache, upstreamTimeoutMs: 25 });
    const env: TilesEnv = { AV_LOCAL_DEVELOPMENT: 'true' };
    const pending: Promise<unknown>[] = [];

    // 1. Timeout on Swisstopo -> falls back to IGN in ~25ms, marks degraded, skips 7-day cache.
    swissBehavior = 'hang';
    const timedOut = await worker.fetch(new Request(`http://localhost:5173/v1/satellite/base/${border.z}/${border.x}/${border.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env, { waitUntil: p => { pending.push(p); } });
    expect(timedOut.status).toBe(200);
    expect(timedOut.headers.get('x-av-tile-source')).toBe('ign-fr');
    expect(timedOut.headers.get('x-av-tile-degraded')).toBe('1');
    expect(cache.map.size).toBe(0);

    // 2. Permanent 400 out-of-coverage -> caches 7-day IGN fallback cleanly.
    swissBehavior = '400';
    const cleanRes = await worker.fetch(new Request(`http://localhost:5173/v1/satellite/base/${border.z}/${border.x}/${border.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env, { waitUntil: p => { pending.push(p); } });
    await Promise.all(pending);
    expect(cleanRes.status).toBe(200);
    expect(cleanRes.headers.get('x-av-tile-degraded')).toBeNull();
    expect(cache.map.size).toBe(1);
  });

  it('routes Armenia seasonal Q1/Q3 tiles, cascades ocean 404s to base, returns 404 above seasonalMaxZoom (z15+) for overzoom, and isolates PC registration aborts', async () => {
    const armeniaZ11 = latLonToTile(40.15, 44.80, 11);
    const armeniaZ15 = latLonToTile(40.15, 44.80, 15);
    const pacificOceanZ10 = { z: 10, x: 50, y: 512 };
    let releaseRegister!: () => void;
    const registerGate = new Promise<void>(resolve => { releaseRegister = resolve; });

    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/mosaic/register')) {
        expect(init?.redirect).toBe('manual');
        await new Promise<void>((resolve, reject) => {
          if (init?.signal?.aborted) {
            reject(init.signal.reason ?? new DOMException('Aborted', 'AbortError'));
            return;
          }
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError')), { once: true });
          void registerGate.then(resolve);
        });
        const body = JSON.parse(String(init?.body)) as { filter: { args: Array<{ args?: Array<{ interval?: string[] }> }> } };
        const interval = body.filter.args[1]?.args?.[1]?.interval?.[0] ?? '';
        const tag = interval.includes('-01-01') ? 'q1hash1234' : 'q3hash5678';
        return new Response(JSON.stringify({ searchid: tag }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes(`/WebMercatorQuad/10/${pacificOceanZ10.x}/${pacificOceanZ10.y}@1x`)) {
        return new Response('{"detail":"No assets"}', { status: 404, headers: { 'content-type': 'application/json' } });
      }
      return new Response(WEBP_STUB, { status: 200, headers: { 'content-type': 'image/webp' } });
    });
    const worker = createTilesWorker({
      fetchImpl,
      cache: null,
      now: () => Date.parse('2026-12-22T12:00:00Z')
    });
    const env: TilesEnv = { AV_LOCAL_DEVELOPMENT: 'true' };

    // Aborting tile A during shared mosaic registration must NOT abort sibling tile B!
    const abortA = new AbortController();
    const tileA = worker.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${armeniaZ11.z}/${armeniaZ11.x}/${armeniaZ11.y}`, {
      headers: { origin: 'http://localhost:5173' },
      signal: abortA.signal
    }), env);
    const tileB = worker.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${armeniaZ11.z}/${armeniaZ11.x + 1}/${armeniaZ11.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env);
    abortA.abort();
    await expect(tileA).rejects.toThrow();
    releaseRegister();
    const resB = await tileB;
    expect(resB.status).toBe(200);
    expect(resB.headers.get('x-av-tile-source')).toBe('sentinel2-seasonal');
    expect(resB.headers.get('x-av-tile-degraded')).toBeNull();

    // Ocean 404 at z10 in Q1 cascades cleanly to local-world-imagery without marking degraded.
    const oceanRes = await worker.fetch(new Request(`http://localhost:5173/v1/satellite/q1/10/${pacificOceanZ10.x}/${pacificOceanZ10.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env);
    expect(oceanRes.status).toBe(200);
    expect(oceanRes.headers.get('x-av-tile-source')).toBe('local-world-imagery');
    expect(oceanRes.headers.get('x-av-tile-degraded')).toBeNull();

    // At z15 (above seasonalMaxZoom 14), Q1 returns 404 so MapLibre overzooms z14 snowy Sentinel-2 instead of swapping to summer orthos!
    const z15Seasonal = await worker.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${armeniaZ15.z}/${armeniaZ15.x}/${armeniaZ15.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env);
    expect(z15Seasonal.status).toBe(404);
  });

  it('isolates per-request IoContexts on client disconnect, expires stuck leases, cools down 429 primary global base while caching secondary base, and hides secrets in /meta', async () => {
    const cache = memoryCache();
    let nowMs = 1_000_000;
    let mapboxCalls = 0;
    let maptilerCalls = 0;
    let releaseUpstream!: (res: Response) => void;
    const upstreamGate = new Promise<Response>(resolve => { releaseUpstream = resolve; });
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('api.mapbox.com')) {
        mapboxCalls += 1;
        return new Response('Too Many Requests', { status: 429 });
      }
      if (url.includes('/3/4/5.jpg')) {
        return new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
          void upstreamGate.then(r => resolve(r.clone()));
        });
      }
      if (url.includes('/3/4/6.jpg')) return new Response(new Uint8Array(2048), { status: 200, headers: { 'content-type': 'image/jpeg' } });
      maptilerCalls += 1;
      return new Response(WEBP_STUB, { status: 200, headers: { 'content-type': 'image/jpeg', etag: '"mt-1"' } });
    });

    const worker = createTilesWorker({
      fetchImpl,
      cache,
      maxTileBytes: 1024,
      maxInflightMisses: 2,
      upstreamTimeoutMs: 5_000,
      now: () => nowMs
    });
    const env: TilesEnv = {
      AV_ALLOWED_ORIGINS: 'https://www.windmark.app',
      MAPBOX_ACCESS_TOKEN: 'super-secret-mb-key',
      MAPTILER_API_KEY: 'super-secret-mt-key',
      LINZ_API_KEY: 'super-secret-linz-key',
      CDSE_WMTS_INSTANCE_ID: '12345678-1234-1234-1234-123456789abc'
    };
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };

    // 1. Primary Mapbox 429 trips 5-minute cooldown; peer global MapTiler succeeds without degraded flag and caches for 7 days.
    const firstGlobal = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/base/4/2/3', { headers: { origin: 'https://www.windmark.app' } }), env, ctx);
    await Promise.all(pending);
    expect(firstGlobal.status).toBe(200);
    expect(firstGlobal.headers.get('x-av-tile-source')).toBe('maptiler');
    expect(firstGlobal.headers.get('x-av-tile-degraded')).toBeNull();
    expect(cache.map.size).toBe(1);
    expect(mapboxCalls).toBe(1);
    expect(maptilerCalls).toBe(1);

    // Next cold global miss skips Mapbox immediately while cooldown is active (0 extra Mapbox calls) and caches too.
    const secondGlobal = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/base/4/2/4', { headers: { origin: 'https://www.windmark.app' } }), env, ctx);
    await Promise.all(pending);
    expect(secondGlobal.status).toBe(200);
    expect(mapboxCalls).toBe(1);
    expect(maptilerCalls).toBe(2);
    expect(cache.map.size).toBe(2);

    // 2. Concurrent misses run in isolated per-request contexts; aborting req1 frees its lease immediately without wedging the isolate.
    const abort1 = new AbortController();
    const req1 = worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/base/3/4/5', { headers: { origin: 'https://www.windmark.app' }, signal: abort1.signal }), env, ctx);
    const req2 = worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/base/3/4/5', { headers: { origin: 'https://www.windmark.app' } }), env, ctx);
    // 3rd simultaneous cold miss exceeds maxInflightMisses (2) -> 503 tile-busy!
    const req3Busy = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/base/3/4/7', { headers: { origin: 'https://www.windmark.app' } }), env, ctx);
    expect(req3Busy.status).toBe(503);

    // Disconnecting req1 frees its lease immediately, allowing a new request before req2 even finishes.
    abort1.abort();
    await expect(req1).rejects.toThrow();
    const reqAfterAbort = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/base/4/2/5', { headers: { origin: 'https://www.windmark.app' } }), env, ctx);
    expect(reqAfterAbort.status).toBe(200);

    releaseUpstream(new Response(WEBP_STUB, { status: 200, headers: { 'content-type': 'image/jpeg', etag: '"v1"' } }));
    const res2 = await req2;
    await Promise.all(pending);
    expect(res2.status).toBe(200);

    // 3. Advancing past the 5-minute cooldown retries Mapbox cleanly.
    nowMs += 5 * 60_000 + 1;
    const afterCooldown = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/base/4/2/6', { headers: { origin: 'https://www.windmark.app' } }), env, ctx);
    expect(afterCooldown.status).toBe(200);
    expect(mapboxCalls).toBe(2);

    const tooLarge = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/base/3/4/6', { headers: { origin: 'https://www.windmark.app' } }), env, ctx);
    expect(tooLarge.status).toBe(502);

    const meta = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/meta', { headers: { origin: 'https://www.windmark.app' } }), env);
    const metaText = await meta.text();
    expect(metaText).not.toContain('super-secret');
    expect(metaText).not.toContain('12345678-1234');
    expect(JSON.parse(metaText)).toMatchObject({ seasons: true, seasonalMaxZoom: 14, maxZoom: 20 });
  });

  it('routes Planetary Computer 429/403 registration failures to 5-min auth/quota cooldown while keeping 503 on transient breaker', async () => {
    const tile = latLonToTile(40.15, 44.80, 11);
    const env: TilesEnv = { AV_LOCAL_DEVELOPMENT: 'true' };

    for (const authStatus of [429, 403, 401] as const) {
      let nowMs = Date.parse('2026-12-22T12:00:00Z');
      let registerCalls = 0;
      const cache = memoryCache();
      const pending: Promise<unknown>[] = [];
      const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };
      const fetchImpl = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.endsWith('/mosaic/register')) {
          registerCalls += 1;
          return new Response('rate limited', { status: authStatus });
        }
        return new Response(WEBP_STUB, { status: 200, headers: { 'content-type': 'image/jpeg' } });
      });
      const worker = createTilesWorker({ fetchImpl, cache, now: () => nowMs });

      // 1st failure trips 5-minute auth/quota cooldown immediately and cascades as degraded without caching.
      const res1 = await worker.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x}/${tile.y}`, {
        headers: { origin: 'http://localhost:5173' }
      }), env, ctx);
      await Promise.all(pending);
      expect(res1.status).toBe(200);
      expect(res1.headers.get('x-av-tile-source')).toBe('local-world-imagery');
      expect(res1.headers.get('x-av-tile-degraded')).toBe('1');
      expect(registerCalls).toBe(1);
      expect(cache.map.size).toBe(0);

      // Still cooling down at +4m59.999s -> skips PC registration without calling /mosaic/register again.
      nowMs += 5 * 60_000 - 1;
      const res2 = await worker.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x + 1}/${tile.y}`, {
        headers: { origin: 'http://localhost:5173' }
      }), env, ctx);
      expect(res2.status).toBe(200);
      expect(res2.headers.get('x-av-tile-degraded')).toBe('1');
      expect(registerCalls).toBe(1);

      // At +5m00s, cooldown expires and PC registration is retried.
      nowMs += 1;
      const res3 = await worker.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x + 2}/${tile.y}`, {
        headers: { origin: 'http://localhost:5173' }
      }), env, ctx);
      expect(res3.status).toBe(200);
      expect(registerCalls).toBe(2);
    }

    // Transient 503 registration errors require 3 consecutive failures and use the 15 s transient cooldown, not 5 min.
    let nowMs = Date.parse('2026-12-22T12:00:00Z');
    let register503Calls = 0;
    const fetch503 = vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith('/mosaic/register')) {
        register503Calls += 1;
        return new Response('unavailable', { status: 503 });
      }
      return new Response(WEBP_STUB, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    });
    const worker503 = createTilesWorker({ fetchImpl: fetch503, cache: null, now: () => nowMs });
    for (let i = 0; i < 3; i++) {
      const r = await worker503.fetch(new Request(`http://localhost:5173/v1/satellite/q2/${tile.z}/${tile.x + i}/${tile.y}`, {
        headers: { origin: 'http://localhost:5173' }
      }), env);
      expect(r.status).toBe(200);
      expect(r.headers.get('x-av-tile-degraded')).toBe('1');
    }
    expect(register503Calls).toBe(3);

    // 4th call at +14.999s is skipped by transient cooldown; +15s retries.
    nowMs += 14_999;
    await worker503.fetch(new Request(`http://localhost:5173/v1/satellite/q2/${tile.z}/${tile.x + 3}/${tile.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env);
    expect(register503Calls).toBe(3);

    nowMs += 1;
    await worker503.fetch(new Request(`http://localhost:5173/v1/satellite/q2/${tile.z}/${tile.x + 4}/${tile.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env);
    expect(register503Calls).toBe(4);
  });

  it('caches Planetary Computer searchId in Cloudflare Cache API via synthetic GET Request across cold isolates and validates/guards edge cache', async () => {
    const tile = latLonToTile(40.15, 44.80, 11);
    const fixedNow = Date.parse('2026-12-22T12:00:00Z');
    const env: TilesEnv = { AV_LOCAL_DEVELOPMENT: 'true' };
    const store = new Map<string, Response>();
    const seenMethods: string[] = [];
    const strictGetCache = {
      async match(req: RequestInfo | URL) {
        if (!(req instanceof Request) || req.method !== 'GET') {
          throw new Error('Cloudflare Cache API only accepts GET Requests');
        }
        seenMethods.push(`match:${req.method}`);
        const hit = store.get(req.url);
        return hit ? hit.clone() : undefined;
      },
      async put(req: RequestInfo | URL, res: Response) {
        if (!(req instanceof Request) || req.method !== 'GET') {
          throw new Error('Cloudflare Cache API only accepts GET Requests');
        }
        seenMethods.push(`put:${req.method}`);
        store.set(req.url, res.clone());
      }
    };

    let registerCalls = 0;
    const seenTileUrls: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/mosaic/register')) {
        registerCalls += 1;
        return new Response(JSON.stringify({ searchid: `pcsearch0${registerCalls}` }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      seenTileUrls.push(url);
      return new Response(WEBP_STUB, { status: 200, headers: { 'content-type': 'image/webp' } });
    });

    // Isolate 1 populates Cloudflare Cache API with synthetic GET key and 6h max-age.
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };
    const isolate1 = createTilesWorker({ fetchImpl, cache: strictGetCache, now: () => fixedNow });
    const res1 = await isolate1.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x}/${tile.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env, ctx);
    await Promise.all(pending);
    expect(res1.status).toBe(200);
    expect(res1.headers.get('x-av-tile-source')).toBe('sentinel2-seasonal');
    expect(registerCalls).toBe(1);

    const pcCacheUrl = 'https://tiles.windmark.internal/v1/internal/pc-mosaic/v1/2026/q1';
    const cachedPcEntry = store.get(pcCacheUrl);
    expect(cachedPcEntry?.status).toBe(200);
    expect(cachedPcEntry?.headers.get('cache-control')).toBe('public, max-age=21600');
    expect(await cachedPcEntry?.clone().text()).toBe('pcsearch01');
    expect(seenMethods.every(m => m.endsWith(':GET'))).toBe(true);

    // Cold Isolate 2 (fresh worker with empty in-memory pcSearchCache) reuses edge-cached searchId for another tile with 0 POSTs.
    const isolate2 = createTilesWorker({ fetchImpl, cache: strictGetCache, now: () => fixedNow });
    const res2 = await isolate2.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x + 1}/${tile.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env, ctx);
    await Promise.all(pending);
    expect(res2.status).toBe(200);
    expect(res2.headers.get('x-av-tile-source')).toBe('sentinel2-seasonal');
    expect(registerCalls).toBe(1);
    expect(seenTileUrls[1]).toContain('/mosaic/pcsearch01/tiles/');

    // Cold Isolate 3 rejects invalid/corrupted cached searchId and falls back to POST /mosaic/register.
    store.set(pcCacheUrl, new Response('../bad-id', { status: 200, headers: { 'cache-control': 'public, max-age=21600' } }));
    const isolate3 = createTilesWorker({ fetchImpl, cache: strictGetCache, now: () => fixedNow });
    const res3 = await isolate3.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x + 2}/${tile.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env, ctx);
    await Promise.all(pending);
    expect(res3.status).toBe(200);
    expect(registerCalls).toBe(2);
    expect(seenTileUrls[2]).toContain('/mosaic/pcsearch02/tiles/');

    // Cold Isolate 4 survives failing cache.match / cache.put gracefully.
    const brokenCache = {
      match: vi.fn(async () => { throw new Error('cache read failed'); }),
      put: vi.fn(async () => { throw new Error('cache write failed'); })
    };
    const isolate4 = createTilesWorker({ fetchImpl, cache: brokenCache, now: () => fixedNow });
    const res4 = await isolate4.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x + 3}/${tile.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env, ctx);
    await Promise.all(pending);
    expect(res4.status).toBe(200);
    expect(registerCalls).toBe(3);

    // AV_TILE_CACHE='off' skips Cache API completely (neither match nor put called).
    const spyCache = { match: vi.fn(strictGetCache.match), put: vi.fn(strictGetCache.put) };
    const isolate5 = createTilesWorker({ fetchImpl, cache: spyCache, now: () => fixedNow });
    const res5 = await isolate5.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x + 4}/${tile.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), { ...env, AV_TILE_CACHE: 'off' }, ctx);
    await Promise.all(pending);
    expect(res5.status).toBe(200);
    expect(spyCache.match).not.toHaveBeenCalled();
    expect(spyCache.put).not.toHaveBeenCalled();
    expect(registerCalls).toBe(4);

    // Non-ok (500) edge-cache hit falls through cleanly to POST /mosaic/register.
    store.set(pcCacheUrl, new Response('server error', { status: 500 }));
    const isolate6 = createTilesWorker({ fetchImpl, cache: strictGetCache, now: () => fixedNow });
    const res6 = await isolate6.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x + 5}/${tile.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env, ctx);
    await Promise.all(pending);
    expect(res6.status).toBe(200);
    expect(registerCalls).toBe(5);
    expect(seenTileUrls.at(-1)).toContain('/mosaic/pcsearch05/tiles/');

    // Age header clamping: Age=18000 (5 h) expires localCache after 1 h; Age=21600 skips localCache; Age=invalid keeps full 6 h.
    let pcEdgeMatchCount = 0;
    const countingCache = {
      async match(req: RequestInfo | URL) {
        if (req instanceof Request && req.url === pcCacheUrl) pcEdgeMatchCount += 1;
        return strictGetCache.match(req);
      },
      put: strictGetCache.put
    };

    let ageClock = fixedNow;
    store.set(pcCacheUrl, new Response('age18000id', { status: 200, headers: { age: '18000', 'cache-control': 'public, max-age=21600' } }));
    const isoAge18000 = createTilesWorker({ fetchImpl, cache: countingCache, now: () => ageClock });
    await isoAge18000.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x + 6}/${tile.y}`, { headers: { origin: 'http://localhost:5173' } }), env, ctx);
    expect(pcEdgeMatchCount).toBe(1);
    ageClock += 3_599_000;
    await isoAge18000.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x + 7}/${tile.y}`, { headers: { origin: 'http://localhost:5173' } }), env, ctx);
    expect(pcEdgeMatchCount).toBe(1); // Still served from localCache before 1 h elapses.
    ageClock += 1_000;
    await isoAge18000.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x + 8}/${tile.y}`, { headers: { origin: 'http://localhost:5173' } }), env, ctx);
    expect(pcEdgeMatchCount).toBe(2); // Local cache expired at +1 h, re-checked edge cache.

    pcEdgeMatchCount = 0;
    ageClock = fixedNow;
    store.set(pcCacheUrl, new Response('age21600id', { status: 200, headers: { age: '21600', 'cache-control': 'public, max-age=21600' } }));
    const isoAge21600 = createTilesWorker({ fetchImpl, cache: countingCache, now: () => ageClock });
    await isoAge21600.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x + 9}/${tile.y}`, { headers: { origin: 'http://localhost:5173' } }), env, ctx);
    await isoAge21600.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x + 10}/${tile.y}`, { headers: { origin: 'http://localhost:5173' } }), env, ctx);
    expect(pcEdgeMatchCount).toBe(2); // Age=21600 skipped localCache, so second tile checked edge cache again.

    pcEdgeMatchCount = 0;
    ageClock = fixedNow;
    store.set(pcCacheUrl, new Response('ageinvalid1', { status: 200, headers: { age: 'invalid', 'cache-control': 'public, max-age=21600' } }));
    const isoAgeInvalid = createTilesWorker({ fetchImpl, cache: countingCache, now: () => ageClock });
    await isoAgeInvalid.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x + 11}/${tile.y}`, { headers: { origin: 'http://localhost:5173' } }), env, ctx);
    ageClock += 21_599_000;
    await isoAgeInvalid.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x + 12}/${tile.y}`, { headers: { origin: 'http://localhost:5173' } }), env, ctx);
    expect(pcEdgeMatchCount).toBe(1); // Invalid Age fell back to full 6 h local TTL.
    ageClock += 1_000;
    await isoAgeInvalid.fetch(new Request(`http://localhost:5173/v1/satellite/q1/${tile.z}/${tile.x + 13}/${tile.y}`, { headers: { origin: 'http://localhost:5173' } }), env, ctx);
    expect(pcEdgeMatchCount).toBe(2);
    expect(registerCalls).toBe(5);
  });

  it('measures timeout cooldowns from timeout completion via injectable now() while keeping entry nowMs for season year', async () => {
    const border = latLonToTile(46.02, 6.95, 15);
    const env: TilesEnv = { AV_LOCAL_DEVELOPMENT: 'true' };
    let nowMs = 1_000_000;
    let swissCalls = 0;

    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes('swisstopo')) {
        swissCalls += 1;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            // Simulate an 8 s upstream timeout elapsing before the failure completes.
            nowMs += 8_000;
            reject(init.signal?.reason ?? new DOMException('Timeout', 'TimeoutError'));
          }, { once: true });
        });
      }
      return new Response(WEBP_STUB, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    });

    const worker = createTilesWorker({ fetchImpl, cache: null, upstreamTimeoutMs: 15, now: () => nowMs });

    // 3 consecutive timeouts finish at 1_008_000, 1_016_000, and 1_024_000 -> cooldownUntil = 1_024_000 + 15_000 = 1_039_000.
    for (let i = 0; i < 3; i++) {
      const res = await worker.fetch(new Request(`http://localhost:5173/v1/satellite/base/${border.z}/${border.x}/${border.y}`, {
        headers: { origin: 'http://localhost:5173' }
      }), env);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-av-tile-source')).toBe('ign-fr');
      expect(res.headers.get('x-av-tile-degraded')).toBe('1');
    }
    expect(swissCalls).toBe(3);
    expect(nowMs).toBe(1_024_000);

    // At +7 s (1_031_000, where stale request-start nowMs of 1_016_000 + 15_000 would have expired!) and +14.999 s, breaker must still be open.
    nowMs = 1_031_000;
    await worker.fetch(new Request(`http://localhost:5173/v1/satellite/base/${border.z}/${border.x}/${border.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env);
    expect(swissCalls).toBe(3);

    nowMs = 1_038_999;
    await worker.fetch(new Request(`http://localhost:5173/v1/satellite/base/${border.z}/${border.x}/${border.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env);
    expect(swissCalls).toBe(3);

    // At +15 s from timeout completion (1_039_000), cooldown expires and Swisstopo is retried.
    nowMs = 1_039_000;
    await worker.fetch(new Request(`http://localhost:5173/v1/satellite/base/${border.z}/${border.x}/${border.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env);
    expect(swissCalls).toBe(4);

    // Verify completedSeasonYear / modeKey remain pinned to entry nowMs even if clock crosses Jan 1 UTC mid-request.
    const armenia = latLonToTile(40.15, 44.80, 11);
    let seasonalClock = Date.parse('2026-12-31T23:59:59Z');
    const seenIntervals: string[] = [];
    const cache = memoryCache();
    const pending: Promise<unknown>[] = [];
    const seasonalFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/mosaic/register')) {
        const body = JSON.parse(String(init?.body)) as { filter: { args: Array<{ args?: Array<{ interval?: string[] }> }> } };
        seenIntervals.push(body.filter.args[1]?.args?.[1]?.interval?.[0] ?? '');
        seasonalClock = Date.parse('2027-01-01T00:00:05Z');
        return new Response(JSON.stringify({ searchid: 'q4rollover1' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(WEBP_STUB, { status: 200, headers: { 'content-type': 'image/webp' } });
    });
    const seasonalWorker = createTilesWorker({ fetchImpl: seasonalFetch, cache, now: () => seasonalClock });
    const q4Res = await seasonalWorker.fetch(new Request(`http://localhost:5173/v1/satellite/q4/${armenia.z}/${armenia.x}/${armenia.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env, { waitUntil: p => { pending.push(p); } });
    await Promise.all(pending);
    expect(q4Res.status).toBe(200);
    expect(seenIntervals).toEqual(['2025-10-01T00:00:00Z']);
    expect([...cache.map.keys()].some(k => k.includes('/q4-2025/'))).toBe(true);
  });

  it('normalizes IPv4-mapped IPv6 addresses to distinct embedded IPv4 rate-limit keys', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(WEBP_STUB, {
      status: 200,
      headers: { 'content-type': 'image/webp' }
    }));
    const seenRateKeys: string[] = [];
    const env: TilesEnv = {
      AV_ALLOWED_ORIGINS: 'https://www.windmark.app',
      MAPTILER_API_KEY: 'key-v1',
      AV_REGIONAL_ORTHO: 'off',
      TILE_RATE_LIMITER: {
        limit: async ({ key }) => {
          seenRateKeys.push(key);
          return { success: true };
        }
      }
    };
    const worker = createTilesWorker({ fetchImpl, cache: null });

    for (const ip of [
      '::ffff:203.0.113.7',
      '::ffff:203.0.113.8',
      '::FFFF:203.0.113.7',
      '0:0:0:0:0:ffff:203.0.113.7',
      '203.0.113.7',
      '2001:db8:abcd:0012::1',
      '2001:db8:abcd:12::99'
    ]) {
      const res = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/3/4/5', {
        headers: { origin: 'https://www.windmark.app', 'cf-connecting-ip': ip }
      }), env);
      expect(res.status).toBe(200);
    }

    expect(seenRateKeys).toEqual([
      '203.0.113.7',
      '203.0.113.8',
      '203.0.113.7',
      '203.0.113.7',
      '203.0.113.7',
      '2001:0db8:abcd:0012::/64',
      '2001:0db8:abcd:0012::/64'
    ]);
  });

  it('keys tile cache by effective imagery sources across presets, extendPresets, explicit replacement, seasonal modes, trimmed env vars, and custom keyEnv bindings', async () => {
    const bytesOf = (tag: number) => new Uint8Array([82, 73, 70, 70, tag, 0, 0, 0, 87, 69, 66, 80, tag]);
    const BYTES_A = bytesOf(1);
    const BYTES_B = bytesOf(2);
    const BYTES_Q1_2026 = bytesOf(3);
    const BYTES_Q2_2026 = bytesOf(4);
    const BYTES_Q1_2027_A = bytesOf(5);
    const BYTES_Q1_2027_B = bytesOf(6);
    const BYTES_CDSE_A = bytesOf(7);
    const BYTES_CDSE_B = bytesOf(8);
    const BYTES_KEY_A = bytesOf(9);
    const BYTES_KEY_B = bytesOf(10);
    const BYTES_LINZ_HEX_A = bytesOf(11);
    const BYTES_LINZ_HEX_B = bytesOf(12);

    const calls = new Map<string, number>();
    const bump = (key: string) => { calls.set(key, (calls.get(key) ?? 0) + 1); };
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('https://a.example/')) { bump('a'); return new Response(BYTES_A, { status: 200, headers: { 'content-type': 'image/webp' } }); }
      if (url.startsWith('https://b.example/')) { bump('b'); return new Response(BYTES_B, { status: 200, headers: { 'content-type': 'image/webp' } }); }
      if (url.startsWith('https://seasonal-a.example/q1/2026/')) { bump('sa-q1-2026'); return new Response(BYTES_Q1_2026, { status: 200, headers: { 'content-type': 'image/webp' } }); }
      if (url.startsWith('https://seasonal-a.example/q2/2026/')) { bump('sa-q2-2026'); return new Response(BYTES_Q2_2026, { status: 200, headers: { 'content-type': 'image/webp' } }); }
      if (url.startsWith('https://seasonal-a.example/q1/2027/')) { bump('sa-q1-2027'); return new Response(BYTES_Q1_2027_A, { status: 200, headers: { 'content-type': 'image/webp' } }); }
      if (url.startsWith('https://seasonal-b.example/q1/2027/')) { bump('sb-q1-2027'); return new Response(BYTES_Q1_2027_B, { status: 200, headers: { 'content-type': 'image/webp' } }); }
      if (url.includes('11111111-1111-1111-1111-111111111111')) { bump('cdse-a'); return new Response(BYTES_CDSE_A, { status: 200, headers: { 'content-type': 'image/jpeg' } }); }
      if (url.includes('22222222-2222-2222-2222-222222222222')) { bump('cdse-b'); return new Response(BYTES_CDSE_B, { status: 200, headers: { 'content-type': 'image/jpeg' } }); }
      if (url.includes('k=dummy-key-a')) { bump('key-a'); return new Response(BYTES_KEY_A, { status: 200, headers: { 'content-type': 'image/webp' } }); }
      if (url.includes('k=dummy-key-b')) { bump('key-b'); return new Response(BYTES_KEY_B, { status: 200, headers: { 'content-type': 'image/webp' } }); }
      if (url.includes('k=0123456789abcdef0123456789abcdef')) { bump('linz-hex-a'); return new Response(BYTES_LINZ_HEX_A, { status: 200, headers: { 'content-type': 'image/webp' } }); }
      if (url.includes('k=fedcba9876543210fedcba9876543210')) { bump('linz-hex-b'); return new Response(BYTES_LINZ_HEX_B, { status: 200, headers: { 'content-type': 'image/webp' } }); }
      if (url.includes('api.maptiler.com') && url.includes('key=dummy-mt')) { bump('mt'); return new Response(BYTES_A, { status: 200, headers: { 'content-type': 'image/jpeg' } }); }
      if (url.includes('api.mapbox.com') && url.includes('access_token=dummy-mb')) { bump('mb'); return new Response(BYTES_B, { status: 200, headers: { 'content-type': 'image/jpeg' } }); }
      throw new Error(`Unexpected upstream URL: ${url}`);
    });

    const cache = memoryCache();
    let nowMs = Date.parse('2026-10-15T12:00:00Z');
    const worker = createTilesWorker({ fetchImpl, cache, now: () => nowMs });
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };
    const fetchTile = async (path: string, env: TilesEnv) => {
      const res = await worker.fetch(new Request(`https://tiles.windmark.app${path}`, {
        headers: { origin: 'https://www.windmark.app' }
      }), env, ctx);
      await Promise.all(pending.splice(0));
      return { res, bytes: new Uint8Array(await res.arrayBuffer()) };
    };

    const baseHeadersEnv: TilesEnv = { AV_ALLOWED_ORIGINS: 'https://www.windmark.app', AV_REGIONAL_ORTHO: 'off' };

    // 1. Preset-only: A -> B misses, next B hits, rollback to A hits A.
    const presetA: TilesEnv = { ...baseHeadersEnv, SATELLITE_TILE_URL: 'https://a.example/{z}/{x}/{y}.webp' };
    const presetB: TilesEnv = { ...baseHeadersEnv, SATELLITE_TILE_URL: 'https://b.example/{z}/{x}/{y}.webp' };
    const p1 = await fetchTile('/v1/satellite/base/4/2/3', presetA);
    expect(p1.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(p1.bytes).toEqual(BYTES_A);
    expect(calls.get('a')).toBe(1);

    const p2 = await fetchTile('/v1/satellite/base/4/2/3', presetB);
    expect(p2.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(p2.bytes).toEqual(BYTES_B);
    expect(calls.get('b')).toBe(1);

    const p3 = await fetchTile('/v1/satellite/base/4/2/3', presetB);
    expect(p3.res.headers.get('x-av-tile-cache')).toBe('hit');
    expect(p3.bytes).toEqual(BYTES_B);
    expect(calls.get('b')).toBe(1);

    const p4 = await fetchTile('/v1/satellite/base/4/2/3', presetA);
    expect(p4.res.headers.get('x-av-tile-cache')).toBe('hit');
    expect(p4.bytes).toEqual(BYTES_A);
    expect(calls.get('a')).toBe(1);

    // 2. Extension (`{"extendPresets":true,"rules":[]}`): changing SATELLITE_TILE_URL changes cacheFingerprint, not /meta ETag.
    const extConfig = JSON.stringify({ extendPresets: true, rules: [] });
    const extA: TilesEnv = { ...presetA, SATELLITE_CONFIG: extConfig };
    const extB: TilesEnv = { ...presetB, SATELLITE_CONFIG: extConfig };
    const catExtA = resolveCatalog(extA);
    const catExtB = resolveCatalog(extB);
    expect(catExtA.ok && catExtB.ok && catExtA.catalog?.cacheFingerprint !== catExtB.catalog?.cacheFingerprint).toBe(true);
    expect(catExtA.ok && catExtB.ok && catExtA.catalog?.publicFingerprint === catExtB.catalog?.publicFingerprint).toBe(true);

    const e1 = await fetchTile('/v1/satellite/base/4/2/4', extA);
    expect(e1.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(e1.bytes).toEqual(BYTES_A);
    expect(calls.get('a')).toBe(2);

    const e2 = await fetchTile('/v1/satellite/base/4/2/4', extB);
    expect(e2.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(e2.bytes).toEqual(BYTES_B);
    expect(calls.get('b')).toBe(2);

    const e3 = await fetchTile('/v1/satellite/base/4/2/4', extB);
    expect(e3.res.headers.get('x-av-tile-cache')).toBe('hit');
    expect(e3.bytes).toEqual(BYTES_B);
    expect(calls.get('b')).toBe(2);

    const e4 = await fetchTile('/v1/satellite/base/4/2/4', extA);
    expect(e4.res.headers.get('x-av-tile-cache')).toBe('hit');
    expect(e4.bytes).toEqual(BYTES_A);
    expect(calls.get('a')).toBe(2);

    // 3. Explicit replacement (`extendPresets` omitted): same rule id & attribution, different URLs; unrelated env vars don't rotate cache.
    const replA: TilesEnv = {
      ...baseHeadersEnv,
      SATELLITE_CONFIG: JSON.stringify({ rules: [{ id: 'sat', url: 'https://a.example/{z}/{x}/{y}.webp', attribution: 'Sat' }] })
    };
    const replB: TilesEnv = {
      ...baseHeadersEnv,
      SATELLITE_CONFIG: JSON.stringify({ rules: [{ id: 'sat', url: 'https://b.example/{z}/{x}/{y}.webp', attribution: 'Sat' }] })
    };
    const replAUnrelated: TilesEnv = {
      ...replA,
      AV_DEPLOYMENT_ID: 'deploy-99',
      SATELLITE_TILE_URL: 'https://unused.example/{z}/{x}/{y}.webp'
    };
    const catReplA = resolveCatalog(replA);
    const catReplAUnrelated = resolveCatalog(replAUnrelated);
    expect(catReplA.ok && catReplAUnrelated.ok &&
      catReplA.catalog?.cacheFingerprint === catReplAUnrelated.catalog?.cacheFingerprint).toBe(true);

    const r1 = await fetchTile('/v1/satellite/base/4/2/5', replA);
    expect(r1.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(r1.bytes).toEqual(BYTES_A);
    expect(calls.get('a')).toBe(3);

    const r2 = await fetchTile('/v1/satellite/base/4/2/5', replB);
    expect(r2.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(r2.bytes).toEqual(BYTES_B);
    expect(calls.get('b')).toBe(3);

    const r3 = await fetchTile('/v1/satellite/base/4/2/5', replB);
    expect(r3.res.headers.get('x-av-tile-cache')).toBe('hit');
    expect(r3.bytes).toEqual(BYTES_B);
    expect(calls.get('b')).toBe(3);

    const r4 = await fetchTile('/v1/satellite/base/4/2/5', replAUnrelated);
    expect(r4.res.headers.get('x-av-tile-cache')).toBe('hit');
    expect(r4.bytes).toEqual(BYTES_A);
    expect(calls.get('a')).toBe(3);

    // 4. Seasonal quarter/year isolation + changed inherited SATELLITE_SEASONAL_URL under extendPresets.
    const seasA: TilesEnv = {
      ...extA,
      SATELLITE_SEASONAL_URL: 'https://seasonal-a.example/{season}/{year}/{z}/{x}/{y}.webp',
      CDSE_WMTS_INSTANCE_ID: '11111111-1111-1111-1111-111111111111'
    };
    const seasAOtherUnusedCdse: TilesEnv = {
      ...seasA,
      CDSE_WMTS_INSTANCE_ID: '22222222-2222-2222-2222-222222222222'
    };
    // Unused CDSE_WMTS_INSTANCE_ID (shadowed by SATELLITE_SEASONAL_URL) must not rotate cacheFingerprint.
    const catSeasA = resolveCatalog(seasA);
    const catSeasAOther = resolveCatalog(seasAOtherUnusedCdse);
    expect(catSeasA.ok && catSeasAOther.ok &&
      catSeasA.catalog?.cacheFingerprint === catSeasAOther.catalog?.cacheFingerprint).toBe(true);

    const seasB: TilesEnv = { ...extA, SATELLITE_SEASONAL_URL: 'https://seasonal-b.example/{season}/{year}/{z}/{x}/{y}.webp' };
    const sq1 = await fetchTile('/v1/satellite/q1/6/32/21', seasA);
    expect(sq1.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(sq1.bytes).toEqual(BYTES_Q1_2026);
    expect(calls.get('sa-q1-2026')).toBe(1);

    const sq2 = await fetchTile('/v1/satellite/q2/6/32/21', seasA);
    expect(sq2.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(sq2.bytes).toEqual(BYTES_Q2_2026);
    expect(calls.get('sa-q2-2026')).toBe(1);

    // Advance into 2027-05 so completed Q1 switches from 2026 to 2027.
    nowMs = Date.parse('2027-05-01T12:00:00Z');
    const sq1NextYearA = await fetchTile('/v1/satellite/q1/6/32/21', seasA);
    expect(sq1NextYearA.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(sq1NextYearA.bytes).toEqual(BYTES_Q1_2027_A);
    expect(calls.get('sa-q1-2027')).toBe(1);

    const sq1NextYearB = await fetchTile('/v1/satellite/q1/6/32/21', seasB);
    expect(sq1NextYearB.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(sq1NextYearB.bytes).toEqual(BYTES_Q1_2027_B);
    expect(calls.get('sb-q1-2027')).toBe(1);

    const sq1NextYearBHit = await fetchTile('/v1/satellite/q1/6/32/21', seasB);
    expect(sq1NextYearBHit.res.headers.get('x-av-tile-cache')).toBe('hit');
    expect(sq1NextYearBHit.bytes).toEqual(BYTES_Q1_2027_B);
    expect(calls.get('sb-q1-2027')).toBe(1);

    const sq1NextYearRollback = await fetchTile('/v1/satellite/q1/6/32/21', seasA);
    expect(sq1NextYearRollback.res.headers.get('x-av-tile-cache')).toBe('hit');
    expect(sq1NextYearRollback.bytes).toEqual(BYTES_Q1_2027_A);
    expect(calls.get('sa-q1-2027')).toBe(1);

    // 5. CDSE selection when used under extendPresets: A -> B misses, B hits, rollback to A hits.
    const cdseA: TilesEnv = { ...extA, CDSE_WMTS_INSTANCE_ID: '11111111-1111-1111-1111-111111111111' };
    const cdseB: TilesEnv = { ...extA, CDSE_WMTS_INSTANCE_ID: '22222222-2222-2222-2222-222222222222' };
    const c1 = await fetchTile('/v1/satellite/q1/6/32/22', cdseA);
    expect(c1.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(c1.bytes).toEqual(BYTES_CDSE_A);
    expect(calls.get('cdse-a')).toBe(1);

    const c2 = await fetchTile('/v1/satellite/q1/6/32/22', cdseB);
    expect(c2.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(c2.bytes).toEqual(BYTES_CDSE_B);
    expect(calls.get('cdse-b')).toBe(1);

    const c3 = await fetchTile('/v1/satellite/q1/6/32/22', cdseB);
    expect(c3.res.headers.get('x-av-tile-cache')).toBe('hit');
    expect(c3.bytes).toEqual(BYTES_CDSE_B);
    expect(calls.get('cdse-b')).toBe(1);

    const c4 = await fetchTile('/v1/satellite/q1/6/32/22', cdseA);
    expect(c4.res.headers.get('x-av-tile-cache')).toBe('hit');
    expect(c4.bytes).toEqual(BYTES_CDSE_A);
    expect(calls.get('cdse-a')).toBe(1);

    // 6. Trimmed whitespace across all 6 routing env vars (padded values hit cache; whitespace-only acts as unset).
    const trimmedClean: TilesEnv = {
      ...baseHeadersEnv,
      SATELLITE_TILE_URL: 'https://a.example/{z}/{x}/{y}.webp',
      SATELLITE_SEASONAL_URL: 'https://seasonal-a.example/{season}/{year}/{z}/{x}/{y}.webp'
    };
    const trimmedPadded: TilesEnv = {
      ...baseHeadersEnv,
      SATELLITE_TILE_URL: '  https://a.example/{z}/{x}/{y}.webp\n',
      SATELLITE_SEASONAL_URL: '\thttps://seasonal-a.example/{season}/{year}/{z}/{x}/{y}.webp  ',
      CDSE_WMTS_INSTANCE_ID: '   ',
      LINZ_API_KEY: '   ',
      MAPBOX_ACCESS_TOKEN: '   ',
      MAPTILER_API_KEY: '   '
    };
    const tClean = await fetchTile('/v1/satellite/base/4/2/6', trimmedClean);
    expect(tClean.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(tClean.bytes).toEqual(BYTES_A);
    const aCallsBeforePad = calls.get('a') ?? 0;
    const tPad = await fetchTile('/v1/satellite/base/4/2/6', trimmedPadded);
    expect(tPad.res.headers.get('x-av-tile-cache')).toBe('hit');
    expect(tPad.bytes).toEqual(BYTES_A);
    expect(calls.get('a')).toBe(aCallsBeforePad);

    // Whitespace-only LINZ/CDSE/SATELLITE_TILE_URL/MAPBOX/SATELLITE_SEASONAL_URL leave MapTiler 512px preset clean, and padded Mapbox/MapTiler/CDSE/LINZ match clean configs.
    const mtClean = resolveCatalog({ MAPTILER_API_KEY: 'dummy-mt' });
    const mtWhitespace = resolveCatalog({
      MAPTILER_API_KEY: '  dummy-mt\n',
      MAPBOX_ACCESS_TOKEN: '   ',
      LINZ_API_KEY: '   ',
      SATELLITE_TILE_URL: '   ',
      SATELLITE_SEASONAL_URL: '   ',
      CDSE_WMTS_INSTANCE_ID: '   '
    });
    expect(mtClean.ok && mtWhitespace.ok).toBe(true);
    expect(mtWhitespace.ok && mtWhitespace.catalog?.tileSize).toBe(512);
    expect(mtWhitespace.ok && mtWhitespace.catalog?.sources.map(s => s.id)).toEqual(['maptiler']);
    expect(mtClean.ok && mtWhitespace.ok && mtClean.catalog?.cacheFingerprint === mtWhitespace.catalog?.cacheFingerprint).toBe(true);

    const mbCdseClean = resolveCatalog({
      MAPBOX_ACCESS_TOKEN: 'dummy-mb',
      CDSE_WMTS_INSTANCE_ID: '11111111-1111-1111-1111-111111111111',
      LINZ_API_KEY: 'd01kda03s800123456789abcdef'
    });
    const mbCdsePadded = resolveCatalog({
      MAPBOX_ACCESS_TOKEN: '  dummy-mb\n',
      CDSE_WMTS_INSTANCE_ID: '  11111111-1111-1111-1111-111111111111\t',
      LINZ_API_KEY: '  D01KDA03S800123456789ABCDEF\n'
    });
    expect(mbCdseClean.ok && mbCdsePadded.ok && mbCdseClean.catalog?.cacheFingerprint === mbCdsePadded.catalog?.cacheFingerprint).toBe(true);

    // 7. Custom keyEnv (SECRET_ENV_RE) binding invalidates memoization & cache on rotation, hits on trimmed value, and rolls back cleanly.
    const keyEnvConfig = JSON.stringify({
      rules: [{ id: 'custom-auth', url: 'https://auth.example/{z}/{x}/{y}.webp?k={key}', attribution: 'Auth', keyEnv: 'CUSTOM_TILE_API_KEY' }]
    });
    const keyEnvA = { ...baseHeadersEnv, SATELLITE_CONFIG: keyEnvConfig, CUSTOM_TILE_API_KEY: 'dummy-key-a' } as TilesEnv;
    const keyEnvB = { ...baseHeadersEnv, SATELLITE_CONFIG: keyEnvConfig, CUSTOM_TILE_API_KEY: 'dummy-key-b' } as TilesEnv;
    const keyEnvBPadded = { ...baseHeadersEnv, SATELLITE_CONFIG: keyEnvConfig, CUSTOM_TILE_API_KEY: '  dummy-key-b\n' } as TilesEnv;

    const k1 = await fetchTile('/v1/satellite/base/4/2/7', keyEnvA);
    expect(k1.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(k1.bytes).toEqual(BYTES_KEY_A);
    expect(calls.get('key-a')).toBe(1);

    const k2 = await fetchTile('/v1/satellite/base/4/2/7', keyEnvB);
    expect(k2.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(k2.bytes).toEqual(BYTES_KEY_B);
    expect(calls.get('key-b')).toBe(1);

    const k3 = await fetchTile('/v1/satellite/base/4/2/7', keyEnvBPadded);
    expect(k3.res.headers.get('x-av-tile-cache')).toBe('hit');
    expect(k3.bytes).toEqual(BYTES_KEY_B);
    expect(calls.get('key-b')).toBe(1);

    const k4 = await fetchTile('/v1/satellite/base/4/2/7', keyEnvA);
    expect(k4.res.headers.get('x-av-tile-cache')).toBe('hit');
    expect(k4.bytes).toEqual(BYTES_KEY_A);
    expect(calls.get('key-a')).toBe(1);

    // 8. Custom rule explicitly bound via keyEnv: "LINZ_API_KEY" with two distinct non-ULID secrets must not collide in memoKey or cache.
    const linzKeyEnvConfig = JSON.stringify({
      rules: [{ id: 'custom-linz-auth', url: 'https://auth.example/{z}/{x}/{y}.webp?k={key}', attribution: 'LINZ Custom', keyEnv: 'LINZ_API_KEY' }]
    });
    const linzHexEnvA: TilesEnv = {
      ...baseHeadersEnv,
      SATELLITE_CONFIG: linzKeyEnvConfig,
      LINZ_API_KEY: '0123456789abcdef0123456789abcdef'
    };
    const linzHexEnvB: TilesEnv = {
      ...baseHeadersEnv,
      SATELLITE_CONFIG: linzKeyEnvConfig,
      LINZ_API_KEY: 'fedcba9876543210fedcba9876543210'
    };
    const catLinzHexA = resolveCatalog(linzHexEnvA);
    const catLinzHexB = resolveCatalog(linzHexEnvB);
    expect(catLinzHexA.ok && catLinzHexB.ok &&
      catLinzHexA.catalog?.cacheFingerprint !== catLinzHexB.catalog?.cacheFingerprint).toBe(true);

    const lh1 = await fetchTile('/v1/satellite/base/4/2/8', linzHexEnvA);
    expect(lh1.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(lh1.bytes).toEqual(BYTES_LINZ_HEX_A);
    expect(calls.get('linz-hex-a')).toBe(1);

    const lh2 = await fetchTile('/v1/satellite/base/4/2/8', linzHexEnvB);
    expect(lh2.res.headers.get('x-av-tile-cache')).toBe('miss');
    expect(lh2.bytes).toEqual(BYTES_LINZ_HEX_B);
    expect(calls.get('linz-hex-b')).toBe(1);

    const lh3 = await fetchTile('/v1/satellite/base/4/2/8', { ...linzHexEnvB, LINZ_API_KEY: '  fedcba9876543210fedcba9876543210\n' });
    expect(lh3.res.headers.get('x-av-tile-cache')).toBe('hit');
    expect(lh3.bytes).toEqual(BYTES_LINZ_HEX_B);
    expect(calls.get('linz-hex-b')).toBe(1);

    const lh4 = await fetchTile('/v1/satellite/base/4/2/8', linzHexEnvA);
    expect(lh4.res.headers.get('x-av-tile-cache')).toBe('hit');
    expect(lh4.bytes).toEqual(BYTES_LINZ_HEX_A);
    expect(calls.get('linz-hex-a')).toBe(1);
  });

  it('prevents false 304s across providers sharing an upstream ETag, isolates cooldowns across source replacements, and leaks zero private inputs', async () => {
    const BYTES_A = new Uint8Array([82, 73, 70, 70, 11, 0, 0, 0, 87, 69, 66, 80, 11]);
    const BYTES_B = new Uint8Array([82, 73, 70, 70, 22, 0, 0, 0, 87, 69, 66, 80, 22]);
    const BYTES_SEAS_B = new Uint8Array([82, 73, 70, 70, 33, 0, 0, 0, 87, 69, 66, 80, 33]);
    const SHARED_UPSTREAM_ETAG = '"shared-provider-etag"';

    let callsA = 0;
    let callsB = 0;
    let callsSeasA = 0;
    let callsSeasB = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('https://private-a.example/')) {
        callsA += 1;
        return new Response(BYTES_A, { status: 200, headers: { 'content-type': 'image/webp', etag: SHARED_UPSTREAM_ETAG } });
      }
      if (url.startsWith('https://private-b.example/')) {
        callsB += 1;
        return new Response(BYTES_B, { status: 200, headers: { 'content-type': 'image/webp', etag: SHARED_UPSTREAM_ETAG } });
      }
      if (url.startsWith('https://seasonal-cool-a.example/')) {
        callsSeasA += 1;
        return new Response('rate limited', { status: 429 });
      }
      if (url.startsWith('https://seasonal-cool-b.example/')) {
        callsSeasB += 1;
        return new Response(BYTES_SEAS_B, { status: 200, headers: { 'content-type': 'image/webp', etag: SHARED_UPSTREAM_ETAG } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const cache = memoryCache();
    const nowMs = Date.parse('2026-10-15T12:00:00Z');
    const worker = createTilesWorker({ fetchImpl, cache, now: () => nowMs });
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };
    const extConfig = JSON.stringify({ extendPresets: true, rules: [] });

    const envA: TilesEnv = {
      AV_ALLOWED_ORIGINS: 'https://www.windmark.app',
      AV_REGIONAL_ORTHO: 'off',
      SATELLITE_CONFIG: extConfig,
      SATELLITE_TILE_URL: 'https://private-a.example/secret-path/{z}/{x}/{y}.webp?k={key}',
      SATELLITE_API_KEY: 'dummy-super-secret-val'
    };
    const envB: TilesEnv = {
      ...envA,
      SATELLITE_TILE_URL: 'https://private-b.example/secret-path/{z}/{x}/{y}.webp?k={key}'
    };

    // 1. Provider A miss produces representation-specific public ETag (not raw upstream ETag).
    const resA = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/base/5/10/11', {
      headers: { origin: 'https://www.windmark.app' }
    }), envA, ctx);
    await Promise.all(pending.splice(0));
    expect(resA.status).toBe(200);
    expect(new Uint8Array(await resA.arrayBuffer())).toEqual(BYTES_A);
    const etagA = resA.headers.get('etag');
    expect(etagA).toBeTruthy();
    expect(etagA).not.toBe(SHARED_UPSTREAM_ETAG);
    expect(callsA).toBe(1);

    // 2. Conditional request to Provider B carrying A's public validator returns B's bytes (200), not a false 304.
    const resB = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/base/5/10/11', {
      headers: { origin: 'https://www.windmark.app', 'if-none-match': etagA! }
    }), envB, ctx);
    await Promise.all(pending.splice(0));
    expect(resB.status).toBe(200);
    expect(resB.headers.get('x-av-tile-cache')).toBe('miss');
    expect(new Uint8Array(await resB.arrayBuffer())).toEqual(BYTES_B);
    const etagB = resB.headers.get('etag');
    expect(etagB).toBeTruthy();
    expect(etagB).not.toBe(etagA);
    expect(etagB).not.toBe(SHARED_UPSTREAM_ETAG);
    expect(callsB).toBe(1);

    // Raw upstream ETag is never accepted as a matching validator.
    const rawUpstreamCheck = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/base/5/10/11', {
      headers: { origin: 'https://www.windmark.app', 'if-none-match': SHARED_UPSTREAM_ETAG }
    }), envB, ctx);
    expect(rawUpstreamCheck.status).toBe(200);
    expect(rawUpstreamCheck.headers.get('x-av-tile-cache')).toBe('hit');
    expect(callsB).toBe(1);

    // 3. Equivalent weak validator for B returns 304 on hit and on miss (cache off).
    const hitWeak304 = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/base/5/10/11', {
      headers: { origin: 'https://www.windmark.app', 'if-none-match': `W/${etagB}` }
    }), envB, ctx);
    expect(hitWeak304.status).toBe(304);
    expect(hitWeak304.headers.get('x-av-tile-cache')).toBe('hit');
    expect(callsB).toBe(1);

    const missWeak304 = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/base/5/10/11', {
      headers: { origin: 'https://www.windmark.app', 'if-none-match': `W/${etagB}` }
    }), { ...envB, AV_TILE_CACHE: 'off' }, ctx);
    expect(missWeak304.status).toBe(304);
    expect(missWeak304.headers.get('x-av-tile-cache')).toBe('miss');
    expect(callsB).toBe(2);

    // 4. A cooled seasonal source (429) must not silence its replacement URL under extendPresets.
    const coolEnvA: TilesEnv = { ...envA, SATELLITE_SEASONAL_URL: 'https://seasonal-cool-a.example/{season}/{z}/{x}/{y}.webp' };
    const coolEnvB: TilesEnv = { ...envA, SATELLITE_SEASONAL_URL: 'https://seasonal-cool-b.example/{season}/{z}/{x}/{y}.webp' };

    const cooled1 = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/q1/6/32/20', {
      headers: { origin: 'https://www.windmark.app' }
    }), coolEnvA, ctx);
    expect(cooled1.status).toBe(200);
    expect(cooled1.headers.get('x-av-tile-source')).toBe('custom');
    expect(cooled1.headers.get('x-av-tile-degraded')).toBe('1');
    expect(callsSeasA).toBe(1);

    const cooled2 = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/q1/6/32/21', {
      headers: { origin: 'https://www.windmark.app' }
    }), coolEnvA, ctx);
    expect(cooled2.status).toBe(200);
    expect(cooled2.headers.get('x-av-tile-degraded')).toBe('1');
    expect(callsSeasA).toBe(1); // Still cooling down for A.

    const replacement = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/q1/6/32/21', {
      headers: { origin: 'https://www.windmark.app' }
    }), coolEnvB, ctx);
    await Promise.all(pending.splice(0));
    expect(replacement.status).toBe(200);
    expect(replacement.headers.get('x-av-tile-source')).toBe('custom-seasonal');
    expect(replacement.headers.get('x-av-tile-degraded')).toBeNull();
    expect(new Uint8Array(await replacement.arrayBuffer())).toEqual(BYTES_SEAS_B);
    expect(callsSeasB).toBe(1);

    // 5. Public /v1/satellite/meta revalidation stays independent of private inputs, and no response/header leaks URLs, secrets, bindings, or cacheFingerprint.
    const secretBindingEnv = {
      ...envA,
      SATELLITE_CONFIG: JSON.stringify({
        extendPresets: true,
        rules: [{ id: 'extra', url: 'https://private-a.example/extra/{z}/{x}/{y}.webp?k={key}', attribution: 'Extra', keyEnv: 'CUSTOM_SECRET_TOKEN', bounds: [[0, 0, 1, 1]] }]
      }),
      CUSTOM_SECRET_TOKEN: 'dummy-custom-binding-secret'
    } as TilesEnv;
    const catMetaA = resolveCatalog(envA);
    const catMetaB = resolveCatalog(envB);
    const catSecret = resolveCatalog(secretBindingEnv);
    expect(catMetaA.ok && catMetaB.ok && catSecret.ok).toBe(true);

    const metaA = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/meta', {
      headers: { origin: 'https://www.windmark.app' }
    }), envA);
    const metaAEtag = metaA.headers.get('etag');
    expect(metaA.status).toBe(200);
    expect(metaAEtag).toBeTruthy();

    // Changing only private SATELLITE_TILE_URL keeps /meta ETag unchanged and revalidates with 304.
    const metaB304 = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/meta', {
      headers: { origin: 'https://www.windmark.app', 'if-none-match': `W/${metaAEtag}` }
    }), envB);
    expect(metaB304.status).toBe(304);

    // Changing public attribution updates /meta ETag and returns 200.
    const metaChanged = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/meta', {
      headers: { origin: 'https://www.windmark.app', 'if-none-match': metaAEtag! }
    }), { ...envB, SATELLITE_ATTRIBUTION: 'Updated Attribution' });
    expect(metaChanged.status).toBe(200);
    expect(metaChanged.headers.get('etag')).not.toBe(metaAEtag);

    const metaSecret = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/meta', {
      headers: { origin: 'https://www.windmark.app' }
    }), secretBindingEnv);
    const healthSecret = await worker.fetch(new Request('https://tiles.windmark.app/healthz'), secretBindingEnv);
    const serialized = [
      await metaSecret.text(),
      await healthSecret.text(),
      ...[...metaSecret.headers.entries(), ...healthSecret.headers.entries(), ...resA.headers.entries(), ...resB.headers.entries()].map(([k, v]) => `${k}:${v}`)
    ].join('\n');

    for (const forbidden of [
      'private-a.example',
      'private-b.example',
      'secret-path',
      'dummy-super-secret-val',
      'CUSTOM_SECRET_TOKEN',
      'dummy-custom-binding-secret',
      catMetaA.ok ? catMetaA.catalog!.cacheFingerprint : '',
      catMetaB.ok ? catMetaB.catalog!.cacheFingerprint : '',
      catSecret.ok ? catSecret.catalog!.cacheFingerprint : ''
    ]) {
      expect(forbidden).toBeTruthy();
      expect(serialized).not.toContain(forbidden);
    }
  });
});
