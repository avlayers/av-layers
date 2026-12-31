import { describe, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { RAIN_EDGES } from '@av/contracts/layers';
import { rainContourStrokePair } from './rain-contour-layer';
import { MAP_THEMES, THEME_OPTIONS, themeOption } from '../../themes/registry';
import { buildCloudContourGeoJson, CloudLayerController, renderSmoothCloudRgba } from './cloud-layer';
import { IsobarLayerController } from './isobar-layer';
import { precipFieldFromRates, samplePrecipMmh } from './precip-field';
import { RainAnimator } from './rain-animator';
import { buildRainContourGeoJson } from './rain-contours';
import { renderRainInnerVignetteRgba } from './rain-cuff';
import { buildViewportSpawnDistribution, rainVisualProfileForMmh } from './rain-spawn';
import { cloudRasterBeforeId, rainCuffBeforeId, ridgeBeforeId, weatherContourBeforeId } from './sky-layer-order';
import { scaleAdaptiveSampleBox, synopticFieldCoversView, type SynopticField } from './synoptic-sampler';

// Midpoints of the light (first) and squall (sixth) rain bands, in mm/h.
const LIGHT_MMH = (RAIN_EDGES[0] + RAIN_EDGES[1]) / 2;
const SQUALL_MMH = (RAIN_EDGES[5] + RAIN_EDGES[6]) / 2;
const STORM = { west: -60, south: -26, east: -44, north: -10 };
/** A `size`² rate grid, `rate(x, y)` inside [from, to) on both axes and dry elsewhere. */
function rateGrid(size: number, from: number, to: number, rate: (x: number, y: number) => number) {
  const rates = new Float32Array(size * size);
  for (let y = from; y < to; y++) for (let x = from; x < to; x++) rates[y * size + x] = rate(x, y);
  return rates;
}

describe('decoupled rain-edge (#1 inner vignette cuff + dry halo), smooth cloud cover & adversarial lifecycle guards', () => {
  it('returns zero active wet cells, no cuff, and an empty contour set when the viewport is dry', () => {
    const field = precipFieldFromRates(new Float32Array(16 * 16), 16, 16, { west: -60, south: -25, east: -45, north: -10 }, 'dry');
    const cuff = new Uint8ClampedArray(16 * 16 * 4), styles = themeOption('classic');
    expect(field.maxMmh).toBe(0);
    expect(field.wetIndices.length).toBe(0);
    expect(samplePrecipMmh(field, -52, -16)).toBe(0);
    expect(renderRainInnerVignetteRgba(field, styles, cuff)).toBe(false);
    expect(buildRainContourGeoJson(field).features).toHaveLength(0);
  });

  it('short-circuits cuff upload when 100% of crop cells are uniformly inside a rain shield', () => {
    const field = precipFieldFromRates(new Float32Array(24 * 24).fill(SQUALL_MMH), 24, 24, { west: 43, south: 39, east: 46, north: 42 }, 'all-wet');
    expect(renderRainInnerVignetteRgba(field, themeOption('classic'), new Uint8ClampedArray(24 * 24 * 4))).toBe(false);
  });

  it('anchors clouds and rain cuffs above av-hillshade-top and below vector lines and labels', () => {
    const layers = new Set(['av-hillshade-top', 'waterway', 'road_major_motorway', 'aero-strip', 'place-city']);
    const fakeMap = { getLayer: (id: string) => (layers.has(id) ? { id } : undefined) };
    expect(cloudRasterBeforeId(fakeMap as never)).toBe('waterway');
    expect(rainCuffBeforeId(fakeMap as never)).toBe('waterway');
    expect(ridgeBeforeId(fakeMap as never)).toBe('waterway');
    expect(weatherContourBeforeId(fakeMap as never)).toBe('aero-strip');
    layers.add('av-rain-cuff');
    expect(cloudRasterBeforeId(fakeMap as never)).toBe('av-rain-cuff');
    expect(ridgeBeforeId(fakeMap as never)).toBe('av-rain-cuff');
    layers.add('av-sky-clouds');
    expect(ridgeBeforeId(fakeMap as never)).toBe('av-sky-clouds');
  });

  it('preserves dual-polarity outer casing + inner rim contrast in every theme', () => {
    for (const theme of MAP_THEMES) {
      const pair = rainContourStrokePair(themeOption(theme));
      expect(pair.haloColor).not.toBe(pair.showerColor);
    }
  });

  it('scales droplet tier, streak size, fall speed, and opacity monotonically with rainfall mm/h', () => {
    const [drizzle, shower, downpour, squall] = [0.4, 2.5, 7.0, 18.0].map(rainVisualProfileForMmh);
    expect([drizzle.tier, shower.tier, downpour.tier, squall.tier]).toEqual([0, 1, 2, 3]);
    expect(drizzle.speedPxPerSec).toBeLessThan(shower.speedPxPerSec);
    expect(shower.speedPxPerSec).toBeLessThan(downpour.speedPxPerSec);
    expect(downpour.speedPxPerSec).toBeLessThan(squall.speedPxPerSec);
    expect(drizzle.scale).toBeLessThan(shower.scale);
    expect(shower.scale).toBeLessThan(downpour.scale);
    expect(downpour.scale).toBeLessThan(squall.scale);
    expect(drizzle.alpha).toBeLessThan(squall.alpha);
  });

  it('renders #1 Asymmetric Inner Vignette Cuff strictly inside wet cells while fading to 0% in the storm interior', () => {
    const size = 48, field = precipFieldFromRates(rateGrid(size, 8, 40, () => SQUALL_MMH), size, size, STORM, 'storm');
    const cuff = new Uint8ClampedArray(size * size * 4);
    expect(renderRainInnerVignetteRgba(field, themeOption('classic'), cuff)).toBe(true);
    expect(cuff[(2 * size + 2) * 4 + 3]).toBe(0);
    expect(cuff[(9 * size + 24) * 4 + 3]!).toBeGreaterThan(45);
    expect(cuff[(24 * size + 24) * 4 + 3]).toBe(0);
    expect(buildRainContourGeoJson(field).features.length).toBeGreaterThan(0);
  });

  it('renders missing coverage distinct from dry 0 mm/h without bleeding a rain cuff across an invalid stripe', () => {
    const size = 32;
    const rates = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (x < 12) rates[y * size + x] = SQUALL_MMH;
        else if (x < 18) rates[y * size + x] = Number.NaN;
        else rates[y * size + x] = 0;
      }
    }
    const field = precipFieldFromRates(rates, size, size, STORM, 'striped');
    for (const theme of ['classic', 'slate'] as const) {
      const cuff = new Uint8ClampedArray(size * size * 4);
      expect(renderRainInnerVignetteRgba(field, themeOption(theme), cuff)).toBe(true);
      // Wet edge adjacent to the invalid stripe gets no fake dry-boundary cuff.
      expect(cuff[(16 * size + 11) * 4 + 3]).toBe(0);
      // Invalid stripe has visible neutral hatch alpha (> 0), distinct from transparent dry cells (0).
      expect(cuff[(16 * size + 15) * 4 + 3]!).toBeGreaterThan(0);
      expect(cuff[(16 * size + 16) * 4 + 3]!).toBeGreaterThan(cuff[(16 * size + 15) * 4 + 3]!);
      // Valid dry cells stay 100% transparent.
      expect(cuff[(16 * size + 24) * 4 + 3]).toBe(0);
    }
    // Even an all-dry field with missing cells renders the missing region.
    const dryWithHole = new Float32Array(16 * 16);
    dryWithHole[8 * 16 + 8] = Number.NaN;
    const dryField = precipFieldFromRates(dryWithHole, 16, 16, STORM, 'dry-hole');
    const dryCuff = new Uint8ClampedArray(16 * 16 * 4);
    expect(renderRainInnerVignetteRgba(dryField, themeOption('classic'), dryCuff)).toBe(true);
    expect(dryCuff[(8 * 16 + 8) * 4 + 3]!).toBeGreaterThan(0);
    expect(dryCuff[(0 * 16 + 0) * 4 + 3]).toBe(0);
  });

  it('concentrates viewport spawn weight onto heavy convective cores and extracts shower/squall contours', () => {
    const rates = rateGrid(32, 6, 26, (x, y) => x >= 13 && x < 19 && y >= 13 && y < 19 ? SQUALL_MMH : LIGHT_MMH);
    const field = precipFieldFromRates(rates, 32, 32, STORM, 'storm'), dist = buildViewportSpawnDistribution(field, STORM);
    expect(dist.peakVisibleMmh).toBeGreaterThan(10);
    expect(dist.visibleWetFraction).toBeGreaterThan(0.2);
    expect(dist.cdf[dist.cdf.length - 1]).toBeCloseTo(1, 5);
    const tiers = new Set(buildRainContourGeoJson(field).features.map(f => f.properties.tier));
    expect(tiers.has('shower')).toBe(true);
    expect(tiers.has('squall')).toBe(true);
  });

  it('renders low overcast as neutral shadow while keeping 100% high thin cirrus airy and bright over Classic lift', () => {
    const cols = 16, rows = 16;
    const cover = (_: unknown, i: number) => {
      const dx = (i % cols - 7.5) / 5, dy = (Math.floor(i / cols) - 7.5) / 5;
      return Math.max(0, 0.94 - (dx * dx + dy * dy) * 0.45);
    };
    const total = Float32Array.from({ length: cols * rows }, cover);
    const lowOvcField: SynopticField = {
      id: 'yerevan-low-ovc', buildId: 'b1', frame: 'f0', west: 44.3, south: 40.0, east: 44.8, north: 40.5, cols, rows,
      total, low: Float32Array.from({ length: cols * rows }, (_, i) => cover(_, i) * 0.88), mslp: new Float32Array(cols * rows), hasClouds: true, hasMslp: false
    };
    const w = 64, h = 48, rgba = new Uint8ClampedArray(w * h * 4), centerOff = (24 * w + 32) * 4;
    renderSmoothCloudRgba(lowOvcField, 'sunlit-veil', false, rgba, w, h);
    expect(rgba[centerOff + 3]!).toBeGreaterThan(60);
    expect(Math.abs(rgba[centerOff + 3]! - rgba[centerOff + 7]!)).toBeLessThan(25);
    const cirrusField: SynopticField = {
      ...lowOvcField, id: 'yerevan-high-cirrus', total: new Float32Array(cols * rows).fill(0.95), low: new Float32Array(cols * rows).fill(0)
    };
    const cirrusRgba = new Uint8ClampedArray(w * h * 4);
    renderSmoothCloudRgba(cirrusField, 'sunlit-veil', false, cirrusRgba, w, h);
    expect(cirrusRgba[centerOff]!).toBeGreaterThan(215);
    expect(cirrusRgba[centerOff + 3]!).toBeLessThanOrEqual(54);
    const contours = buildCloudContourGeoJson(lowOvcField);
    expect(contours.features.some(f => f.properties.tier === 'broken')).toBe(true);
    expect(contours.features.some(f => f.properties.tier === 'overcast')).toBe(true);
  });

  it('uses scale-adaptive viewport quantization so zoomed-in local views (e.g. Yerevan 2 mi) resample crisp local grids', () => {
    const regional = { west: 38, south: 35, east: 50, north: 45 }, yerevanLocal = { west: 44.42, south: 40.12, east: 44.72, north: 40.48 };
    const localBox = scaleAdaptiveSampleBox(yerevanLocal, false);
    expect(localBox.east - localBox.west).toBeLessThan(1.0);
    expect(synopticFieldCoversView(regional, yerevanLocal)).toBe(false);
  });

  it('keeps RainAnimator completely idle when dry or hidden', () => {
    const rafSpy = vi.fn(() => 1);
    vi.stubGlobal('requestAnimationFrame', rafSpy);
    try {
      const fakeMap = { on: vi.fn(), off: vi.fn(), getCenter: () => ({ lng: -52, lat: -16 }) };
      const animator = new RainAnimator(fakeMap as never, { darkChrome: false, opacity: 0.6, visible: true });
      const dry = precipFieldFromRates(new Float32Array(8 * 8), 8, 8, { west: -60, south: -20, east: -50, north: -10 });
      animator.setField(dry);
      expect(rafSpy).not.toHaveBeenCalled();
      animator.destroy();
    } finally {
    }
  });

  it('caps RainAnimator at 30 fps across refresh rates and redraws immediately on moveend', () => {
    const run = (periodMs: number, jitterMs: number, frames: number, moving = false) => {
      const callbacks: FrameRequestCallback[] = [];
      const listeners = new Map<string, () => void>();
      let isMoving = moving;
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => callbacks.push(cb));
      vi.stubGlobal('cancelAnimationFrame', vi.fn());
      vi.stubGlobal('window', { devicePixelRatio: 1, matchMedia: () => ({ matches: false }) });
      vi.stubGlobal('document', {
        hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
        createElement: () => ({ setAttribute: vi.fn(), getBoundingClientRect: () => ({ width: 800, height: 600 }), getContext: () => ({}), remove: vi.fn() })
      });
      vi.spyOn(performance, 'now').mockReturnValue(1_000);
      const dts: number[] = [];
      const draw = vi.spyOn(RainAnimator.prototype as unknown as { drawFrame(dt: number): void }, 'drawFrame').mockImplementation(dt => void dts.push(dt));
      try {
        const map = {
          getCanvasContainer: () => ({ appendChild: vi.fn() }), getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }),
          on: vi.fn((ev: string, fn: () => void) => listeners.set(ev, fn)), off: vi.fn(),
          isMoving: () => isMoving,
          getBounds: () => ({ getWest: () => 44.1, getEast: () => 44.9, getSouth: () => 40.1, getNorth: () => 40.9 })
        };
        const animator = new RainAnimator(map as never, { darkChrome: false, opacity: 0.8, visible: true });
        animator.setField(precipFieldFromRates(new Float32Array(16 * 16).fill(5), 16, 16, { west: 44, south: 40, east: 45, north: 41 }, 'wet'));
        // Vsync timestamps with a deterministic ±jitter; the first one lands just before `performance.now()`.
        for (let i = 0; i < frames; i++) callbacks.shift()!(999 + i * periodMs + jitterMs * Math.sin(i * 2.3));
        const drawsBeforeEnd = draw.mock.calls.length;
        // Verify immediate redraw on the very next rAF after moveend.
        let drewAfterMoveEnd = false;
        if (moving) {
          isMoving = false;
          listeners.get('moveend')?.();
          callbacks.shift()!(999 + frames * periodMs + 4);
          drewAfterMoveEnd = draw.mock.calls.length === drawsBeforeEnd + 1;
        }
        animator.destroy();
        return { draws: drawsBeforeEnd, dts, drewAfterMoveEnd };
      } finally {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
      }
    };
    // 2 s at each refresh rate: 60 ± 1 draws (30 fps cap).
    for (const [hz, jitterMs] of [[60, 2], [90, 1], [120, 1], [144, 0.5]]) {
      const res = run(1000 / hz, jitterMs, 2 * hz);
      expect(res.draws, `${hz} Hz`).toBeGreaterThanOrEqual(59);
      expect(res.draws, `${hz} Hz`).toBeLessThanOrEqual(61);
      // Skipped frames still advance the simulation: dt spans the whole gap.
      expect(res.dts.slice(1).every(dt => dt >= 0.004 && dt <= 0.045), `${hz} Hz`).toBe(true);
    }
    // Keeps 30 fps registration while panning and redraws immediately on moveend.
    const moved = run(1000 / 60, 1, 120, true);
    expect(moved.draws).toBeGreaterThanOrEqual(59);
    expect(moved.draws).toBeLessThanOrEqual(61);
    expect(moved.drewAfterMoveEnd).toBe(true);
  });

  it('deconflicts isobar low centers from crimson thermal lift and separates Chart Topo isobars from purple borders', () => {
    const chart = THEME_OPTIONS.find(t => t.id === 'chart')!;
    expect(chart.isobar.majorColor).toContain('11, 56, 68');
    for (const opt of THEME_OPTIONS.filter(option => !option.darkChrome)) expect(opt.isobar.lowColor).not.toMatch(/#9f1239|#b91c1c|#991b1b/i);
  });

  it('skips redundant setData, updateImage, and setPaintProperty calls on cached cloud & isobar scrubs', () => {
    const sources = new Map<string, { updateImage?: ReturnType<typeof vi.fn>; setData?: ReturnType<typeof vi.fn> }>();
    const layers = new Set<string>(), setPaintProperty = vi.fn(), setLayoutProperty = vi.fn();
    const map = {
      getZoom: () => 7, getSource: (id: string) => sources.get(id), removeSource: (id: string) => sources.delete(id),
      addSource: (id: string, spec: { type: string }) => sources.set(id, spec.type === 'image' ? { updateImage: vi.fn() } : { setData: vi.fn() }),
      getLayer: (id: string) => layers.has(id), addLayer: (spec: { id: string }) => layers.add(spec.id), removeLayer: (id: string) => layers.delete(id),
      setPaintProperty, setLayoutProperty
    } as unknown as MapLibreMap;
    const mslp = Float32Array.from({ length: 48 }, (_, i) => 1008 + (i % 8) * 2.2);
    const field: SynopticField = {
      id: 'b1:f0:box:cp', buildId: 'b1', frame: 'f0', cols: 8, rows: 6, west: 43.5, south: 39.5, east: 46.0, north: 41.2,
      total: new Float32Array(48).fill(0.8), low: new Float32Array(48).fill(0.75), mslp, hasClouds: true, hasMslp: true
    };
    const styles = themeOption('stone'), iso = new IsobarLayerController(map);
    iso.paint(field, styles.isobar, true);
    const lineSetData = sources.get('av-isobars-lines')!.setData!;
    const paintCalls = setPaintProperty.mock.calls.length, layoutCalls = setLayoutProperty.mock.calls.length;
    // Repainting the same field and zoom (or zooming within z >= 4.3) writes nothing.
    iso.paint(field, styles.isobar, true);
    expect(lineSetData).toHaveBeenCalledTimes(0);
    expect(setPaintProperty.mock.calls.length).toBe(paintCalls);
    expect(setLayoutProperty.mock.calls.length).toBe(layoutCalls);
    {
      vi.stubGlobal('ImageData', class { readonly data: Uint8ClampedArray; constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); } });
      const clouds = new CloudLayerController(map, true);
      clouds.paint(field, styles, 0.7, true);
      const updateImg = sources.get('av-sky-clouds')?.updateImage, contourSetData = sources.get('av-cloud-contours')?.setData;
      const uCount = updateImg?.mock.calls.length ?? 0, cCount = contourSetData?.mock.calls.length ?? 0, pCount = setPaintProperty.mock.calls.length;
      clouds.paint(field, styles, 0.7, true);
      expect(updateImg?.mock.calls.length ?? 0).toBe(uCount);
      expect(contourSetData?.mock.calls.length ?? 0).toBe(cCount);
      expect(setPaintProperty.mock.calls.length).toBe(pCount);
      clouds.clear();
    }
    iso.clear();
  });

  it('projects hundreds of raindrops with <= 4 calibrated map.project probes per frame in flat Mercator view', () => {
    const w = 64, h = 64;
    const field = precipFieldFromRates(new Float32Array(w * h).fill(15), w, h, { west: 44, south: 40, east: 45, north: 41 }, 'rain-perf');
    expect(field.wetIndices.length).toBeGreaterThan(0);
    const mercY = (lat: number) => Math.asinh(Math.tan(lat * Math.PI / 180));
    const centerLon = 44.5, centerLat = 40.5, centerMy = mercY(centerLat);
    const projectSpy = vi.fn(([lon, lat]: [number, number]) => ({ x: 400 + (lon - centerLon) * 600, y: 300 + (centerMy - mercY(lat)) * 600 * (180 / Math.PI) }));
    const fakeCtx = {
      setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), arc: vi.fn(), ellipse: vi.fn(),
      closePath: vi.fn(), fill: vi.fn(), stroke: vi.fn(), drawImage: vi.fn(), createLinearGradient: () => ({ addColorStop: vi.fn() }),
      lineCap: 'round', lineWidth: 1, strokeStyle: '#fff', fillStyle: '#fff', globalAlpha: 1
    };
    const origDoc = globalThis.document, origWin = globalThis.window, origOffscreen = globalThis.OffscreenCanvas;
    vi.stubGlobal('OffscreenCanvas', class { getContext() { return fakeCtx; } });
    // A static reduced-motion draw runs drawFrame(0) synchronously.
    vi.stubGlobal('window', { devicePixelRatio: 1, matchMedia: () => ({ matches: true }) });
    vi.stubGlobal('document', {
      hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
      createElement: () => ({
        className: '', style: { cssText: '' }, width: 800, height: 600, setAttribute: vi.fn(),
        getBoundingClientRect: () => ({ width: 800, height: 600 }), getContext: () => fakeCtx, remove: vi.fn()
      })
    });
    try {
      const host = { appendChild: vi.fn() };
      const map = {
        getCanvasContainer: () => host, getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }), getCenter: () => ({ lng: centerLon, lat: centerLat }),
        getBounds: () => ({ getWest: () => 44.1, getEast: () => 44.9, getSouth: () => 40.1, getNorth: () => 40.9 }),
        project: projectSpy, on: vi.fn(), off: vi.fn()
      } as unknown as MapLibreMap;
      const animator = new RainAnimator(map, { darkChrome: false, opacity: 0.8, visible: true });
      projectSpy.mockClear();
      animator.setField(field);
      // Many raindrops drawn with only four calibration probes.
      expect(fakeCtx.drawImage.mock.calls.length).toBeGreaterThan(50);
      expect(projectSpy.mock.calls.length).toBe(4);
      // A stationary redraw reuses the cached Mercator projector.
      projectSpy.mockClear();
      animator.setOpacity(0.75);
      expect(projectSpy.mock.calls.length).toBe(0);
      animator.destroy();
    } finally {
      vi.stubGlobal('document', origDoc);
      vi.stubGlobal('window', origWin);
      vi.stubGlobal('OffscreenCanvas', origOffscreen);
    }
  });

  it('pauses RainAnimator without clearing data or leaking rAF loops, respecting document.hidden and prefers-reduced-motion', () => {
    let nextRafId = 1;
    const activeRafs = new Map<number, FrameRequestCallback>();
    const cancelledIds: number[] = [];
    const docListeners = new Map<string, () => void>();
    const mapListeners = new Map<string, () => void>();
    let reducedMotion = false;
    const fakeDoc = {
      hidden: false,
      addEventListener: vi.fn((ev: string, fn: () => void) => docListeners.set(ev, fn)),
      removeEventListener: vi.fn((ev: string) => docListeners.delete(ev)),
      createElement: () => ({
        className: '', width: 800, height: 600, setAttribute: vi.fn(),
        getBoundingClientRect: () => ({ width: 800, height: 600 }),
        getContext: () => ({ setTransform: vi.fn(), clearRect: clearRectSpy }),
        remove: vi.fn()
      })
    };
    const clearRectSpy = vi.fn();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      activeRafs.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      cancelledIds.push(id);
      activeRafs.delete(id);
    });
    vi.stubGlobal('window', { devicePixelRatio: 1, matchMedia: () => ({ matches: reducedMotion }) });
    vi.stubGlobal('document', fakeDoc);
    vi.spyOn(performance, 'now').mockReturnValue(1_000);
    const draw = vi.spyOn(RainAnimator.prototype as unknown as { drawFrame(dt: number): void }, 'drawFrame').mockImplementation(() => {});
    try {
      const map = {
        getCanvasContainer: () => ({ appendChild: vi.fn() }),
        getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }),
        on: vi.fn((ev: string, fn: () => void) => mapListeners.set(ev, fn)),
        off: vi.fn(),
        isMoving: () => false,
        getBounds: () => ({ getWest: () => 44.1, getEast: () => 44.9, getSouth: () => 40.1, getNorth: () => 40.9 })
      };
      const animator = new RainAnimator(map as never, { darkChrome: false, opacity: 0.8, visible: true });
      const wet = precipFieldFromRates(new Float32Array(16 * 16).fill(5), 16, 16, { west: 44, south: 40, east: 45, north: 41 }, 'wet');
      animator.setField(wet);
      expect(activeRafs.size).toBe(1);

      // Run one tick to confirm live animation is active.
      const [[firstId, firstCb]] = [...activeRafs.entries()];
      activeRafs.delete(firstId);
      firstCb(1_040);
      expect(draw).toHaveBeenCalledTimes(1);
      expect(activeRafs.size).toBe(1);

      // Pausing cancels the pending rAF without clearing the canvas or dropping the field.
      clearRectSpy.mockClear();
      animator.setPaused(true);
      expect(activeRafs.size).toBe(0);
      expect(cancelledIds.length).toBeGreaterThanOrEqual(1);
      expect(clearRectSpy).not.toHaveBeenCalled();

      // Scrubbing to another wet field while paused clears the stale canvas without restarting rAF.
      const wet2 = precipFieldFromRates(new Float32Array(16 * 16).fill(8), 16, 16, { west: 44, south: 40, east: 45, north: 41 }, 'wet-2');
      animator.setField(wet2);
      expect(clearRectSpy).toHaveBeenCalledTimes(1);
      expect(activeRafs.size).toBe(0);

      // Visibility change back to visible while still occluded does not restart the loop.
      fakeDoc.hidden = true;
      docListeners.get('visibilitychange')?.();
      fakeDoc.hidden = false;
      docListeners.get('visibilitychange')?.();
      expect(activeRafs.size).toBe(0);

      // Resuming schedules exactly one rAF loop and does not duplicate on repeated calls.
      animator.setPaused(false);
      animator.setPaused(false);
      expect(activeRafs.size).toBe(1);
      const [[resumedId, resumedCb]] = [...activeRafs.entries()];
      activeRafs.delete(resumedId);
      resumedCb(1_100);
      expect(draw).toHaveBeenCalledTimes(2);
      expect(activeRafs.size).toBe(1);

      // Resuming while tab is hidden stays stopped until visibility returns.
      animator.setPaused(true);
      fakeDoc.hidden = true;
      animator.setPaused(false);
      expect(activeRafs.size).toBe(0);
      fakeDoc.hidden = false;
      docListeners.get('visibilitychange')?.();
      expect(activeRafs.size).toBe(1);

      // Under prefers-reduced-motion, paused suppresses static draws; unpausing draws once without rAF.
      animator.setPaused(true);
      expect(activeRafs.size).toBe(0);
      reducedMotion = true;
      draw.mockClear();
      animator.setOpacity(0.7);
      mapListeners.get('moveend')?.();
      expect(draw).not.toHaveBeenCalled();
      expect(activeRafs.size).toBe(0);

      animator.setPaused(false);
      expect(draw).toHaveBeenCalledTimes(1);
      expect(draw).toHaveBeenCalledWith(0);
      expect(activeRafs.size).toBe(0);

      animator.destroy();
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
});
