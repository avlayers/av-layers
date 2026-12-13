import { describe, expect, it, vi } from 'vitest';
import { groundAlong, groundPixels, releaseGround } from './route-ground';
import { cumulativeM, pointAlong } from './route-model';
import { DEM_PACK_ZOOM } from '../map/dem';

describe('groundPixels', () => {
  it('reads a long route at one zoom within the tile budget', () => {
    const route = [{ lat: -44.7, lon: 169.13 }, { lat: -44.25, lon: 169.8 }, { lat: -43.98, lon: 170.45 }, { lat: -44.55, lon: 170.2 }, { lat: -44.7, lon: 169.2 }];
    const along = cumulativeM(route), points = Array.from({ length: 200 }, (_, i) => pointAlong(route, along, along.at(-1)! * i / 199));
    const keys = new Set(groundPixels(points).map(p => p.key));
    expect(keys.size).toBeLessThanOrEqual(6);
    expect(new Set([...keys].map(key => key.split('/')[0]))).toEqual(new Set(['9']));
  });

  it('never reads finer than a pack holds, so an offline 404 is always the host\'s open sea', () => {
    expect(groundPixels([{ lat: 46, lon: 7 }]).map(p => p.key.split('/')[0])).toEqual([String(DEM_PACK_ZOOM)]);
  });
});

describe('groundAlong', () => {
  it.each([[503, 2, NaN], [404, 1, 0]])('reads a tile that answered %i (404: open sea) again on the next edit: %i fetches, ground %d', async (status, fetches, ground) => {
    const fetch = vi.fn(async () => new Response(null, { status }));
    vi.stubGlobal('fetch', fetch);
    try {
      const points = [{ lat: 46, lon: 7 }], signal = new AbortController().signal;
      expect(Array.from(await groundAlong(points, signal))).toEqual([ground]);
      await groundAlong(points, signal);
      expect(fetch).toHaveBeenCalledTimes(fetches);
    } finally { vi.unstubAllGlobals(); releaseGround(); }
  });
});
