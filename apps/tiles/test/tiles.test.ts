import { describe, expect, it, vi } from 'vitest';
import { bboxesIntersect, completedSeasonYear, tileToGeoBBox, validateUpstreamUrl } from '../src/catalog';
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

    // Warm hit + weak ETag 304 revalidation across second allowed origin.
    const hit304 = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/3/4/5', {
      headers: { origin: 'https://windy-av-preview.pages.dev', 'cf-connecting-ip': '2001:db8:abcd:12::99', 'if-none-match': '"tile-v1"' }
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

  it('routes New Zealand tiles to cloud-free LINZ Aerial and cascades weak-ETag offshore empty tiles to global base', async () => {
    const wanaka = latLonToTile(-44.695, 169.135, 14);
    const offshore = latLonToTile(-36.0, 167.0, 14);
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('basemaps.linz.govt.nz') && url.includes(`/${offshore.z}/${offshore.x}/${offshore.y}.webp`)) {
        return new Response(new Uint8Array(204), {
          status: 200,
          headers: { 'content-type': 'image/webp', etag: 'W/"HN2F15LHPwQz47oodeENHj4QFvEUrg6zTCsJfLwNNuCF"' }
        });
      }
      return new Response(WEBP_STUB, { status: 200, headers: { 'content-type': 'image/webp', etag: '"ok"' } });
    });
    const worker = createTilesWorker({ fetchImpl, cache: null });
    const env: TilesEnv = { AV_LOCAL_DEVELOPMENT: 'true' };

    const nzHit = await worker.fetch(new Request(`http://localhost:5173/v1/satellite/${wanaka.z}/${wanaka.x}/${wanaka.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env);
    expect(nzHit.status).toBe(200);
    expect(nzHit.headers.get('x-av-tile-source')).toBe('linz-nz');

    const offshoreHit = await worker.fetch(new Request(`http://localhost:5173/v1/satellite/${offshore.z}/${offshore.x}/${offshore.y}`, {
      headers: { origin: 'http://localhost:5173' }
    }), env);
    expect(offshoreHit.status).toBe(200);
    expect(offshoreHit.headers.get('x-av-tile-source')).toBe('local-world-imagery');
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
        await registerGate;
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

  it('coalesces concurrent misses when leader disconnects, enforces maxTileBytes & maxTotalWaiters, and serves /meta without secrets', async () => {
    const cache = memoryCache();
    let releaseUpstream!: (res: Response) => void;
    const upstreamGate = new Promise<Response>(resolve => { releaseUpstream = resolve; });
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/3/4/5')) return upstreamGate;
      if (url.includes('/3/4/6')) return new Response(new Uint8Array(2048), { status: 200, headers: { 'content-type': 'image/webp' } });
      return new Promise<Response>(() => {});
    });

    const worker = createTilesWorker({ fetchImpl, cache, maxTileBytes: 1024, maxInflightMisses: 4, maxTotalWaiters: 2 });
    const env: TilesEnv = {
      AV_ALLOWED_ORIGINS: 'https://www.windmark.app',
      MAPTILER_API_KEY: 'super-secret-mt-key',
      LINZ_API_KEY: 'super-secret-linz-key',
      CDSE_WMTS_INSTANCE_ID: '12345678-1234-1234-1234-123456789abc'
    };
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };

    const abort1 = new AbortController();
    const req1 = worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/3/4/5', { headers: { origin: 'https://www.windmark.app' }, signal: abort1.signal }), env, ctx);
    const req2 = worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/3/4/5', { headers: { origin: 'https://www.windmark.app' } }), env, ctx);
    // 3rd simultaneous waiter exceeds maxTotalWaiters (2) -> 503 tile-busy!
    const req3Busy = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/3/4/5', { headers: { origin: 'https://www.windmark.app' } }), env, ctx);
    expect(req3Busy.status).toBe(503);

    abort1.abort();
    await expect(req1).rejects.toThrow();
    releaseUpstream(new Response(WEBP_STUB, { status: 200, headers: { 'content-type': 'image/webp', etag: '"v1"' } }));
    const res2 = await req2;
    await Promise.all(pending);
    expect(res2.status).toBe(200);
    expect(cache.map.size).toBe(1);

    const tooLarge = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/3/4/6', { headers: { origin: 'https://www.windmark.app' } }), env, ctx);
    expect(tooLarge.status).toBe(502);

    const meta = await worker.fetch(new Request('https://tiles.windmark.app/v1/satellite/meta', { headers: { origin: 'https://www.windmark.app' } }), env);
    const metaText = await meta.text();
    expect(metaText).not.toContain('super-secret');
    expect(metaText).not.toContain('12345678-1234');
    expect(JSON.parse(metaText)).toMatchObject({ seasons: true, seasonalMaxZoom: 14, maxZoom: 20 });
  });
});
