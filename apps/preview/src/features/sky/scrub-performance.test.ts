import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { PinnedBuild } from '@av/client';
import { LIFT_COLORS } from '@av/contracts/layers';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { createPreviewStore, emptyOverlay } from '../../stores/app-store';
import { themeOption } from '../../themes/registry';
import { CloudLayerController } from './cloud-layer';
import { IsobarLayerController } from './isobar-layer';
import { precipFieldFromRates } from './precip-field';
import { RainAnimator } from './rain-animator';
import { pilotHorizonFrameOrder, SynopticSampler, type SynopticField } from './synoptic-sampler';
import { remapRgbaInPlace } from '../lift-map/palette-ramp';

interface SampleRequest { points: { lat: number; lon: number }[]; frames: readonly string[]; layers: readonly string[] }
/** A samples API answering every point and frame with `layers(request)`. */
function samplesApi(layers: (request: SampleRequest) => Record<string, { value: number | null; status?: string }>, onRequest = (_request: SampleRequest) => {}) {
  return { samples: vi.fn(async (_build: unknown, request: SampleRequest) => (onRequest(request), {
    points: request.points.map((_point, index) => ({ index, sample: { frames: request.frames.map(id => ({ id, layers: layers(request) })) } }))
  })) };
}

describe('scrub, layer-switch & pan/zoom performance invariants', () => {
  it('prioritizes +1..+8h scrub neighbors and multi-day same-hour jumps in pilotHorizonFrameOrder', () => {
    const frames = Array.from({ length: 24 }, (_, idx) => {
      const ts = new Date(Date.parse('2026-11-18T12:00:00Z') + idx * 3 * 3_600_000).toISOString();
      return { id: `f${String(idx).padStart(3, '0')}`, validTime: ts, intervalStart: ts, intervalEnd: ts };
    });
    const artifacts = frames.map(f => ({ frame: f.id, layer: 'usable-lift-agl', tilesKey: `t/${f.id}` }));
    const anchor = frames[0]!.id, order = pilotHorizonFrameOrder({ manifest: { frames, artifacts } } as unknown as PinnedBuild, anchor);
    expect(order).not.toContain(anchor);
    expect(order).toHaveLength(frames.length - 1);
    // Immediate scrub neighbors come first.
    expect(order[0]).toBe(frames[1]!.id);
    // Day +2 same-hour frame (index 16 = +48h) is promoted ahead of distant off-hour frames like index 11 (+33h).
    expect(order.indexOf(frames[16]!.id)).toBeLessThan(order.indexOf(frames[11]!.id));
  });

  it('fetches only visible synoptic channels and upgrades missing mslp-hpa in place without re-fetching clouds', async () => {
    // The fixture build expires at a fixed instant; pin the clock inside its lifetime.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T00:00:00Z'));
    onTestFinished(() => { vi.useRealTimers(); });
    const build = fixtureBuild({ mapFrameCount: 6, createdAt: '2026-11-18T00:00:00Z', expiresAt: '2026-11-25T00:00:00Z' });
    for (const layer of ['cloud-cover-total', 'cloud-cover-low', 'mslp-hpa'] as const) if (!build.manifest.layers.includes(layer)) build.manifest.layers.push(layer);
    const calls: { frames: readonly string[]; layers: readonly string[] }[] = [];
    const values = { 'cloud-cover-total': 65, 'cloud-cover-low': 40, 'mslp-hpa': 1016 };
    const sampler = new SynopticSampler(samplesApi(
      request => Object.fromEntries(request.layers.filter(layer => layer in values).map(layer => [layer, { value: values[layer as keyof typeof values] }])),
      request => calls.push({ frames: request.frames, layers: request.layers })) as never);
    const view = { west: 44.0, south: 39.8, east: 45.2, north: 40.8 };
    const frame0 = build.manifest.frames[0]!.id;

    // 1. Default state (Clouds on, Isobars off) requests only cloud layers.
    const cloudOnly = await sampler.load(build, frame0, view, { needClouds: true, needMslp: false });
    expect(cloudOnly).not.toBeNull();
    expect(cloudOnly!.hasClouds).toBe(true);
    expect(cloudOnly!.hasMslp).toBe(false);
    expect(calls[0]!.layers).toEqual(['cloud-cover-total', 'cloud-cover-low']);

    // 2. A local pan inside the padded box hits the cache with no request.
    const pannedView = { west: 44.15, south: 39.88, east: 45.35, north: 40.88 };
    expect(sampler.findCached(build, frame0, pannedView, { needClouds: true, needMslp: false })).toBe(cloudOnly);
    expect(calls).toHaveLength(1);

    // 3. Isobars on upgrades only mslp-hpa and keeps the cloud arrays.
    const upgraded = await sampler.load(build, frame0, view, { needClouds: true, needMslp: true });
    expect(upgraded).not.toBeNull();
    expect(upgraded!.hasClouds).toBe(true);
    expect(upgraded!.hasMslp).toBe(true);
    expect(upgraded!.total[0]).toBeCloseTo(0.65, 3);
    expect(upgraded!.mslp[0]).toBeCloseTo(1016, 3);
    expect(calls[1]!.layers).toEqual(['mslp-hpa']);

    // 4. The horizon warm batches several frames per request.
    sampler.warmHorizon(build, frame0, view, { needClouds: true, needMslp: false });
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(2));
    expect(calls[2]!.frames.length).toBeGreaterThanOrEqual(2);
    sampler.dispose();

    // 5. Unavailable cloud cells stay NaN with hasClouds false, apart from a valid 0 % clear sky.
    const cloud = (value: number | null, status: string) => samplesApi(() => ({ 'cloud-cover-total': { value, status }, 'cloud-cover-low': { value, status } }));
    const unavailSampler = new SynopticSampler(cloud(null, 'unavailable') as never);
    const unavailField = await unavailSampler.load(build, frame0, view, { needClouds: true, needMslp: false });
    expect(unavailField).not.toBeNull();
    expect(unavailField!.hasClouds).toBe(false);
    expect(Number.isNaN(unavailField!.total[0]!)).toBe(true);
    expect(Number.isNaN(unavailField!.low[0]!)).toBe(true);
    unavailSampler.dispose();
    const clearSampler = new SynopticSampler(cloud(0, 'valid') as never);
    const clearField = await clearSampler.load(build, frame0, view, { needClouds: true, needMslp: false });
    expect(clearField!.hasClouds).toBe(true);
    expect(clearField!.total[0]).toBe(0);
    expect(clearField!.low[0]).toBe(0);
    clearSampler.dispose();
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

  it('produces identical RGBA output on empty and sparse tiles with ROI bounding-box culling', () => {
    const empty = new Uint8ClampedArray(64 * 64 * 4);
    remapRgbaInPlace(empty, 64, 64, 'stone');
    expect(empty.every(v => v === 0)).toBe(true);
    const sparse = new Uint8ClampedArray(64 * 64 * 4);
    const hex = LIFT_COLORS[8]!.replace('#', ''), rgba = [0, 2, 4].map(at => Number.parseInt(hex.slice(at, at + 2), 16)).concat(255);
    for (let y = 24; y < 32; y++) for (let x = 20; x < 28; x++) sparse.set(rgba, (y * 64 + x) * 4);
    remapRgbaInPlace(sparse, 64, 64, 'stone');
    // The patch interior is opaque and remapped; far corners stay 0.
    expect(sparse[(28 * 64 + 24) * 4 + 3]).toBeGreaterThan(150);
    expect(sparse[3]).toBe(0);
    expect(sparse[(63 * 64 + 63) * 4 + 3]).toBe(0);
  });

  it('skips signal notification and object allocation when store writer patch has identical values', () => {
    const store = createPreviewStore({
      intent: {
        model: 'gfs', reference: 'agl', customLayer: null, opacityChoices: {}, units: 'metric', windStyle: 'trails', windVisible: true,
        windPaused: false, windHeight: 'surface', fixedWindHeight: 0, pointHorizon: 'day', requestedTime: null
      },
      forecast: {
        build: null, selectedFrame: null, pendingModel: null, resolving: false, expired: false, mapReady: false, mapFailed: false, layers: [],
        timeZone: 'UTC', mapCenter: { lat: 40.18, lng: 44.51 }
      },
      overlay: emptyOverlay,
      wind: { status: 'ready', overview: false, displayed: true, supported: true },
      point: { open: false, location: '', busy: false, status: '', wind: '' },
      location: { message: '', detail: '', busy: false },
      notices: {
        error: '', horizon: '', hint: '', freshness: '', runAge: '', newRun: '', newRunState: 'offered', skyStatus: {}, cloudNote: '', scaleWidth: 64, scaleText: '10 km', airspaceFar: false, basemapDown: false
      }
    });
    const noticesBefore = store.view.notices.value;
    store.writer.notices({ scaleText: '10 km', error: '' });
    expect(store.view.notices.value).toBe(noticesBefore);
    const windBefore = store.view.wind.value;
    store.writer.wind({ status: 'ready', displayed: true });
    expect(store.view.wind.value).toBe(windBefore);
  });
});
