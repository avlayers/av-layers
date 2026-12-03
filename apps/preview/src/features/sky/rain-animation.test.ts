import { describe, expect, it, vi } from 'vitest';
import { RAIN_EDGES } from '@av/contracts/layers';
import { rainContourStrokePair, resolveChannelStyles } from '../map/channel-styles';
import { MAP_THEMES, THEME_OPTIONS } from '../../themes/registry';
import { buildCloudContourGeoJson, renderSmoothCloudRgba } from './cloud-layer';
import { precipFieldFromRates, samplePrecipMmh } from './precip-field';
import { RainAnimator } from './rain-animator';
import { buildRainContourGeoJson } from './rain-contours';
import { renderRainInnerVignetteRgba } from './rain-cuff';
import { buildViewportSpawnDistribution, rainVisualProfileForMmh } from './rain-spawn';
import { cloudRasterBeforeId, OwnedImageBitmapRetirer, rainCuffBeforeId, weatherContourBeforeId } from './sky-layer-order';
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
    const cuff = new Uint8ClampedArray(16 * 16 * 4), styles = resolveChannelStyles('classic');
    expect(field.maxMmh).toBe(0);
    expect(field.wetIndices.length).toBe(0);
    expect(samplePrecipMmh(field, -52, -16)).toBe(0);
    expect(renderRainInnerVignetteRgba(field, styles, cuff)).toBe(false);
    expect(buildRainContourGeoJson(field).features).toHaveLength(0);
  });

  it('short-circuits cuff upload when 100% of crop cells are uniformly inside a rain shield', () => {
    const field = precipFieldFromRates(new Float32Array(24 * 24).fill(SQUALL_MMH), 24, 24, { west: 43, south: 39, east: 46, north: 42 }, 'all-wet');
    expect(renderRainInnerVignetteRgba(field, resolveChannelStyles('classic'), new Uint8ClampedArray(24 * 24 * 4))).toBe(false);
  });

  it('retires replaced ImageBitmaps only after MapLibre ImageSource finishes uploading', () => {
    const retirer = new OwnedImageBitmapRetirer(), closeA = vi.fn(), closeB = vi.fn();
    const bmpA = { close: closeA } as unknown as ImageBitmap, bmpB = { close: closeB } as unknown as ImageBitmap;
    const imageSource = { image: bmpA as unknown, _imageDirty: true }, renderCbs: (() => void)[] = [];
    const fakeMap = { getSource: () => imageSource, once: (_event: string, cb: () => void) => { renderCbs.push(cb); } };
    retirer.present(fakeMap as never, 'av-rain-cuff', bmpA);
    expect(closeA).not.toHaveBeenCalled();
    Object.assign(imageSource, { image: bmpB, _imageDirty: true });
    retirer.present(fakeMap as never, 'av-rain-cuff', bmpB);
    expect(closeA).toHaveBeenCalledTimes(1);
    expect(closeB).not.toHaveBeenCalled();
    imageSource._imageDirty = false;
    for (const cb of renderCbs) cb();
    expect(closeB).not.toHaveBeenCalled();
    retirer.releaseAllAfterSourceRemoved();
    expect(closeB).toHaveBeenCalledTimes(1);
  });

  it('anchors clouds and rain cuffs above av-hillshade-top and below vector lines and labels', () => {
    const layers = new Set(['av-hillshade-top', 'waterway', 'road_major_motorway', 'aero-strip', 'place-city']);
    const fakeMap = { getLayer: (id: string) => (layers.has(id) ? { id } : undefined) };
    expect(cloudRasterBeforeId(fakeMap as never)).toBe('waterway');
    expect(rainCuffBeforeId(fakeMap as never)).toBe('waterway');
    expect(weatherContourBeforeId(fakeMap as never)).toBe('aero-strip');
    layers.add('av-rain-cuff');
    expect(cloudRasterBeforeId(fakeMap as never)).toBe('av-rain-cuff');
  });

  it('preserves dual-polarity outer casing + inner rim contrast in every theme', () => {
    for (const theme of MAP_THEMES) {
      const pair = rainContourStrokePair(resolveChannelStyles(theme));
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
    expect(renderRainInnerVignetteRgba(field, resolveChannelStyles('classic'), cuff)).toBe(true);
    expect(cuff[(2 * size + 2) * 4 + 3]).toBe(0);
    expect(cuff[(9 * size + 24) * 4 + 3]!).toBeGreaterThan(45);
    expect(cuff[(24 * size + 24) * 4 + 3]).toBe(0);
    expect(buildRainContourGeoJson(field).features.length).toBeGreaterThan(0);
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
    const localBox = scaleAdaptiveSampleBox(yerevanLocal);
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
      vi.unstubAllGlobals();
    }
  });

  it('deconflicts isobar low centers from crimson thermal lift and separates Chart Topo isobars from purple borders', () => {
    const chart = THEME_OPTIONS.find(t => t.id === 'chart')!;
    expect(chart.isobar.majorColor).toContain('11, 56, 68');
    for (const opt of THEME_OPTIONS.filter(option => !option.darkChrome)) expect(opt.isobar.lowColor).not.toMatch(/#9f1239|#b91c1c|#991b1b/i);
  });
});
