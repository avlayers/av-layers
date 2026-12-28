import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { cleanOriginName } from '@av/contracts/xc-route';
import { encodeXcTile } from '@av/contracts/xc-file';
import { createForecastRequestScheduler, type ForecastRequestSpec, type PinnedBuild } from './index.ts';
import { fetchRouteEstimate, fetchXcTile, routeEstimateQuery, validateXcTile } from './client-xc.ts';

const NOW = Date.parse('2026-12-27T12:00:00.000Z');
const mockBuild = {
  manifest: {
    model: 'gfs',
    buildId: '20261227T060000Z-00000000-0000-0000-0000-000000000001',
    expiresAt: '2026-12-28T06:00:00.000Z',
    frames: [{ id: 'f006', validTime: '2026-12-27T12:00:00.000Z' }]
  },
  expiresAtMs: Date.parse('2026-12-28T06:00:00.000Z')
} as unknown as PinnedBuild;

describe('@av/client/xc', () => {
  it('retries transient 503 responses once and forwards polar + scheduler spec', async () => {
    const specs: ForecastRequestSpec[] = [];
    let calls = 0;
    const body = JSON.stringify({
      version: 1,
      model: mockBuild.manifest.model,
      buildId: mockBuild.manifest.buildId,
      origin: { lat: -30.65, lon: 24.01, name: 'De Aar', groundM: 1280 },
      localSolarDate: '2026-12-27',
      polar: 'hang-glider',
      trimSpeedKmh: 50,
      summary: {
        maxOpenKm: 240, maxFaiTriangleKm: 200, maxFlatTriangleKm: 210, maxOutAndReturnKm: 165,
        recommendedMode: 'fai', bestStartFrame: 'f006', bestBearingDeg: 90, unflyableReason: null
      },
      routes: []
    });

    const res = await fetchRouteEstimate({
      baseUrl: 'https://api.windmark.test/',
      now: () => NOW,
      request: spec => {
        specs.push(spec);
        calls++;
        const reply = calls === 1
          ? new Response(JSON.stringify({ title: 'temporarily-unavailable' }), { status: 503, headers: { 'retry-after': '0' } })
          : new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
        return {
          response: Promise.resolve(reply),
          settled: Promise.resolve(),
          promote: vi.fn(),
          cancel: vi.fn()
        };
      }
    }, mockBuild, { lat: -30.65, lon: 24.01, polar: 'hang-glider', speed: 42, priority: 'foreground' });

    expect(calls).toBe(2);
    expect(specs[0]!.init?.cache).toBe('no-store');
    expect(new URL(specs[0]!.url).search.slice(1)).toBe(routeEstimateQuery({ lat: -30.65, lon: 24.01, polar: 'hang-glider', speed: 42 }));
    expect(specs[0]!.priority).toBe('foreground');
    expect(specs[0]!.url).toContain('polar=hang-glider');
    expect(res.polar).toBe('hang-glider');
  });

  it('decodes verified XC overview tiles and rejects mismatched tile addresses', async () => {
    const tileBytes = deflateRawSync(encodeXcTile({
      model: mockBuild.manifest.model,
      buildId: mockBuild.manifest.buildId,
      z: 0, x: 0, y: 0,
      columns: 2, rows: 2,
      bounds: [-180, -60, 180, 70],
      polars: ['pg-club', 'pg-sport', 'pg-comp', 'hang-glider'],
      frames: ['f006'],
      activeFrames: [0],
      cellFlags: new Uint8Array([3, 3, 3, 3]),
      frameFlags: new Uint8Array([2, 2, 2, 2]),
      openCodes: [new Uint8Array(4), new Uint8Array(4), new Uint8Array(4), new Uint8Array(4)],
      closedCodes: [new Uint8Array(4), new Uint8Array(4), new Uint8Array(4), new Uint8Array(4)]
    }));

    const tile = await fetchXcTile({
      baseUrl: 'https://api.windmark.test',
      now: () => NOW,
      fetchImpl: async () => new Response(tileBytes.slice(), { status: 200 })
    }, mockBuild, { z: 0, x: 0, y: 0 });
    expect(tile.columns).toBe(2);

    await expect(fetchXcTile({
      baseUrl: 'https://api.windmark.test',
      now: () => NOW,
      fetchImpl: async () => new Response(tileBytes.slice(), { status: 200 })
    }, mockBuild, { z: 5, x: 1, y: 1 })).rejects.toThrow(/address/);

    // validateXcTile checks tile.frames against renderedFrames(manifest)
    expect(() => validateXcTile({ ...tile, frames: ['f007'] }, mockBuild.manifest, { z: 0, x: 0, y: 0 })).toThrow(/address/);
    const withOutlook = {
      ...mockBuild.manifest,
      frames: [
        { id: 'f006', validTime: '2026-12-27T12:00:00.000Z', intervalStart: '2026-12-27T11:00:00.000Z', intervalEnd: '2026-12-27T12:00:00.000Z' },
        { id: 'f009', validTime: '2026-12-27T15:00:00.000Z', intervalStart: '2026-12-27T14:00:00.000Z', intervalEnd: '2026-12-27T15:00:00.000Z' }
      ],
      mapFrameCount: 1
    };
    expect(validateXcTile(tile, withOutlook, { z: 0, x: 0, y: 0 })).toBe(tile);
  });

  it('maps 404 x-av-miss to ApiError(device-miss) and skips retries on device builds or offline', async () => {
    const missFetch = vi.fn(async () => new Response(JSON.stringify({ title: 'unknown-resource' }), {
      status: 404,
      headers: { 'x-av-miss': '1' }
    }));
    await expect(fetchXcTile({
      baseUrl: 'https://api.windmark.test',
      now: () => NOW,
      fetchImpl: missFetch
    }, mockBuild, { z: 0, x: 0, y: 0 })).rejects.toMatchObject({ status: 404, code: 'device-miss' });
    expect(missFetch).toHaveBeenCalledTimes(1);

    const dropFetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    const deviceBuild = { ...mockBuild, fromDevice: true } as PinnedBuild;
    await expect(fetchXcTile({
      baseUrl: 'https://api.windmark.test',
      now: () => NOW,
      fetchImpl: dropFetch
    }, deviceBuild, { z: 0, x: 0, y: 0 })).rejects.toThrow('Failed to fetch');
    expect(dropFetch).toHaveBeenCalledTimes(1);
  });
});

it.each([
  ['{"title":"slow"}', 'Rate limited', 'slow', 'Rate limited'],
  ['{"title":"slow"}', '', 'slow', 'slow'],
  ['{"detail":"Try later"}', '', 'http-429', 'Try later'],
  ['invalid', '', 'http-429', 'http-429'],
  [JSON.stringify({ title: 'oversized', detail: 'x'.repeat(65536) }), '', 'http-429', 'http-429']
])('keeps the terminal XC problem bounded and does not retry 429 (case %#)', async (body, statusText, code, message) => {
  for (const scheduled of [false, true]) {
    const fetchImpl = vi.fn(async () => new Response(body, { status: 429, statusText, headers: { 'Retry-After': '1' } }));
    const scheduler = scheduled ? createForecastRequestScheduler({ fetchImpl }) : undefined;
    const fallback = vi.fn<typeof fetch>().mockRejectedValue(new Error('Bypassed scheduler'));
    const pending = fetchRouteEstimate({
      baseUrl: 'https://test', fetchImpl: scheduler ? fallback : fetchImpl, request: scheduler?.request, now: () => NOW
    }, mockBuild, { lat: 1, lon: 2 });
    await expect(pending).rejects.toMatchObject({ status: 429, code, message, retryAfterMs: 0 });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fallback).not.toHaveBeenCalled();
    if (scheduler) {
      expect(scheduler.stats()).toEqual({ active: 0, queued: 0 });
      scheduler.dispose();
    }
  }
});

it('cancels the XC error stream on overflow without reading the rest', async () => {
  const cancel = vi.fn();
  const response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(65537)); },
    cancel
  }), { status: 400 });
  const result = fetchXcTile({ baseUrl: '', fetchImpl: async () => response, now: () => NOW }, mockBuild, { z: 0, x: 0, y: 0 });
  await expect(result).rejects.toMatchObject({ code: 'http-400' });
  expect(cancel).toHaveBeenCalledOnce();
});

it('keeps the first 64 Unicode code points of a launch label after removing control characters', () => {
  expect(cleanOriginName(' \t\u007f ')).toBeUndefined();
  expect(cleanOriginName('  A\u0001B  ')).toBe('AB');
  expect(cleanOriginName('🪂'.repeat(65))).toBe('🪂'.repeat(64));
});

it('stops reading an XC problem when the caller aborts', async () => {
  const ctrl = new AbortController();
  const cancel = vi.fn();
  const response = new Response(new ReadableStream({
    pull() { ctrl.abort(); },
    cancel
  }), { status: 400 });
  const result = fetchXcTile({ baseUrl: '', fetchImpl: async () => response, now: () => NOW }, mockBuild, { z: 0, x: 0, y: 0, signal: ctrl.signal });
  await expect(result).rejects.toMatchObject({ status: 400, code: 'http-400' });
  expect(cancel).toHaveBeenCalledOnce();
});

it('keeps the original XC deadline through the retry wait', async () => {
  const fetchImpl = vi.fn(async () => new Response(null, { status: 503, headers: { 'Retry-After': '3' } }));
  const pending = fetchRouteEstimate({
    baseUrl: 'https://test', fetchImpl, requestTimeoutMs: 20, now: () => NOW
  }, mockBuild, { lat: 1, lon: 2 });
  await expect(pending).rejects.toMatchObject({ name: 'TimeoutError' });
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it.each([11_950, 12_050])('returns a 503 at %i ms without starting another cold estimate', async elapsed => {
  let clock = NOW;
  const fetchImpl = vi.fn(async () => {
    clock += elapsed;
    return Response.json({ title: 'resource-limit' }, { status: 503, headers: { 'Retry-After': '1' } });
  });
  const result = fetchRouteEstimate({ baseUrl: '', fetchImpl, now: () => clock }, mockBuild, { lat: 1, lon: 2 });
  await expect(result).rejects.toMatchObject({ status: 503, code: 'resource-limit' });
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it('clears the XC deadline timer on completion and on caller abort', async () => {
  vi.useFakeTimers();
  try {
    const tileBytes = deflateRawSync(encodeXcTile({
      model: mockBuild.manifest.model,
      buildId: mockBuild.manifest.buildId,
      z: 0, x: 0, y: 0,
      columns: 2, rows: 2,
      bounds: [-180, -60, 180, 70],
      polars: ['pg-club', 'pg-sport', 'pg-comp', 'hang-glider'],
      frames: ['f006'],
      activeFrames: [0],
      cellFlags: new Uint8Array([3, 3, 3, 3]),
      frameFlags: new Uint8Array([2, 2, 2, 2]),
      openCodes: [new Uint8Array(4), new Uint8Array(4), new Uint8Array(4), new Uint8Array(4)],
      closedCodes: [new Uint8Array(4), new Uint8Array(4), new Uint8Array(4), new Uint8Array(4)]
    }));
    await fetchXcTile({
      baseUrl: 'https://api.windmark.test',
      now: () => NOW,
      fetchImpl: async () => new Response(tileBytes.slice(), { status: 200 })
    }, mockBuild, { z: 0, x: 0, y: 0 });
    expect(vi.getTimerCount()).toBe(0);

    const ctrl = new AbortController();
    const pending = fetchXcTile({
      baseUrl: 'https://api.windmark.test',
      now: () => NOW,
      fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      })
    }, mockBuild, { z: 0, x: 0, y: 0, signal: ctrl.signal });
    expect(vi.getTimerCount()).toBe(1);
    ctrl.abort(new DOMException('Cancelled', 'AbortError'));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
