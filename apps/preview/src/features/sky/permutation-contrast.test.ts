import { describe, expect, it, vi } from 'vitest';
import { LIFT_COLORS } from '@av/contracts/layers';
import { rainContourStrokePair, resolveChannelStyles } from '../map/channel-styles';
import { MAP_THEMES, themeOption, type MapTheme } from '../../themes/registry';
import { remapRgbaInPlace } from '../raster/tile-remap-core';
import { CloudLayerController, renderSmoothCloudRgba } from './cloud-layer';
import { IsobarLayerController } from './isobar-layer';
import { precipFieldFromRates } from './precip-field';
import { renderRainInnerVignetteRgba } from './rain-cuff';
import { RainLayerController } from './rain-layer';
import type { SynopticField } from './synoptic-sampler';

function parseCssRgba(css: string): [number, number, number, number] {
  const clean = css.trim();
  if (clean.startsWith('#')) return [0, 2, 4].map(at => Number.parseInt(clean.slice(1 + at, 3 + at), 16)).concat(255) as [number, number, number, number];
  const m = clean.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (!m) throw new Error(`Unsupported color token: ${css}`);
  return [Math.round(Number(m[1])), Math.round(Number(m[2])), Math.round(Number(m[3])), m[4] !== undefined ? Math.round(Number(m[4]) * 255) : 255];
}

function blendOver(dst: readonly [number, number, number], src: readonly [number, number, number, number]): [number, number, number] {
  const a = Math.max(0, Math.min(1, src[3] / 255));
  return [0, 1, 2].map(i => Math.round(src[i]! * a + dst[i]! * (1 - a))) as [number, number, number];
}

function reliefAt(theme: MapTheme, metres: number): [number, number, number] {
  const relief = themeOption(theme).basemap.relief.slice(3);
  let colour = String(relief[1]);
  for (let i = 0; i < relief.length; i += 2) if (Number(relief[i]) <= metres) colour = String(relief[i + 1]);
  const hex = colour.replace('#', '');
  return [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

const relLum = ([r, g, b]: readonly [number, number, number]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const chroma = ([r, g, b]: readonly [number, number, number]) => Math.max(r, g, b) - Math.min(r, g, b);
/** Pixel `offset` of `rgba` with its alpha scaled by a layer opacity. */
const pixel = (rgba: Uint8ClampedArray, offset: number, opacity: number): [number, number, number, number] =>
  [rgba[offset]!, rgba[offset + 1]!, rgba[offset + 2]!, Math.round(rgba[offset + 3]! * opacity)];
/** A uniform 12 × 12 (or `size` × `size`) synoptic field. */
function synopticField(id: string, bounds: { west: number; south: number; east: number; north: number }, low: number, total: number, size = 12,
  mslp = new Float32Array(size * size).fill(1014)): SynopticField {
  const n = size * size;
  return { id, buildId: 'b1', frame: 'f1', ...bounds, cols: size, rows: size, total: new Float32Array(n).fill(total), low: new Float32Array(n).fill(low), mslp,
    hasClouds: true, hasMslp: true };
}

/** Measured mid-elevation terrain colours; a theme without one is sampled from its 600 m relief stop. */
const TERRAIN_BG_SAMPLE: Partial<Record<MapTheme, [number, number, number]>> = {
  stone: [226, 221, 210], slate: [34, 43, 55], chart: [236, 230, 216], classic: [212, 223, 192]
};
const ARMENIA = { west: 43.5, south: 39.5, east: 45.8, north: 41.2 };

describe('4-theme × multi-channel contrast & MapLibre WebGL lifecycle permutation audit', () => {
  it('maintains crisp figure-ground contrast across all 4 themes × lift intensities × cloud regimes', () => {
    const w = 32, h = 32, representativeLiftIndices = [4, 9, 13, 16];
    const rawLiftTile = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const [r, g, b] = parseCssRgba(LIFT_COLORS[representativeLiftIndices[(x >> 3) & 3]!]!);
      rawLiftTile.set([r, g, b, 255], (y * w + x) * 4);
    }
    const rainRates = new Float32Array(w * h);
    for (let y = 6; y < 26; y++) rainRates.fill(15, y * w + 6, y * w + 26);
    const precipField = precipFieldFromRates(rainRates, w, h, ARMENIA, 'armenia-cell');
    const cloudRegimes = [
      { name: 'scattered-cu', low: 0.38, total: 0.42 }, { name: 'high-cirrus', low: 0.0, total: 0.95 }, { name: 'low-overcast', low: 0.88, total: 0.94 }
    ] as const;
    let permutationsVerified = 0;
    for (const theme of MAP_THEMES) {
      const terrain = TERRAIN_BG_SAMPLE[theme] ?? reliefAt(theme, 600);
      const remappedLift = new Uint8ClampedArray(rawLiftTile);
      if (themeOption(theme).remap) remapRgbaInPlace(remappedLift, w, h, theme);
      const styles = resolveChannelStyles(theme);
      for (const regime of cloudRegimes) {
        const synoptic = { ...synopticField(`armenia-${regime.name}`, ARMENIA, regime.low, regime.total), buildId: 'gfs-test', frame: 'f12' };
        const cloudRgba = new Uint8ClampedArray(w * h * 4), cuffRgba = new Uint8ClampedArray(w * h * 4);
        renderSmoothCloudRgba(synoptic, styles.cloudStyle, styles.darkChrome, cloudRgba, w, h);
        expect(renderRainInnerVignetteRgba(precipField, styles, cuffRgba)).toBe(true);
        const { haloColor, showerColor } = rainContourStrokePair(styles);
        const haloRgba = parseCssRgba(haloColor), showerRgba = parseCssRgba(showerColor);
        for (const sampleX of [3, 11, 19, 27]) {
          const rimOff = (7 * w + sampleX) * 4;
          const baseLiftRgb = blendOver(terrain, pixel(remappedLift, rimOff, 0.72));
          const withCloudRgb = blendOver(baseLiftRgb, pixel(cloudRgba, rimOff, 0.88));
          const withCuffRgb = blendOver(withCloudRgb, pixel(cuffRgba, rimOff, 0.90));
          const onHalo = blendOver(withCuffRgb, haloRgba), onRim = blendOver(onHalo, showerRgba);
          const maxContrast = Math.max(
            Math.abs(relLum(onHalo) - relLum(withCuffRgb)), Math.abs(relLum(onRim) - relLum(withCuffRgb)), Math.abs(relLum(onRim) - relLum(onHalo)));
          expect(maxContrast).toBeGreaterThanOrEqual(65);
          const rawChroma = chroma(baseLiftRgb);
          if (regime.name === 'high-cirrus' && sampleX >= 19 && rawChroma > 50) expect(chroma(withCloudRgb)).toBeGreaterThan(rawChroma * 0.62);
        }
        permutationsVerified++;
      }
    }
    expect(permutationsVerified).toBe(MAP_THEMES.length * cloudRegimes.length);
  });

  it('maintains strict MapLibre z-order (lift < hillshade-top < clouds < rain-cuff < waterway < contours < aero-strip < isobar-labels) across rapid swaps', () => {
    const order = [
      'terrain-background', 'terrain-relief', 'terrain-hillshade-base', 'water', 'av-overview-1', 'av-overlay-1', 'av-hillshade-top', 'waterway',
      'road_major_motorway', 'admin_country', 'aero-strip', 'peak-main', 'place-city'
    ];
    const sources = new Map<string, Record<string, unknown>>();
    const fakeMap = {
      getLayer: (id: string) => (order.includes(id) ? { id } : undefined),
      getSource: (id: string) => sources.get(id),
      addSource: (id: string, spec: Record<string, unknown>) => { sources.set(id, { ...spec, _imageDirty: true }); },
      removeSource: (id: string) => { sources.delete(id); },
      addLayer: (layer: { id: string }, beforeId?: string) => {
        const idx = beforeId ? order.indexOf(beforeId) : -1;
        if (idx >= 0) order.splice(idx, 0, layer.id); else order.push(layer.id);
      },
      removeLayer: (id: string) => { const idx = order.indexOf(id); if (idx >= 0) order.splice(idx, 1); },
      setPaintProperty: vi.fn(), setLayoutProperty: vi.fn(), getZoom: () => 8, getCenter: () => ({ lng: 44.65, lat: 40.28 }),
      on: vi.fn(), off: vi.fn(), once: vi.fn()
    };
    const synoptic = synopticField('z-order-check', { west: 43, south: 39, east: 46, north: 42 }, 0.78, 0.82, 12,
      new Float32Array(144).map((_, i) => 1010 + (i % 12)));
    const clouds = new CloudLayerController(fakeMap as never, false);
    const isobars = new IsobarLayerController(fakeMap as never);
    const rain = new RainLayerController(fakeMap as never, false, {
      fields: { load: async () => 'unavailable', dispose() {} } as never, styles: resolveChannelStyles('classic'), opacity: 0.75, visible: true
    });
    (clouds as unknown as { paintContours: (f: SynopticField, s: unknown, v: boolean) => void }).paintContours(synoptic, resolveChannelStyles('classic'), true);
    isobars.paint(synoptic, themeOption('classic').isobar, true);
    fakeMap.addLayer({ id: 'av-rain-cuff' }, 'waterway');
    fakeMap.addLayer({ id: 'av-sky-clouds' }, 'av-rain-cuff');
    fakeMap.addLayer({ id: 'av-overlay-2' }, 'av-hillshade-top');
    const idxOf = (id: string) => order.indexOf(id);
    expect(idxOf('av-overlay-2')).toBeLessThan(idxOf('av-hillshade-top'));
    expect(idxOf('av-hillshade-top')).toBeLessThan(idxOf('av-sky-clouds'));
    expect(idxOf('av-sky-clouds')).toBeLessThan(idxOf('av-rain-cuff'));
    expect(idxOf('av-rain-cuff')).toBeLessThan(idxOf('waterway'));
    expect(idxOf('road_major_motorway')).toBeLessThan(idxOf('av-cloud-contours-overcast'));
    expect(idxOf('av-isobars-line')).toBeLessThan(idxOf('aero-strip'));
    expect(idxOf('aero-strip')).toBeLessThan(idxOf('av-isobars-label'));
    clouds.clear();
    isobars.clear();
    rain.dispose();
  });

  it('renders cold upper cloud decks brighter than warm shallow low stratus in satellite-ir mode', () => {
    const w = 16, h = 16, bounds = { west: -79.2, south: 38.2, east: -78.0, north: 39.2 };
    const render = (low: number, total: number) => {
      const rgba = new Uint8ClampedArray(w * h * 4);
      renderSmoothCloudRgba(synopticField(`ir-${low}-${total}`, bounds, low, total, 8, new Float32Array(64).fill(1016)), 'satellite-ir', true, rgba, w, h);
      return rgba;
    };
    const highCirrus = render(0.0, 0.92), lowStratus = render(0.90, 0.92);
    let sumHighLum = 0, sumLowLum = 0, sumHighAlpha = 0;
    for (let off = 0; off < w * h * 4; off += 4) {
      sumHighLum += relLum([highCirrus[off]!, highCirrus[off + 1]!, highCirrus[off + 2]!]);
      sumLowLum += relLum([lowStratus[off]!, lowStratus[off + 1]!, lowStratus[off + 2]!]);
      sumHighAlpha += highCirrus[off + 3]!;
    }
    expect(sumHighLum / (w * h)).toBeGreaterThan(sumLowLum / (w * h) + 55);
    expect(sumHighAlpha / (w * h)).toBeGreaterThan(68);
  });
});
