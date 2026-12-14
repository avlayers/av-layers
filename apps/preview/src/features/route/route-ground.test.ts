import { afterEach, describe, expect, it, vi } from 'vitest';
import { groundAlong, groundEnvelope, groundPixels, releaseGround } from './route-ground';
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

describe('groundEnvelope', () => {
  // Terrarium tiles that are flat at 100 m except the pixels `spikes` names (`z/x/y px py` → m).
  const serve = (spikes: Record<string, number>, failing = new Set<string>()) => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const key = /\/(\d+)\/(\d+)\/(\d+)\.\w+/.exec(url)!.slice(1).join('/');
      return failing.has(key) ? new Response(null, { status: 503 }) : new Response(key);
    }));
    vi.stubGlobal('createImageBitmap', vi.fn(async (blob: Blob) => ({ key: await blob.text(), close() {} })));
    vi.stubGlobal('OffscreenCanvas', class {
      private key = '';
      getContext() {
        return {
          drawImage: (bitmap: { key: string }) => { this.key = bitmap.key; },
          getImageData: () => {
            const data = new Uint8ClampedArray(512 * 512 * 4);
            for (let i = 0; i < 512 * 512; i++) { const m = spikes[`${this.key} ${i % 512} ${Math.floor(i / 512)}`] ?? 100; data[i * 4] = (m + 32768) >> 8; data[i * 4 + 1] = (m + 32768) & 255; }
            return { data };
          }
        };
      }
    });
  };
  const pixel = (lat: number, lon: number, zoom: number) => {
    const n = 2 ** zoom * 512, sin = Math.sin(lat * Math.PI / 180);
    const px = Math.floor((lon + 180) / 360 * n), py = Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n);
    return { key: `${zoom}/${Math.floor(px / 512)}/${Math.floor(py / 512)}`, px: px % 512, py: py % 512 };
  };
  const route = [{ lat: 46.1, lon: 7.0 }, { lat: 46.1, lon: 7.6 }], cumulative = cumulativeM(route);
  const groundAt = Array.from({ length: 20 }, (_, i) => cumulative[1]! * i / 19);
  const run = () => groundEnvelope(route, cumulative, groundAt, new AbortController().signal);
  afterEach(() => { vi.unstubAllGlobals(); releaseGround(); });

  it('holds a crest one pixel wide between two entries, the highest and the lowest ground near each', async () => {
    // Halfway between entries 4 and 5: no entry's own point is on it.
    const at = pointAlong(route, cumulative, (groundAt[4]! + groundAt[5]!) / 2), crest = pixel(at.lat, at.lon, DEM_PACK_ZOOM);
    serve({ [`${crest.key} ${crest.px} ${crest.py}`]: 2400 });
    const { high, low, mid, turnpoints, failed } = await run();
    expect(failed).toBe(false);
    expect([high[4], high[5]]).toEqual([2400, 2400]);
    expect(Array.from(high).filter(m => m === 2400)).toHaveLength(2);
    expect(Array.from(low)).toEqual(Array(20).fill(100));
    expect(Array.from(mid)).toEqual(Array(20).fill(100));
    expect(Array.from(turnpoints)).toEqual([100, 100]);
  });

  it('gives every entry of a short route a height, and still catches a crest between two', async () => {
    // 2 km at z10 is about 40 pixels for 200 entries: most entries have no pixel step of their own.
    const short = [{ lat: 45.9, lon: 6.9 }, { lat: 45.9, lon: 6.9258 }], along = cumulativeM(short);
    const at = Array.from({ length: 200 }, (_, i) => along[1]! * i / 199);
    const top = pointAlong(short, along, along[1]! / 2), crest = pixel(top.lat, top.lon, DEM_PACK_ZOOM);
    serve({ [`${crest.key} ${crest.px} ${crest.py}`]: 1800 });
    const { high, low } = await groundEnvelope(short, along, at, new AbortController().signal);
    expect(Array.from(high).filter(Number.isNaN)).toHaveLength(0);
    expect(Array.from(low).filter(Number.isNaN)).toHaveLength(0);
    expect(high[99]).toBe(1800);
    expect(high[0]).toBe(100);
  });

  it('counts a pixel the line only clips at a corner', async () => {
    // In pixels of one z10 tile: from (0.4, 0.92) to (1.6, 1.12). The line clips pixel (0, 1) at x 0.88-1 while its
    // steps go from (0, 0) straight to (1, 1).
    const n = 2 ** DEM_PACK_ZOOM * 512, x0 = 548 * 512 + 100, y0 = 360 * 512 + 100;
    const geo = (x: number, y: number) => ({ lon: x / n * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI });
    const line = [geo(x0 + 0.4, y0 + 0.92), geo(x0 + 1.6, y0 + 1.12)], along = cumulativeM(line);
    serve({ [`${DEM_PACK_ZOOM}/548/360 100 101`]: 3000 });
    const { high } = await groundEnvelope(line, along, [0, along[1]! / 2, along[1]!], new AbortController().signal);
    expect(Array.from(high)).toEqual([100, 3000, 100]);
  });

  it('leaves the ground unknown where a tile failed, and says so', async () => {
    serve({}, new Set([pixel(46.1, 7.0, DEM_PACK_ZOOM).key]));
    const { high, low, failed } = await run();
    expect(failed).toBe(true);
    expect(Number.isNaN(high[0])).toBe(true);
    expect(Number.isNaN(low[0])).toBe(true);
  });

  it('reads a route of no length and one across ±180°', async () => {
    serve({});
    const still = await groundEnvelope([{ lat: 46, lon: 7 }, { lat: 46, lon: 7 }], [0, 0], [0, 0, 0], new AbortController().signal);
    expect(Array.from(still.high)).toEqual([100, 100, 100]);
    const dateline = [{ lat: -16.5, lon: 179.9 }, { lat: -16.5, lon: -179.9 }], along = cumulativeM(dateline);
    expect(along[1]).toBeLessThan(25_000);
    const crossed = await groundEnvelope(dateline, along, [0, along[1]! / 2, along[1]!], new AbortController().signal);
    expect(Array.from(crossed.high)).toEqual([100, 100, 100]);
  });

  it('preserves below-sea-level land basins while reading deep ocean bathymetry as 0 m', async () => {
    const basin = pixel(route[0]!.lat, route[0]!.lon, DEM_PACK_ZOOM), abyss = pixel(route[1]!.lat, route[1]!.lon, DEM_PACK_ZOOM);
    serve({ [`${basin.key} ${basin.px} ${basin.py}`]: -86, [`${abyss.key} ${abyss.px} ${abyss.py}`]: -2000 });
    const { low, turnpoints } = await run();
    expect(turnpoints[0]).toBe(-86);
    expect(low[0]).toBe(-86);
    expect(turnpoints[1]).toBe(0);
  });
});
