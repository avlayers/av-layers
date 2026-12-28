import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { encodeXcTile } from '@av/contracts/xc-file';
import type { ForecastRequestSpec, PinnedBuild } from './index.ts';
import { fetchRouteEstimate, fetchXcTile } from './client-xc.ts';

const NOW = Date.parse('2026-12-27T12:00:00.000Z');
const mockBuild = {
  manifest: {
    model: 'gfs',
    buildId: '20261227T060000Z-00000000-0000-0000-0000-000000000001',
    expiresAt: '2026-12-28T06:00:00.000Z'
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
  });
});
