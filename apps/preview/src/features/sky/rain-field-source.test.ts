import { describe, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { PinnedBuild } from '@av/client';
import type { RasterCrop } from './raster-crop';
import { RainFieldSource, ratesFromMosaic } from './rain-field-source';


const build = { manifest: { buildId: 'b1' }, expiresAtMs: Date.now() + 3_600_000, templates: {} } as unknown as PinnedBuild;

const crop = {
  zoom: 2, left: 0, top: 0, right: 768, bottom: 256, width: 768, height: 256,
  tiles: [0, 1, 2].map(x => ({ z: 2, canonicalX: x, y: 1, drawX: x * 256, drawY: 0 })),
  coordinates: [[-180, 60], [-45, 60], [-45, 0], [-180, 0]]
} as unknown as RasterCrop;

const map = { getZoom: () => 2 } as unknown as MapLibreMap;

describe('RainFieldSource', () => {
  // A 1° global grid whose cell (x, y) sits at lon x − 180, lat y − 90.
  const grid = { kind: 'regular-latlon', width: 360, height: 180, lon0: -180, lat0: -90, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: true } as const;
  const rainBuild = {
    ...build,
    manifest: { buildId: 'b1', mapData: { sha256: 'a'.repeat(64), bytes: 1 }, surfaces: [{ kind: 'native', grid, coverage: { maxZoom: 5 } }] }
  } as unknown as PinnedBuild;
  /** A whole-grid mosaic raining 2 mm/h west of 100° W and dry east of it, with an unavailable cell at 170° W, 30° N. */
  function mosaic() {
    const values = new Uint16Array(360 * 180), flags = new Uint8Array(360 * 180);
    for (let y = 0; y < 180; y++) for (let x = 0; x < 360; x++) values[y * 360 + x] = x < 80 ? 200 : 0;
    flags[120 * 360 + 10] = 2;
    return { buildId: 'b1', frame: 'f001', layer: 'precip-rate', scale: 100, offset: 0, stride: 1, originX: 0, originY: 0, width: 360, height: 180, bytes: values.byteLength * 1.5, values, flags, release: vi.fn() };
  }
  const source = (load: (...args: never[]) => unknown, budget?: import('@av/client').PreparationBudget) =>
    new RainFieldSource(map, { fields: { load, dispose: vi.fn() } as never, ...(budget ? { budget } : {}) });

  it('samples the texel nearest each Mercator cell centre and leaves invalid or uncovered cells unknown', async () => {
    const { prepareGridGeometry } = await import('@av/contracts/geometry');
    const gappy = mosaic();
    for (let y = 0; y < 180; y++) gappy.flags.fill(2, y * 360 + 100, y * 360 + 110);
    const rates = ratesFromMosaic(gappy, grid, prepareGridGeometry(grid), { west: -180, east: -45, south: 0, north: 60 }, 135, 60)!;
    expect(rates[30 * 135 + 0]).toBe(2);
    expect(rates[30 * 135 + 78]).toBe(2);
    expect(rates[30 * 135 + 81]).toBe(0);
    expect(rates[30 * 135 + 105]).toBeNaN();
    expect(Array.from(rates).filter(value => value !== 0 && value !== 2 && !Number.isNaN(value))).toEqual([]);
  });

  it('reads a crop with no valid rain texel as unknown rain, not dry', async () => {
    const { prepareGridGeometry } = await import('@av/contracts/geometry');
    const unknown = mosaic(); unknown.flags.fill(2);
    expect(ratesFromMosaic(unknown, grid, prepareGridGeometry(grid), { west: -180, east: -45, south: 0, north: 60 }, 135, 60)).toBeNull();
    const load = vi.fn(async () => unknown);
    expect(await source(load).decode(rainBuild, 'f001', crop, 'foreground', [], () => true)).toBeNull();
    expect(unknown.release).toHaveBeenCalled();
  });

  it('builds a field from the numeric rain field and releases the mosaic', async () => {
    const loaded = mosaic(), load = vi.fn(async () => loaded);
    const handles: { cancel(): void }[] = [];
    const field = await source(load).decode(rainBuild, 'f001', crop, 'foreground', handles, () => true);
    expect(load).toHaveBeenCalledWith(expect.objectContaining({ layer: 'precip-rate', frame: 'f001', bounds: [-180, 0, -45, 60] }));
    expect(field?.key).toBe('b1:f001:2:0:0:768:256');
    expect(field?.wetIndices.length).toBeGreaterThan(0);
    expect(loaded.release).toHaveBeenCalledOnce();
    expect(handles).toHaveLength(1);
  });

  it('cancels the load through the handle it hands out', async () => {
    let signal: AbortSignal | undefined;
    const handles: { cancel(): void }[] = [];
    const result = source(async (request: { signal: AbortSignal }) => { signal = request.signal; return new Promise(() => {}); })
      .decode(rainBuild, 'f001', crop, 'foreground', handles, () => true);
    void result;
    await Promise.resolve();
    handles[0]!.cancel();
    expect(signal?.aborted).toBe(true);
  });

  it('draws nothing for a build without map-data, a build without the field, or a failed load', async () => {
    const load = vi.fn(async () => mosaic());
    expect(await source(load).decode(build, 'f001', crop, 'foreground', [], () => true)).toBeNull();
    expect(load).not.toHaveBeenCalled();
    expect(await source(async () => 'unavailable').decode(rainBuild, 'f001', crop, 'foreground', [], () => true)).toBeNull();
    expect(await source(async () => { throw new Error('503'); }).decode(rainBuild, 'f001', crop, 'foreground', [], () => true)).toBeNull();
  });

  it('drops a result that is no longer wanted and still releases the mosaic', async () => {
    const loaded = mosaic();
    expect(await source(async () => loaded).decode(rainBuild, 'f001', crop, 'foreground', [], () => false)).toBeNull();
    expect(loaded.release).toHaveBeenCalledOnce();
  });

  it('charges retained fields to the shared budget, evicts the oldest when full and releases on demand', async () => {
    const { createPreparationBudget } = await import('@av/client');
    const field = (await source(async () => mosaic()).decode(rainBuild, 'f000', crop, 'background', [], () => true))!;
    const bytes = field.mmh.byteLength + (field.cellWeights?.byteLength ?? 0) + field.wetIndices.byteLength + field.wetCdf.byteLength;
    const budget = createPreparationBudget(2 * bytes + 1), load = vi.fn(async () => mosaic()), rain = source(load, budget);
    const decodeFrame = (frame: string) => rain.decode(rainBuild, frame, crop, 'background', [], () => true);
    const cached = async (frame: string) => { load.mockClear(); await decodeFrame(frame); return load.mock.calls.length === 0; };
    await decodeFrame('f001');
    await decodeFrame('f002');
    expect(budget.snapshot()['rain-field']).toBe(2 * bytes);
    await decodeFrame('f003');
    expect(budget.snapshot()['rain-field']).toBe(2 * bytes);
    expect(await cached('f003')).toBe(true);
    expect(await cached('f001')).toBe(false);
    rain.release();
    expect(budget.used).toBe(0);
    expect(await cached('f003')).toBe(false);
  });

  it('still returns a field that does not fit, without keeping it', async () => {
    const { createPreparationBudget } = await import('@av/client');
    const budget = createPreparationBudget(1024);
    expect(await source(async () => mosaic(), budget).decode(rainBuild, 'f001', crop, 'foreground', [], () => true)).not.toBeNull();
    expect(budget.used).toBe(0);
  });
});
