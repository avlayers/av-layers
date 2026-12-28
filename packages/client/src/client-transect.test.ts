import { describe, expect, it, vi } from 'vitest';
import { ExpiredBuildError, InvalidApiResponseError, type PinnedBuild } from './index.ts';
import { fetchTransect } from './client-transect.ts';
import type { TransectResponse } from '@av/contracts/transect';

const NOW = Date.parse('2026-06-01T12:00:00Z');
const EXPIRES = '2026-06-02T00:00:00Z';

function buildFixture(withProfiles = true): PinnedBuild {
  return {
    expiresAtMs: Date.parse(EXPIRES),
    templates: {},
    manifest: {
      model: 'av-wrf',
      buildId: 'b1',
      cycle: '2026-06-01T12:00:00Z',
      createdAt: '2026-06-01T12:15:00Z',
      expiresAt: EXPIRES,
      frames: [{ id: 'h001', validTime: '2026-06-01T13:00:00Z', intervalStart: '2026-06-01T12:00:00Z', intervalEnd: '2026-06-01T13:00:00Z' }],
      surfaces: [{ kind: 'native', profiles: withProfiles ? { levelCount: 40, recordBytes: 568, groups: [] } : undefined }]
    } as unknown as PinnedBuild['manifest']
  };
}

function sampleResponse(overrides: Partial<TransectResponse> = {}): TransectResponse {
  return {
    version: 1,
    model: 'av-wrf',
    buildId: 'b1',
    cycle: '2026-06-01T12:00:00Z',
    createdAt: '2026-06-01T12:15:00Z',
    expiresAt: EXPIRES,
    frame: { id: 'h001', validTime: '2026-06-01T13:00:00Z', intervalStart: '2026-06-01T12:00:00Z', intervalEnd: '2026-06-01T13:00:00Z' },
    gridKm: 2.5,
    waveCapable: true,
    lengthM: 20_000,
    columns: [
      { distanceM: 0, lat: 46.0, lon: 7.8, bearingDeg: 90, status: 'valid', terrainM: 1200, z: [1500, 2500], theta: [300, 304], w: [1.5, 2.2], rh: [80, 95], uAlong: [10, 12], vCross: [0, 1] },
      { distanceM: 20_000, lat: 46.0, lon: 8.1, bearingDeg: 90, status: 'valid', terrainM: 900, z: [1500, 2500], theta: [301, 305], w: [-1.2, -1.8], rh: [60, 70], uAlong: [8, 11], vCross: [0, 1] }
    ],
    ...overrides
  };
}

describe('client transect reader', () => {
  it('fetches and validates a transect response', async () => {
    const build = buildFixture(true);

    const payload = sampleResponse();
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }));
    const result = await fetchTransect(
      { baseUrl: 'https://api.example.com/', fetchImpl, now: () => NOW },
      build,
      { points: [{ lat: 46.0, lon: 7.8 }, { lat: 46.0, lon: 8.1 }], frame: 'h001', columns: 2 }
    );
    expect(result).toEqual(payload);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const url = String(fetchImpl.mock.calls[0]![0]);
    expect(url).toContain('/v1/models/av-wrf/runs/b1/transect?');
    expect(url).toContain('frame=h001');
    expect(url).toContain('columns=2');
  });

  it('rejects expired builds, missing profiles, invalid bounds, HTTP errors, and schema mismatches', async () => {
    const build = buildFixture(true);
    const pts = [{ lat: 46.0, lon: 7.8 }, { lat: 46.0, lon: 8.1 }];

    await expect(fetchTransect({ baseUrl: 'https://api.example.com', now: () => Date.parse(EXPIRES) + 1 }, build, { points: pts, frame: 'h001' }))
      .rejects.toBeInstanceOf(ExpiredBuildError);
    await expect(fetchTransect({ baseUrl: 'https://api.example.com', now: () => NOW }, buildFixture(false), { points: pts, frame: 'h001' }))
      .rejects.toThrow('no native profiles');
    await expect(fetchTransect({ baseUrl: 'https://api.example.com', now: () => NOW }, build, { points: [pts[0]!], frame: 'h001' }))
      .rejects.toThrow('2–64');
    await expect(fetchTransect({ baseUrl: 'https://api.example.com', now: () => NOW }, build, { points: pts, frame: 'h001', columns: 65 }))
      .rejects.toThrow('2–64');
    await expect(fetchTransect({ baseUrl: 'https://api.example.com', now: () => NOW }, build, { points: pts, frame: 'h999' }))
      .rejects.toThrow('Unknown transect frame');

    const errFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ title: 'sample-limit', detail: 'Too many reads' }), { status: 429, headers: { 'Retry-After': '1' } }));
    await expect(fetchTransect({ baseUrl: 'https://api.example.com', fetchImpl: errFetch, now: () => NOW }, build, { points: pts, frame: 'h001', columns: 2 }))
      .rejects.toMatchObject({ status: 429, code: 'sample-limit', message: 'Too many reads', retryAfterMs: 0 });

    const badFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(sampleResponse({ buildId: 'other' })), { status: 200 }));
    await expect(fetchTransect({ baseUrl: 'https://api.example.com', fetchImpl: badFetch, now: () => NOW }, build, { points: pts, frame: 'h001', columns: 2 }))
      .rejects.toBeInstanceOf(InvalidApiResponseError);
  });
});
