import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { PinnedBuild } from '@av/client';
import type { RasterCrop } from '../raster/raster-crop';

const tiles = new Map<string, { resolve: (data: ArrayBuffer) => void; reject: (error: Error) => void }>();
const released: string[] = [];

vi.mock('@av/client', async importActual => ({
  ...await importActual<typeof import('@av/client')>(),
  createSourceRasterTileProtocol: () => ({
    setBuildExpiry() {},
    dispose() {},
    requestTile(url: string) {
      return {
        cancel() {},
        response: new Promise((resolve, reject) => {
          tiles.set(url, { resolve: data => resolve({ data, release: () => released.push(url) }), reject });
        })
      };
    }
  })
}));

const { RainFieldSource, ratesFromMosaic } = await import('./rain-field-source');

const bitmaps: { closed: number }[] = [];
let drawError: Error | null = null;

function stubCanvas(): void {
  vi.stubGlobal('createImageBitmap', async () => {
    const bmp = { closed: 0, close() { this.closed++; } };
    bitmaps.push(bmp);
    return bmp;
  });
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() {
      return {
        clearRect() {},
        drawImage() { if (drawError) throw drawError; },
        getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) })
      };
    }
  });
}

const build = {
  manifest: { buildId: 'b1' },
  expiresAtMs: Date.now() + 3_600_000,
  templates: { 'precip-rate': 'https://api.test/tiles/{frame}/{z}/{x}/{y}.webp' }
} as unknown as PinnedBuild;

const crop = {
  zoom: 2, left: 0, top: 0, right: 768, bottom: 256, width: 768, height: 256,
  tiles: [0, 1, 2].map(x => ({ z: 2, canonicalX: x, y: 1, drawX: x * 256, drawY: 0 })),
  coordinates: [[-180, 60], [-45, 60], [-45, 0], [-180, 0]]
} as unknown as RasterCrop;

const tileUrl = (x: number) => `https://api.test/tiles/f001/2/${x}/1.webp`;
const body = () => new ArrayBuffer(64);
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function start(isCurrent: () => boolean = () => true) {
  stubCanvas();
  const source = new RainFieldSource({ getZoom: () => 2 } as unknown as MapLibreMap, 'https://api.test', {});
  return source.decode(build, 'f001', crop, 'foreground', [], isCurrent);
}

afterEach(() => {
  tiles.clear(); released.length = 0; bitmaps.length = 0; drawError = null;
  vi.unstubAllGlobals();
});

describe('RainFieldSource.decode', () => {
  it('closes every bitmap exactly once when one tile fails between a fast and a late sibling', async () => {
    const result = start();
    tiles.get(tileUrl(0))!.resolve(body());
    await flush();
    tiles.get(tileUrl(1))!.reject(new Error('503'));
    await flush();
    tiles.get(tileUrl(2))!.resolve(body());
    expect(await result).toBeNull();
    expect(bitmaps).toHaveLength(2);
    expect(bitmaps.map(b => b.closed)).toEqual([1, 1]);
    expect(released.sort()).toEqual([tileUrl(0), tileUrl(2)]);
  });

  it('closes bitmaps when the decode is superseded during bitmap creation', async () => {
    let current = true;
    const result = start(() => current);
    tiles.get(tileUrl(0))!.resolve(body());
    tiles.get(tileUrl(1))!.resolve(body());
    await flush();
    current = false;
    tiles.get(tileUrl(2))!.resolve(body());
    expect(await result).toBeNull();
    expect(bitmaps.every(b => b.closed === 1)).toBe(true);
    expect(released).toHaveLength(3);
  });

  it('closes bitmaps when drawing throws', async () => {
    const result = start();
    drawError = new Error('context lost');
    for (const x of [0, 1, 2]) tiles.get(tileUrl(x))!.resolve(body());
    expect(await result).toBeNull();
    expect(bitmaps).toHaveLength(3);
    expect(bitmaps.every(b => b.closed === 1)).toBe(true);
  });

  it('builds a field and closes its bitmaps on success', async () => {
    const result = start();
    for (const x of [0, 1, 2]) tiles.get(tileUrl(x))!.resolve(body());
    const field = await result;
    expect(field?.key).toBe('b1:f001:2:0:0:768:256');
    expect(bitmaps.every(b => b.closed === 1)).toBe(true);
    expect(released).toHaveLength(3);
  });
});

describe('RainFieldSource budget', () => {
  async function decodeFrame(source: InstanceType<typeof RainFieldSource>, frame: string) {
    const result = source.decode(build, frame, crop, 'background', [], () => true);
    for (const x of [0, 1, 2]) tiles.get(`https://api.test/tiles/${frame}/2/${x}/1.webp`)!.resolve(body());
    return result;
  }

  it('charges retained fields to the shared budget, evicts the oldest when full and releases on demand', async () => {
    stubCanvas();
    const { createPreparationBudget } = await import('@av/client');
    const probe = new RainFieldSource({ getZoom: () => 2 } as unknown as MapLibreMap, 'https://api.test', {});
    const field = (await decodeFrame(probe, 'f000'))!;
    const bytes = field.mmh.byteLength + (field.cellWeights?.byteLength ?? 0) + field.wetIndices.byteLength + field.wetCdf.byteLength;
    const budget = createPreparationBudget(2 * bytes + 1);
    const source = new RainFieldSource({ getZoom: () => 2 } as unknown as MapLibreMap, 'https://api.test', { budget });
    const cached = (frame: string) => { tiles.clear(); void source.decode(build, frame, crop, 'background', [], () => true); return tiles.size === 0; };
    await decodeFrame(source, 'f001');
    await decodeFrame(source, 'f002');
    expect(budget.snapshot()['rain-field']).toBe(2 * bytes);
    await decodeFrame(source, 'f003');
    expect(budget.snapshot()['rain-field']).toBe(2 * bytes);
    expect(cached('f003')).toBe(true);
    expect(cached('f001')).toBe(false);
    source.release();
    expect(budget.used).toBe(0);
    expect(cached('f003')).toBe(false);
  });

  it('still returns a field that does not fit, without keeping it', async () => {
    stubCanvas();
    const { createPreparationBudget } = await import('@av/client');
    const budget = createPreparationBudget(1024);
    const source = new RainFieldSource({ getZoom: () => 2 } as unknown as MapLibreMap, 'https://api.test', { budget });
    expect(await decodeFrame(source, 'f001')).not.toBeNull();
    expect(budget.used).toBe(0);
  });
});

describe('RainFieldSource numeric rain', () => {
  // A 1° global grid whose cell (x, y) sits at lon x − 180, lat y − 90.
  const grid = { kind: 'regular-latlon', width: 360, height: 180, lon0: -180, lat0: -90, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: true } as const;
  const numericBuild = {
    ...build,
    manifest: { buildId: 'b1', mapData: { sha256: 'a'.repeat(64), bytes: 1 }, surfaces: [{ kind: 'native', grid }] }
  } as unknown as PinnedBuild;
  /** A whole-grid mosaic raining 2 mm/h west of 100° W and dry east of it, with an unavailable cell at 170° W, 30° N. */
  function mosaic() {
    const values = new Uint16Array(360 * 180), flags = new Uint8Array(360 * 180);
    for (let y = 0; y < 180; y++) for (let x = 0; x < 360; x++) values[y * 360 + x] = x < 80 ? 200 : 0;
    flags[120 * 360 + 10] = 2;
    return { buildId: 'b1', frame: 'f001', layer: 'precip-rate', scale: 100, offset: 0, stride: 1, originX: 0, originY: 0, width: 360, height: 180, bytes: values.byteLength * 1.5, values, flags, release: vi.fn() };
  }

  it('samples the texel nearest each Mercator cell centre and leaves invalid or uncovered cells dry', async () => {
    const { prepareGridGeometry } = await import('@av/contracts/geometry');
    const rates = ratesFromMosaic(mosaic(), grid, prepareGridGeometry(grid), { west: -180, east: -45, south: 0, north: 60 }, 135, 60);
    expect(rates[30 * 135 + 0]).toBe(2);
    expect(rates[30 * 135 + 78]).toBe(2);
    expect(rates[30 * 135 + 81]).toBe(0);
    expect(Array.from(rates).filter(value => value !== 0 && value !== 2)).toEqual([]);
  });

  it('draws from the numeric field when the build has one, without fetching image tiles', async () => {
    stubCanvas();
    const loaded = mosaic(), load = vi.fn(async () => loaded);
    const source = new RainFieldSource({ getZoom: () => 2 } as unknown as MapLibreMap, 'https://api.test', { fields: { load } as never });
    const handles: { cancel(): void }[] = [];
    const field = await source.decode(numericBuild, 'f001', crop, 'foreground', handles, () => true);
    expect(load).toHaveBeenCalledWith(expect.objectContaining({ layer: 'precip-rate', frame: 'f001', bounds: [-180, 0, -45, 60] }));
    expect(field?.wetIndices.length).toBeGreaterThan(0);
    expect(tiles.size).toBe(0);
    expect(loaded.release).toHaveBeenCalledOnce();
    expect(handles).toHaveLength(1);
  });

  it('falls back to image tiles when the build publishes no numeric rain', async () => {
    stubCanvas();
    const source = new RainFieldSource({ getZoom: () => 2 } as unknown as MapLibreMap, 'https://api.test', { fields: { load: async () => 'unavailable' } as never });
    const result = source.decode(numericBuild, 'f001', crop, 'foreground', [], () => true);
    await flush();
    for (const x of [0, 1, 2]) tiles.get(tileUrl(x))!.resolve(body());
    expect((await result)?.key).toBe('b1:f001:2:0:0:768:256');
  });

  it('falls back to image tiles when the numeric load fails', async () => {
    stubCanvas();
    const source = new RainFieldSource({ getZoom: () => 2 } as unknown as MapLibreMap, 'https://api.test', { fields: { load: async () => { throw new Error('503'); } } as never });
    const result = source.decode(numericBuild, 'f001', crop, 'foreground', [], () => true);
    await flush();
    for (const x of [0, 1, 2]) tiles.get(tileUrl(x))!.resolve(body());
    expect((await result)?.key).toBe('b1:f001:2:0:0:768:256');
  });

  it('drops a numeric result that is no longer wanted and still releases the mosaic', async () => {
    stubCanvas();
    const loaded = mosaic();
    const source = new RainFieldSource({ getZoom: () => 2 } as unknown as MapLibreMap, 'https://api.test', { fields: { load: async () => loaded } as never });
    expect(await source.decode(numericBuild, 'f001', crop, 'foreground', [], () => false)).toBeNull();
    expect(loaded.release).toHaveBeenCalledOnce();
  });
});
