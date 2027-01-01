import { beforeEach, onTestFinished, describe, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { createPreparationBudget } from '@av/client';
import { preparationBudgetBytes } from '../../app/memory-budget';
import { themeOption } from '../../themes/registry';
import { buildCloudContourGeoJson, CloudLayerController, renderSmoothCloudRgba } from './cloud-layer';
import { precipFieldFromRates, type PrecipField } from './precip-field';
import { RainCuffLayer } from './rain-cuff-layer';
import type { CloudCover } from './cloud-cover';
import type { SynopticField } from './synoptic-sampler';

const MIB = 1024 * 1024;
const CLOUD_BITMAP_BYTES = 352 * 256 * 4;
const RAIN_CUFF_SIZE = 224;
const RAIN_CUFF_BITMAP_BYTES = RAIN_CUFF_SIZE * RAIN_CUFF_SIZE * 4;

interface UploadedImage {
  readonly image: ImageData;
  readonly coordinates: [[number, number], [number, number], [number, number], [number, number]];
}

function fakeMap() {
  const uploads = new Map<string, UploadedImage[]>();
  const sources = new Map<string, { updateImage?: ReturnType<typeof vi.fn>; setData?: ReturnType<typeof vi.fn> }>();
  const layers = new Set<string>();
  const map = {
    getZoom: () => 7,
    getStyle: () => ({ layers: [] }),
    getSource: (id: string) => sources.get(id),
    removeSource: (id: string) => { sources.delete(id); },
    addSource: (id: string, spec: { type: string }) => {
      if (spec.type === 'image') {
        const list: UploadedImage[] = [];
        uploads.set(id, list);
        sources.set(id, { updateImage: vi.fn((payload: UploadedImage) => { list.push(payload); }) });
      } else {
        sources.set(id, { setData: vi.fn() });
      }
    },
    getLayer: (id: string) => layers.has(id),
    addLayer: (spec: { id: string }) => { layers.add(spec.id); },
    removeLayer: (id: string) => { layers.delete(id); },
    setPaintProperty: vi.fn(),
    setLayoutProperty: vi.fn()
  } as unknown as MapLibreMap;
  return { map, uploads };
}

function cloudField(frame: string, pan: string, bounds = { west: 43.5, south: 39.5, east: 46.0, north: 41.2 }): SynopticField {
  const total = new Float32Array(48).fill(0.82);
  const low = new Float32Array(48).fill(0.68);
  return {
    id: `b1:${frame}:${pan}`,
    buildId: 'b1',
    frame,
    cols: 8,
    rows: 6,
    ...bounds,
    total,
    low,
    mslp: new Float32Array(48).fill(1014),
    hasClouds: true,
    hasMslp: true
  };
}

function wetRainField(frame: string, pan: string, bounds = { west: 43.5, south: 39.5, east: 46.0, north: 41.2 }): PrecipField {
  // Wet core surrounded by dry border so the inner vignette cuff renders non-zero alpha pixels.
  const rates = new Float32Array(RAIN_CUFF_SIZE * RAIN_CUFF_SIZE);
  for (let y = 40; y < 184; y++) {
    for (let x = 40; x < 184; x++) {
      rates[y * RAIN_CUFF_SIZE + x] = 4.5;
    }
  }
  return precipFieldFromRates(rates, RAIN_CUFF_SIZE, RAIN_CUFF_SIZE, bounds, `b1:${frame}:${pan}`);
}

function dryRainField(frame: string, pan: string, bounds = { west: 43.5, south: 39.5, east: 46.0, north: 41.2 }): PrecipField {
  return precipFieldFromRates(new Float32Array(RAIN_CUFF_SIZE * RAIN_CUFF_SIZE), RAIN_CUFF_SIZE, RAIN_CUFF_SIZE, bounds, `b1:${frame}:${pan}`);
}

function hasVisiblePixels(image: ImageData): boolean {
  for (let i = 3; i < image.data.length; i += 4) {
    if (image.data[i]! > 0) return true;
  }
  return false;
}

describe('sky bitmap PreparationBudget leasing and LRU eviction', () => {
  beforeEach(() => {
    vi.stubGlobal('ImageData', class {
      readonly data: Uint8ClampedArray;
      constructor(readonly width: number, readonly height: number) {
        this.data = new Uint8ClampedArray(width * height * 4);
      }
    });
  });

  it('publishes a complete sliced cover and contours together, releasing an interrupted paint', async () => {
    const { map, uploads } = fakeMap(), styles = themeOption('classic');
    const budget = createPreparationBudget(4 * MIB), clouds = new CloudLayerController(map, true, budget);
    const cover: CloudCover = {
      west: 179, east: 181, south: 10, north: 14, hasClouds: true, id: 'test',
      layout: () => 'view|test', texel: (_lat, lon) => Math.round((lon - 179) * 50),
      at: value => value | (63 << 16), sample(lat, lon) { return this.at(this.texel(lat, lon)); }, release() {}
    };
    const direct = new Uint8ClampedArray(CLOUD_BITMAP_BYTES);
    renderSmoothCloudRgba(cover, styles.cloudStyle, styles.darkChrome, direct, 352, 256);
    const clock = vi.spyOn(performance, 'now');
    let tick = 0;
    clock.mockImplementation(() => tick += 2);
    onTestFinished(() => clock.mockRestore());
    const request = () => ({ signal: new AbortController().signal, expiresAtMs: Date.now() + 60_000 });
    const initial = clouds.paint(cover, styles, 1, true, request());
    expect(uploads.size).toBe(0);
    expect(map.getSource('av-cloud-contours')).toBeUndefined();
    await initial;
    const pictures = uploads.get('av-sky-clouds')!;
    expect(Buffer.from(pictures[0]!.image.data).equals(Buffer.from(direct))).toBe(true);
    const next = { ...cover, id: 'next' };
    const cancel = new AbortController();
    const pending = clouds.paint(next, styles, 1, true, { ...request(), signal: cancel.signal });
    expect(clouds.relievePressure(1)).toBe(0);
    cancel.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(pictures).toHaveLength(1);
    const lines = map.getSource('av-cloud-contours') as unknown as { setData: ReturnType<typeof vi.fn> };
    expect(lines.setData).not.toHaveBeenCalled();
    await expect(clouds.paint(next, styles, 1, true, { ...request(), expiresAtMs: Date.now() })).rejects.toThrow('Expired');
    expect(pictures).toHaveLength(1);
    await clouds.paint(next, styles, 1, true, request());
    expect(lines.setData).toHaveBeenCalledWith(buildCloudContourGeoJson(next));
    expect(pictures).toHaveLength(2);
    const hit = clouds.paint(cover, styles, 1, true, request());
    expect(pictures[2]!.image).toBe(pictures[0]!.image);
    await hit;
    clouds.clear();
    expect(budget.used).toBe(0);
  });

  it('paints a Clock step in one task when it fits, and yields within a frame budget when it does not', async () => {
    const { map, uploads } = fakeMap(), styles = themeOption('classic'), clouds = new CloudLayerController(map, true);
    const cover: CloudCover = {
      west: 10, east: 12, south: 46, north: 48, hasClouds: true, id: 'step',
      layout: () => 'view|step', texel: (_lat, lon) => Math.round((lon - 10) * 50),
      at: value => value | (63 << 16), sample(lat, lon) { return this.at(this.texel(lat, lon)); }, release() {}
    };
    let tick = 0, step = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => tick += step);
    onTestFinished(() => clock.mockRestore());
    const request = { signal: new AbortController().signal, expiresAtMs: Date.now() + 60_000, hourStep: true };
    const painted = clouds.paint(cover, styles, 1, true, request);
    // Published before the paint returns: no frame passes between the Clock step and its clouds.
    expect(uploads.get('av-sky-clouds')).toHaveLength(1);
    await painted;
    step = 1;
    const sliced = clouds.paint({ ...cover, id: 'slow' }, styles, 1, true, request);
    expect(tick).toBeGreaterThanOrEqual(12);
    expect(tick).toBeLessThan(16);
    expect(uploads.get('av-sky-clouds')).toHaveLength(1);
    await sliced;
    expect(uploads.get('av-sky-clouds')).toHaveLength(2);

    // The run can expire inside a batch, even without yielding.
    step = 0;
    let time = request.expiresAtMs - 1;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => time);
    onTestFinished(() => now.mockRestore());
    const expiring = { ...cover, id: 'expiring', at(value: number) {
      time = request.expiresAtMs;
      return cover.at(value);
    } };
    await expect(clouds.paint(expiring, styles, 1, true, request)).rejects.toThrow('Expired');
    expect(uploads.get('av-sky-clouds')).toHaveLength(2);
  });

  it('bounds cloud and rain cuff bitmap bytes through a 16-frame wet scrub, day jump, and return pans under 128 MiB budget', () => {
    const budget = createPreparationBudget(preparationBudgetBytes(4), { foregroundReserveBytes: 24 * MIB });
    expect(budget.limit).toBe(128 * MIB);
    expect(budget.backgroundLimit).toBe(104 * MIB);

    // Reserve active visible field + wind headroom so remaining background space (~6 MiB) forces LRU eviction.
    const activeBaseline = budget.reserve('active-fields', 98 * MIB, 'foreground')!;
    expect(activeBaseline).not.toBeNull();

    const { map, uploads } = fakeMap();
    const styles = themeOption('classic');
    const clouds = new CloudLayerController(map, true, budget);
    const cuff = new RainCuffLayer(map, budget);

    const homeBounds = { west: 43.5, south: 39.5, east: 46.0, north: 41.2 };
    const awayBounds = { west: 47.0, south: 40.5, east: 49.5, north: 42.2 };

    const paintBoth = (frame: string, pan: string, bounds: typeof homeBounds) => {
      const prevCloudUploads = uploads.get('av-sky-clouds')?.length ?? 0;
      const prevRainUploads = uploads.get('av-rain-cuff')?.length ?? 0;
      clouds.paint(cloudField(frame, pan, bounds), styles, 0.72, true);
      cuff.paint(wetRainField(frame, pan, bounds), styles, 0.72, true);

      // Budget stays strictly bounded inside backgroundLimit (never touching the 24 MiB foreground reserve).
      expect(budget.used).toBeLessThanOrEqual(budget.backgroundLimit);
      expect(budget.used).toBeLessThanOrEqual(budget.limit);

      const cloudUpload = uploads.get('av-sky-clouds')!.at(-1)!;
      const rainUpload = uploads.get('av-rain-cuff')!.at(-1)!;
      expect(uploads.get('av-sky-clouds')!.length).toBe(prevCloudUploads + 1);
      expect(uploads.get('av-rain-cuff')!.length).toBe(prevRainUploads + 1);
      expect(cloudUpload.image.width).toBe(352);
      expect(cloudUpload.image.height).toBe(256);
      expect(hasVisiblePixels(cloudUpload.image)).toBe(true);
      expect(cloudUpload.coordinates[0]).toEqual([bounds.west, bounds.north]);
      expect(rainUpload.image.width).toBe(RAIN_CUFF_SIZE);
      expect(rainUpload.image.height).toBe(RAIN_CUFF_SIZE);
      expect(hasVisiblePixels(rainUpload.image)).toBe(true);
      expect(rainUpload.coordinates[0]).toEqual([bounds.west, bounds.north]);
    };

    // 1. 16-frame wet scrub at home viewport: past the ~6 MiB background window by frame 12.
    for (let i = 0; i < 16; i++) {
      paintBoth(`f${String(i).padStart(3, '0')}`, 'home', homeBounds);
    }
    const snapAfterScrub = budget.snapshot();
    expect((snapAfterScrub['sky-cloud-bitmap'] ?? 0) + (snapAfterScrub['sky-rain-cuff-bitmap'] ?? 0)).toBeGreaterThan(0);
    expect((snapAfterScrub['sky-cloud-bitmap'] ?? 0) + (snapAfterScrub['sky-rain-cuff-bitmap'] ?? 0)).toBeLessThanOrEqual(6 * MIB);

    // 2. Day jump (+24h / +48h frames and back).
    for (const frame of ['f048', 'f054', 'f060', 'f071', 'f000']) {
      paintBoth(frame, 'home', homeBounds);
    }

    // 3. Pan away across multiple frames, then return pan to home viewport.
    for (const frame of ['f000', 'f001', 'f002', 'f003']) {
      paintBoth(frame, 'away', awayBounds);
    }
    for (const frame of ['f000', 'f001', 'f002', 'f003']) {
      paintBoth(frame, 'home', homeBounds);
    }

    expect(budget.used).toBeLessThanOrEqual(budget.backgroundLimit);

    // 4. Clearing releases all sky bitmap leases cleanly back to baseline.
    clouds.clear();
    cuff.clear();
    expect(budget.snapshot()['sky-cloud-bitmap']).toBeUndefined();
    expect(budget.snapshot()['sky-rain-cuff-bitmap']).toBeUndefined();
    expect(budget.used).toBe(98 * MIB);
    activeBaseline.release();
    expect(budget.used).toBe(0);
  });

  it('evicts offscreen sky bitmaps on relievePressure while keeping currently shown bitmaps', () => {
    const budget = createPreparationBudget(128 * MIB);
    const { map } = fakeMap();
    const styles = themeOption('classic');
    const clouds = new CloudLayerController(map, true, budget);
    const cuff = new RainCuffLayer(map, budget);

    for (let i = 0; i < 6; i++) {
      clouds.paint(cloudField(`f00${i}`, 'home'), styles, 0.72, true);
      cuff.paint(wetRainField(`f00${i}`, 'home'), styles, 0.72, true);
    }
    expect(budget.snapshot()['sky-cloud-bitmap']).toBe(6 * CLOUD_BITMAP_BYTES);
    expect(budget.snapshot()['sky-rain-cuff-bitmap']).toBe(6 * RAIN_CUFF_BITMAP_BYTES);

    // Evict all offscreen cloud and rain bitmaps; the currently shown frame (f005) remains leased.
    expect(clouds.relievePressure(100 * MIB)).toBe(5 * CLOUD_BITMAP_BYTES);
    expect(cuff.relievePressure(100 * MIB)).toBe(5 * RAIN_CUFF_BITMAP_BYTES);
    expect(budget.snapshot()['sky-cloud-bitmap']).toBe(CLOUD_BITMAP_BYTES);
    expect(budget.snapshot()['sky-rain-cuff-bitmap']).toBe(RAIN_CUFF_BITMAP_BYTES);

    // Calling relievePressure again frees nothing because only the shown bitmaps remain.
    expect(clouds.relievePressure(100 * MIB)).toBe(0);
    expect(cuff.relievePressure(100 * MIB)).toBe(0);

    clouds.clear();
    cuff.clear();
    expect(budget.used).toBe(0);
  });

  it('still renders valid frames without leaking leases when budget has zero free background bytes', () => {
    const budget = createPreparationBudget(128 * MIB, { foregroundReserveBytes: 24 * MIB });
    const blocker = budget.reserve('active-fields', 104 * MIB, 'foreground')!;
    const { map, uploads } = fakeMap();
    const styles = themeOption('classic');
    const clouds = new CloudLayerController(map, true, budget);
    const cuff = new RainCuffLayer(map, budget);

    clouds.paint(cloudField('f000', 'home'), styles, 0.72, true);
    cuff.paint(wetRainField('f000', 'home'), styles, 0.72, true);

    expect(hasVisiblePixels(uploads.get('av-sky-clouds')![0]!.image)).toBe(true);
    expect(hasVisiblePixels(uploads.get('av-rain-cuff')![0]!.image)).toBe(true);
    expect(budget.snapshot()['sky-cloud-bitmap']).toBeUndefined();
    expect(budget.snapshot()['sky-rain-cuff-bitmap']).toBeUndefined();
    expect(budget.used).toBe(104 * MIB);

    blocker.release();
    expect(budget.used).toBe(0);
  });

  it('does not lease bytes for dry rain frames and still evicts leased wet frames under pressure', () => {
    const budget = createPreparationBudget(2 * RAIN_CUFF_BITMAP_BYTES);
    const { map } = fakeMap();
    const styles = themeOption('classic');
    const cuff = new RainCuffLayer(map, budget);

    // Interleave dry frames with wet frames.
    cuff.paint(dryRainField('f000', 'home'), styles, 0.72, true);
    expect(budget.used).toBe(0);
    cuff.paint(wetRainField('f001', 'home'), styles, 0.72, true);
    cuff.paint(dryRainField('f002', 'home'), styles, 0.72, true);
    cuff.paint(wetRainField('f003', 'home'), styles, 0.72, true);
    expect(budget.used).toBe(2 * RAIN_CUFF_BITMAP_BYTES);

    // A third wet frame evicts f001 (the oldest leased wet frame) and stays within budget.
    cuff.paint(wetRainField('f004', 'home'), styles, 0.72, true);
    expect(budget.used).toBe(2 * RAIN_CUFF_BITMAP_BYTES);

    cuff.clear();
    expect(budget.used).toBe(0);
  });

  it('evicts offscreen sky bitmaps so an active visible field reservation succeeds without dropping active fields', () => {
    const budget = createPreparationBudget(10 * MIB);
    const activeField = budget.reserve('lift-mosaic', 6 * MIB, 'foreground')!;
    const { map } = fakeMap();
    const styles = themeOption('classic');
    const clouds = new CloudLayerController(map, true, budget);
    const cuff = new RainCuffLayer(map, budget);

    // Fill remaining space with 6 frames of clouds + rain cuff bitmaps (~3.2 MiB).
    for (let i = 0; i < 6; i++) {
      clouds.paint(cloudField(`f00${i}`, 'home'), styles, 0.72, true);
      cuff.paint(wetRainField(`f00${i}`, 'home'), styles, 0.72, true);
    }

    // Next active visible field needs 2 MiB and does not fit while offscreen sky bitmaps are held.
    expect(budget.reserve('lift-mosaic', 2 * MIB, 'foreground')).toBeNull();

    // Relieve offscreen sky bitmaps first (clouds then rain cuff); activeField stays untouched.
    const freedClouds = clouds.relievePressure(2 * MIB);
    const remaining = Math.max(0, 2 * MIB - freedClouds);
    const freedRain = remaining > 0 ? cuff.relievePressure(remaining) : 0;
    expect(freedClouds + freedRain).toBeGreaterThanOrEqual(2 * MIB);

    const nextActiveField = budget.reserve('lift-mosaic', 2 * MIB, 'foreground');
    expect(nextActiveField).not.toBeNull();
    expect(activeField.bytes).toBe(6 * MIB);

    nextActiveField!.release();
    activeField.release();
    clouds.clear();
    cuff.clear();
    expect(budget.used).toBe(0);
  });

  it('retains existing cached sky bitmaps when foreground reserve occupation makes a new background lease impossible', () => {
    const budget = createPreparationBudget(128 * MIB, { foregroundReserveBytes: 24 * MIB });
    const { map } = fakeMap();
    const styles = themeOption('classic');
    const clouds = new CloudLayerController(map, true, budget);

    clouds.paint(cloudField('f001', 'home'), styles, 0.72, true);
    clouds.paint(cloudField('f002', 'home'), styles, 0.72, true);
    const cachedBytes = budget.snapshot()['sky-cloud-bitmap'] ?? 0;
    expect(cachedBytes).toBe(2 * CLOUD_BITMAP_BYTES);

    // Push foreground usage deep into the 24 MiB foreground reserve (past backgroundLimit + cachedBytes).
    const fg = budget.reserve('wind-deck', 106 * MIB, 'foreground')!;
    expect(fg).not.toBeNull();
    expect(budget.used - cachedBytes).toBeGreaterThan(budget.backgroundLimit);

    // Painting f003 renders without wiping f001 and f002 from the cache.
    clouds.paint(cloudField('f003', 'home'), styles, 0.72, true);
    expect(budget.snapshot()['sky-cloud-bitmap']).toBe(cachedBytes);

    fg.release();
    clouds.clear();
  });
});
