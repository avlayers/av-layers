import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { PinnedBuild } from '@av/client';
import type { RasterCrop } from './raster-crop';
import { precipFieldCoversView, RainFieldSource, ratesFromMosaic } from './rain-field-source';
import { RainLayerController } from './rain-layer';
import { lonWindow } from './lon-window';
import { samplePrecipMmh } from './precip-field';
import { renderRainInnerVignetteRgba } from './rain-cuff';
import { buildRainContourGeoJson } from './rain-contours';
import { buildViewportSpawnDistribution } from './rain-spawn';
import { themeOption } from '../../themes/registry';


const build = { manifest: { buildId: 'b1' }, expiresAtMs: Date.now() + 3_600_000, templates: {} } as unknown as PinnedBuild;

const crop = {
  zoom: 2, left: 0, top: 0, right: 768, bottom: 256, width: 768, height: 256,
  tiles: [0, 1, 2].map(x => ({ z: 2, canonicalX: x, y: 1, drawX: x * 256, drawY: 0 })),
  coordinates: [[-180, 60], [-45, 60], [-45, 0], [-180, 0]]
} as unknown as RasterCrop;

const map = { getZoom: () => 2, getLayer() {}, getSource() {} } as unknown as MapLibreMap;

describe('RainFieldSource', () => {
  // A 1° global grid whose cell (x, y) sits at lon x − 180, lat y − 90.
  const grid = { kind: 'regular-latlon', width: 360, height: 180, lon0: -180, lat0: -90, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: true } as const;
  const rainBuild = {
    ...build,
    manifest: { buildId: 'b1', layers: ['precip-rate'], mapData: { sha256: 'a'.repeat(64), bytes: 1 }, surfaces: [{ kind: 'native', grid, layers: ['precip-rate'], coverage: { maxZoom: 5 } }] }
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

  describe('RainLayerController horizon warming', () => {
    const view = { west: -112, south: 40, east: -111, north: 41 };
    const flush = () => new Promise(resolve => setImmediate(resolve));
    function setup() {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      const reads: string[] = [];
      const rain = new RainLayerController(map, true, {
        styles: themeOption('classic'), opacity: 1, visible: true,
        fields: { load: async ({ frame }: { frame: string }) => { reads.push(frame); return mosaic(); }, dispose() {} } as never
      });
      onTestFinished(() => { rain.dispose(); vi.useRealTimers(); });
      const warm = (...frames: string[]) => rain.warmHorizon(rainBuild, 'f000', view, frames);
      return { rain, reads, warm };
    }

    it('prepares one field per task in order, skipping hits and starting single-hour lookahead immediately', async () => {
      const { rain, reads, warm } = setup();
      warm('f002');
      expect(reads).toEqual(['f002']);
      await flush();
      expect(vi.getTimerCount()).toBe(0);
      expect(rain.findCachedField(rainBuild, 'f002', view)).not.toBeNull();
      warm('f001', 'f002', 'f003', 'f004');
      await flush();
      expect(reads).toEqual(['f002', 'f001']);
      vi.advanceTimersToNextTimer();
      await flush();
      expect(reads).toEqual(['f002', 'f001', 'f003']);
      vi.advanceTimersToNextTimer();
      await flush();
      expect(reads).toEqual(['f002', 'f001', 'f003', 'f004']);
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each(['pause', 'replace', 'foreground', 'expire', 'dispose'])('checks for %s before starting the next field', async action => {
      const { rain, reads, warm } = setup();
      warm('f001', 'f002');
      await flush();
      if (action === 'pause') rain.pauseWarming();
      if (action === 'replace') warm('f003');
      if (action === 'foreground') {
        const reading = rain.refresh(rainBuild, 'f003', view, { styles: themeOption('classic'), opacity: 1, visible: true }, () => null);
        expect(reads).toEqual(['f001', 'f003']);
        await reading;
      }
      if (action === 'expire') vi.setSystemTime(rainBuild.expiresAtMs);
      if (action === 'dispose') rain.dispose();
      await vi.runAllTimersAsync();
      expect(reads).toEqual(action === 'replace' || action === 'foreground' ? ['f001', 'f003'] : ['f001']);
    });
  });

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
    const bytes = field.mmh.byteLength + field.valid.byteLength + (field.cellWeights?.byteLength ?? 0) + field.wetIndices.byteLength + field.wetCdf.byteLength;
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

  it('keeps an invalid stripe separating wet and dry cells distinct from dry 0 mm/h end-to-end through cache, hover, cuff, contours, and spawn', async () => {
    // Mosaic over [-180, -45] x [0, 60]: wet (3 mm/h) west of 120°W (x < 60),
    // invalid stripe 120°W..100°W (60 <= x < 80), dry (0 mm/h) east of 100°W (x >= 80).
    const striped = mosaic();
    striped.flags.fill(0);
    for (let y = 0; y < 180; y++) {
      for (let x = 0; x < 360; x++) {
        const idx = y * 360 + x;
        if (x < 60) striped.values[idx] = 300;
        else if (x < 80) { striped.values[idx] = 0; striped.flags[idx] = 2; }
        else striped.values[idx] = 0;
      }
    }
    const load = vi.fn(async () => striped);
    const rain = source(load);
    const decoded = (await rain.decode(rainBuild, 'f001', crop, 'foreground', [], () => true))!;
    expect(decoded.hasInvalid).toBe(true);

    // Cache hit preserves the exact validity bitmap without re-decoding.
    const cached = (await rain.decode(rainBuild, 'f001', crop, 'foreground', [], () => true))!;
    expect(cached).toBe(decoded);
    expect(load).toHaveBeenCalledOnce();

    // Hover sampling: wet side ~3 mm/h, invalid stripe returns null (distinct from 0), dry side returns 0.
    expect(samplePrecipMmh(cached, -150, 30)).toBeCloseTo(3, 5);
    expect(samplePrecipMmh(cached, -110, 30)).toBeNull();
    expect(samplePrecipMmh(cached, -70, 30)).toBe(0);

    // Cuff/fill RGBA: invalid stripe is visibly rendered (alpha > 0), dry side is transparent (alpha = 0),
    // and no fake dry-edge cuff forms on the wet side of the invalid stripe.
    const rgba = new Uint8ClampedArray(cached.cols * cached.rows * 4);
    expect(renderRainInnerVignetteRgba(cached, themeOption('classic'), rgba)).toBe(true);
    const midRow = Math.floor(cached.rows / 2);
    const colAtLon = (lon: number) => Math.round(((lon - cached.west) / (cached.east - cached.west)) * (cached.cols - 1));
    const wetCol = colAtLon(-150), invalidCol = colAtLon(-110), dryCol = colAtLon(-70);
    expect(cached.valid[midRow * cached.cols + wetCol]).toBe(1);
    expect(cached.valid[midRow * cached.cols + invalidCol]).toBe(0);
    expect(cached.valid[midRow * cached.cols + dryCol]).toBe(1);
    expect(rgba[(midRow * cached.cols + wetCol) * 4 + 3]).toBe(0);
    expect(rgba[(midRow * cached.cols + invalidCol) * 4 + 3]!).toBeGreaterThan(0);
    expect(rgba[(midRow * cached.cols + dryCol) * 4 + 3]).toBe(0);

    // Contours: no contour is bridged across or along the invalid stripe separating wet and dry cells.
    expect(buildRainContourGeoJson(cached).features).toEqual([]);

    // Raindrop spawn: every spawned cell is valid and wet, never inside the invalid stripe or dry side.
    const dist = buildViewportSpawnDistribution(cached, { west: -180, south: 0, east: -45, north: 60 });
    expect(dist.indices.length).toBeGreaterThan(0);
    for (const idx of dist.indices) {
      expect(cached.valid[idx]).toBe(1);
      expect(cached.mmh[idx]!).toBeGreaterThanOrEqual(0.15);
    }
  });

  it('rejects a cached northern-hemisphere field (25-65 N) for a southern-hemisphere wide view (25-65 S) in find', async () => {
    const northCrop = {
      zoom: 1, left: 0, top: 0, right: 512, bottom: 256, width: 512, height: 256,
      tiles: [0, 1].map(x => ({ z: 1, canonicalX: x, y: 0, drawX: x * 256, drawY: 0 })),
      coordinates: [[-180, 65], [180, 65], [180, 25], [-180, 25]]
    } as unknown as RasterCrop;
    const globalCrop = {
      zoom: 0, left: 0, top: 0, right: 256, bottom: 256, width: 256, height: 256,
      tiles: [{ z: 0, canonicalX: 0, y: 0, drawX: 0, drawY: 0 }],
      coordinates: [[-180, 85], [180, 85], [180, -85], [-180, -85]]
    } as unknown as RasterCrop;

    const rain = source(async () => mosaic());
    const northField = (await rain.decode(rainBuild, 'f001', northCrop, 'foreground', [], () => true))!;
    const northView = { west: -90, south: 25, east: 90, north: 65 };
    const southView = { west: -90, south: -65, east: 90, north: -25 };

    expect(rain.find(rainBuild, 'f001', northView, null)).toBe(northField);
    expect(rain.find(rainBuild, 'f001', southView, northField)).toBeNull();
    expect(rain.find(rainBuild, 'f001', southView, null)).toBeNull();

    const globalField = (await rain.decode(rainBuild, 'f001', globalCrop, 'foreground', [], () => true))!;
    expect(rain.find(rainBuild, 'f001', southView, null)).toBe(globalField);
  });
});

describe('precipFieldCoversView', () => {
  it('enforces lat/lon containment and over-coarsening bounds on views narrower than 145 deg', () => {
    const regional = { west: -30, south: 25, east: 30, north: 65 };
    expect(precipFieldCoversView(regional, { west: -20, south: 30, east: 20, north: 60 }, 5)).toBe(true);
    expect(precipFieldCoversView(regional, { west: -35, south: 30, east: 20, north: 60 }, 5)).toBe(false);
    expect(precipFieldCoversView(regional, { west: -20, south: 30, east: 35, north: 60 }, 5)).toBe(false);
    expect(precipFieldCoversView(regional, { west: -20, south: 20, east: 20, north: 60 }, 5)).toBe(false);
    expect(precipFieldCoversView(regional, { west: -20, south: 30, east: 20, north: 70 }, 5)).toBe(false);
    expect(precipFieldCoversView(regional, { west: -20, south: -60, east: 20, north: -30 }, 5)).toBe(false);

    // Full-revolution global crop is rejected when over-coarsened for a zoomed-in view, but allowed at coarse maxzoom.
    const global = { west: -180, south: -85, east: 180, north: 85 };
    expect(precipFieldCoversView(global, { west: -10, south: 30, east: 10, north: 50 }, 5)).toBe(false);
    expect(precipFieldCoversView(global, { west: -10, south: 30, east: 10, north: 50 }, 0)).toBe(true);
    expect(precipFieldCoversView(global, { west: -70, south: 30, east: 70, north: 50 }, 5)).toBe(true);
  });

  it('enforces latitude containment and full-revolution vs aligned longitude containment on views >= 145 deg', () => {
    const northStrip = { west: -180, south: 25, east: 180, north: 65 };
    const wideNorth = { west: -90, south: 25, east: 90, north: 65 };
    const wideSouth = { west: -90, south: -65, east: 90, north: -25 };

    // 25-65 N full-revolution field covers 25-65 N wide views, but never 25-65 S or straddling views.
    expect(precipFieldCoversView(northStrip, wideNorth, 5)).toBe(true);
    expect(precipFieldCoversView(northStrip, wideSouth, 5)).toBe(false);
    expect(precipFieldCoversView(northStrip, { west: -90, south: 20, east: 90, north: 65 }, 5)).toBe(false);
    expect(precipFieldCoversView(northStrip, { west: -90, south: 25, east: 90, north: 70 }, 5)).toBe(false);

    // Coarse-zoom reuse of true full-revolution global crops (>= 359.5 deg, including padded z=0 crops > 360 deg).
    expect(precipFieldCoversView({ west: -180, south: -85, east: 179.5, north: 85 }, wideSouth, 5)).toBe(true);
    expect(precipFieldCoversView({ west: -280, south: -85, east: 280, north: 85 }, { west: -72.5, south: -65, east: 72.5, north: -25 }, 5)).toBe(true);

    // Sub-revolution wide fields (< 359.5 deg) must contain the aligned view longitude.
    const partial320 = { west: -180, south: -85, east: 140, north: 85 };
    expect(precipFieldCoversView(partial320, { west: -170, south: -65, east: 130, north: -25 }, 5)).toBe(true);
    expect(precipFieldCoversView(partial320, { west: 100, south: -65, east: 260, north: -25 }, 5)).toBe(false);

    const partial3594 = { west: -180, south: -85, east: 179.4, north: 85 };
    expect(precipFieldCoversView(partial3594, lonWindow(100, -65, 260, -25), 5)).toBe(false);
  });

  it('preserves antimeridian wrapping across the date line for narrow and wide views', () => {
    const seamField = { west: 160, south: 25, east: 200, north: 65 };
    expect(precipFieldCoversView(seamField, lonWindow(170, 30, 190, 50), 5)).toBe(true);
    expect(precipFieldCoversView(seamField, { west: 170, south: 30, east: 190, north: 50 }, 5)).toBe(true);
    expect(precipFieldCoversView(seamField, lonWindow(155, 30, 190, 50), 5)).toBe(false);
    expect(precipFieldCoversView(seamField, lonWindow(170, -50, 190, -30), 5)).toBe(false);

    const wideSeamView = lonWindow(100, 25, 260, 65);
    expect(precipFieldCoversView({ west: -180, south: 25, east: 180, north: 65 }, wideSeamView, 5)).toBe(true);
    expect(precipFieldCoversView({ west: -180, south: -65, east: 180, north: -25 }, wideSeamView, 5)).toBe(false);
    expect(precipFieldCoversView({ west: 90, south: 25, east: 270, north: 65 }, wideSeamView, 5)).toBe(true);
    expect(precipFieldCoversView({ west: -180, south: 25, east: 140, north: 65 }, wideSeamView, 5)).toBe(false);
  });
});
