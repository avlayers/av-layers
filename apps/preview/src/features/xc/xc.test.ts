// @vitest-environment happy-dom
import { deflateRawSync } from 'node:zlib';
import { h, render } from 'preact';
import { signal } from '@preact/signals';
import { describe, expect, it, vi } from 'vitest';
import {
  encodeXcBearing, encodeXcKm, encodeXcTile, XC_CELL_COVERED, XC_CELL_LAND,
  XC_FRAME_DAYLIGHT, XC_FRAME_HAZARD, XC_FRAME_UNAVAILABLE, XC_POLARS
} from '@av/contracts/xc-file';
import type { PinnedBuild, PreparationBudget } from '@av/client';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { toUnitPreferences } from '../../platform/units';
import { rgbInk } from '../point/tier-colours';
import { installXcField } from './xc-field';
import { createPreviewStore } from '../../stores/app-store';
import { createStartup } from '../../app/startup';
import type { PreviewCommands } from '../../app/preview-commands';
import { routeSuggestions } from '../route/route-suggestions';
import { xcKey, xcLegend } from './xc-install';
import { sampleXcRgba, xcHtml, xcStatusFor } from './xc-status';

const metricUnits = toUnitPreferences('metric');
const imperialUnits = toUnitPreferences('imperial');

const makeBuild = (buildId: string): PinnedBuild => ({
  manifest: {
    model: 'gfs',
    buildId,
    expiresAt: '2026-12-29T00:00:00.000Z',
    frames: [
      { id: 'f001', validTime: '2026-12-27T13:00:00.000Z', intervalStart: '2026-12-27T12:00:00.000Z', intervalEnd: '2026-12-27T13:00:00.000Z' }
    ]
  },
  expiresAtMs: Date.parse('2026-12-29T00:00:00.000Z')
} as unknown as PinnedBuild);

describe('XC reach Field & status formatting', () => {
  it('keeps wing labels in sync without sharing ids or callbacks between the key and route', () => {
    const intent = { ...createPreviewStore(createStartup('', null, false).initial).view.intent.value, xcPolar: 'pg-club' as const };
    const setXcPolar = vi.fn(), onPolar = vi.fn();
    const host = document.createElement('div');
    render([
      h(xcKey(intent).Ctrl, { intent, commands: { setXcPolar } as unknown as PreviewCommands }),
      h(routeSuggestions.XcWingRow, { onPolar })
    ], host);
    const [key, route] = host.querySelectorAll('[role="group"][aria-label="Wing"]');
    for (const group of [key, route]) {
      expect([...group!.querySelectorAll('button')].map(button => button.getAttribute('aria-label')))
        .toEqual(['Club paraglider', 'Sport paraglider', 'Comp paraglider', 'Hang glider']);
    }
    expect(key!.querySelector('[aria-pressed="true"]')?.id).toBe('xc-pg-club');
    expect(route!.querySelector('[aria-pressed="true"]')?.textContent).toBe('Sport');
    expect(route!.querySelector('[id]')).toBeNull();
    key!.querySelector<HTMLButtonElement>('#xc-pg-comp')!.click();
    route!.querySelector<HTMLButtonElement>('[title="Hang glider"]')!.click();
    expect(setXcPolar.mock.calls).toEqual([['pg-comp']]);
    expect(onPolar.mock.calls).toEqual([['hang-glider']]);
    expect(host.querySelector('#xc-triangle [aria-hidden]')?.textContent).toBe('Δ ');
    expect(host.querySelector('#xc-day')?.getAttribute('aria-label')).toBe('Day peak');
    render(null, host);
  });

  it('maintains WCAG contrast across the distance ramp and distinguishes water, outside, approximate, and peak time', () => {
    const b = makeBuild('20261227T060000Z-00000000-0000-0000-0000-000000000001');
    expect(xcHtml({ build: b, frame: 'f001', layer: 'xc-distance', km: null, bearingDeg: null, shape: 'open', status: 'outside' }, metricUnits))
      .toContain('outside coverage');
    expect(xcHtml({ build: b, frame: 'f001', layer: 'xc-distance', km: null, bearingDeg: null, shape: 'open', status: 'unavailable' }, metricUnits))
      .toBe('<span>unavailable</span>');
    expect(xcHtml({ build: b, frame: 'f001', layer: 'xc-distance', km: null, bearingDeg: null, shape: 'open', status: 'water' }, metricUnits))
      .toBe('<span>0</span>');

    const goldHtml = xcHtml({
      build: b, frame: 'f001', layer: 'xc-distance', km: 220, bearingDeg: 90,
      shape: 'triangle', status: 'valid', approximate: true, peakTimeLabel: '14:00'
    }, metricUnits);
    expect(goldHtml).toContain('Δ ≈220 km · 14:00');
    expect(goldHtml).toContain('--swatch-ink:#0f172a');

    const violetHtml = xcHtml({
      build: b, frame: 'f001', layer: 'xc-distance', km: 105, bearingDeg: 90, shape: 'open', status: 'valid'
    }, imperialUnits);
    expect(violetHtml).toContain('65 mi E');
    expect(violetHtml).toContain('--swatch-ink:#0f172a');

    // WCAG >= 4.5:1 contrast across every integer km in 15..220
    const relLum = (r: number, g: number, bl: number) => {
      const lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(bl);
    };
    const darkFg = relLum(15, 23, 42);
    for (let k = 15; k <= 220; k++) {
      const [r, g, bl] = sampleXcRgba(k);
      const bg = relLum(r, g, bl);
      const fg = rgbInk(r, g, bl) === '#ffffff' ? 1 : darkFg;
      const ratio = (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    }

    expect(sampleXcRgba(5)[3]).toBe(0);
    expect(xcStatusFor(true, 'coarse')).toBe('Showing coarse XC overview');
    const legend = xcLegend({ units: imperialUnits, xcShape: 'triangle', xcWindow: 'day', xcPolar: 'hang-glider' });
    expect(legend.title).toContain('Triangle (mi)');
    expect(legend.cutoff).toBe('Clear: < 6 mi');
  });

  it('survives active -> inactive -> active toggling and clears stale display on build switch', async () => {
    const buildA = makeBuild('20261227T060000Z-00000000-0000-0000-0000-000000000001');
    const buildB = makeBuild('20261227T120000Z-00000000-0000-0000-0000-000000000002');
    const makeTileBytes = (b: PinnedBuild) => {
      const code = encodeXcKm(120);
      return deflateRawSync(encodeXcTile({
        model: b.manifest.model, buildId: b.manifest.buildId, z: 0, x: 0, y: 0,
        columns: 2, rows: 2, bounds: [-10, 40, 10, 50], polars: XC_POLARS,
        frames: ['f001'], activeFrames: [0],
        cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
        frameFlags: new Uint8Array(4).fill(XC_FRAME_DAYLIGHT),
        openCodes: XC_POLARS.map(() => new Uint8Array(4).fill(code)),
        closedCodes: XC_POLARS.map(() => new Uint8Array(4).fill(code))
      }));
    };
    const bytesA = makeTileBytes(buildA);

    if (typeof globalThis.ImageData === 'undefined') {
      (globalThis as unknown as { ImageData: unknown }).ImageData = class {
        readonly data: Uint8ClampedArray;
        constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
      };
    }

    const sources = new Map<string, { updateImage: ReturnType<typeof vi.fn> }>();
    const layers = new Set<string>();
    const mockMap = {
      getBounds: () => ({ getWest: () => -5, getSouth: () => 42, getEast: () => 5, getNorth: () => 48 }),
      getZoom: () => 5,
      getStyle: () => ({ layers: [] }),
      getSource: (id: string) => sources.get(id),
      addSource: (id: string) => { sources.set(id, { updateImage: vi.fn() }); },
      removeSource: (id: string) => { sources.delete(id); },
      getLayer: (id: string) => (layers.has(id) ? { id } : undefined),
      addLayer: (spec: { id: string }) => { layers.add(spec.id); },
      removeLayer: (id: string) => { layers.delete(id); },
      setPaintProperty: vi.fn(),
      isMoving: () => false,
      on: vi.fn(),
      off: vi.fn()
    } as unknown as MapLibreMap;

    let failB = false;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      if (failB) return new Response(JSON.stringify({ title: 'xc-not-ready' }), { status: 404 });
      return new Response(bytesA.slice(), { status: 200 });
    }) as typeof fetch;

    try {
      const active = signal(true), buildSig = signal<PinnedBuild | null>(buildA), frame = signal<string | null>('f001');
      const displays: unknown[] = [];
      const failures: unknown[] = [];
      const destroy = installXcField({
        map: mockMap,
        baseUrl: 'https://api.windmark.test',
        build: buildSig,
        frame,
        timeZone: signal('UTC'),
        active,
        shape: signal('open'),
        windowMode: signal('hour'),
        polar: signal('pg-sport'),
        opacity: signal(0.75),
        onDisplay: d => displays.push(d),
        onFailed: s => failures.push(s),
        onVisible: vi.fn()
      });

      await vi.waitFor(() => expect(layers.has('av-xc-distance')).toBe(true));
      // Deactivate and re-activate without throwing on null controller
      active.value = false;
      expect(layers.has('av-xc-distance')).toBe(false);
      active.value = true;
      await vi.waitFor(() => expect(layers.has('av-xc-distance')).toBe(true));

      // Switch to a new build whose XC file is 404 not-ready: stale layer & display clear immediately
      failB = true;
      buildSig.value = buildB;
      await vi.waitFor(() => expect(failures.at(-1)).toBe('not-ready'));
      expect(layers.has('av-xc-distance')).toBe(false);
      expect(displays.at(-1)).toBeNull();

      destroy();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('evaluates Day peak from a single eligible hour, preserves unavailable cells and per-wing bearings, caches same-day paints, and enforces budget leases', async () => {
    const multiFrameBuild: PinnedBuild = {
      manifest: {
        model: 'gfs',
        buildId: '20261227T060000Z-00000000-0000-0000-0000-000000000009',
        expiresAt: '2099-12-29T00:00:00.000Z',
        frames: [
          { id: 'f001', validTime: '2026-12-27T13:00:00.000Z' },
          { id: 'f002', validTime: '2026-12-27T14:00:00.000Z' },
          { id: 'f003', validTime: '2026-12-28T13:00:00.000Z' },
          { id: 'f004', validTime: '2026-12-28T14:00:00.000Z' }
        ]
      },
      expiresAtMs: Date.parse('2099-12-29T00:00:00.000Z')
    } as unknown as PinnedBuild;

    // 4 frames x 4 cells:
    // Day 1 f001 (2026-12-27 13:00): [120, 0, 120, 0] all valid -> at (45, -2) bilerp = 72 km
    // Day 1 f002 (2026-12-27 14:00): [0 (hazard), 240, 0 (hazard), 240] -> at (45, -2) near=2 is hazard
    // Day 2 f003 (2026-12-28 13:00): [0 (unavail), 160, 160, 160] -> near=0 at (48, -6) is unavailable (must never report 102.4 km)
    // Day 2 f004 (2026-12-28 14:00): [40, 40, 40, 40] valid with distinct Sport (22.5°) vs HG (315°) bearings
    const frameFlags = new Uint8Array(16).fill(XC_FRAME_DAYLIGHT);
    frameFlags[4 + 0] |= XC_FRAME_HAZARD;
    frameFlags[4 + 2] |= XC_FRAME_HAZARD;
    frameFlags[8 + 0] |= XC_FRAME_UNAVAILABLE;

    const openPlane = Uint8Array.from([
      120, 0, 120, 0,
      0, 240, 0, 240,
      0, 160, 160, 160,
      40, 40, 40, 40
    ], encodeXcKm);
    const dirCodes = XC_POLARS.map(p => new Uint8Array(16).fill(encodeXcBearing(p === 'hang-glider' ? 315 : 22.5)));
    const tileBytes = deflateRawSync(encodeXcTile({
      model: 'gfs', buildId: multiFrameBuild.manifest.buildId, z: 0, x: 0, y: 0,
      columns: 2, rows: 2, bounds: [-10, 40, 10, 50], polars: XC_POLARS,
      frames: ['f001', 'f002', 'f003', 'f004'], activeFrames: [0, 1, 2, 3],
      cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
      frameFlags,
      openCodes: XC_POLARS.map(() => openPlane),
      closedCodes: XC_POLARS.map(() => openPlane),
      dirCodes
    }));

    const updateImage = vi.fn();
    const sources = new Map<string, { updateImage: typeof updateImage }>();
    const layers = new Set<string>();
    const mockMap = {
      getBounds: () => ({ getWest: () => -5, getSouth: () => 42, getEast: () => 5, getNorth: () => 48 }),
      getZoom: () => 5,
      getStyle: () => ({ layers: [] }),
      getSource: (id: string) => sources.get(id),
      addSource: (id: string) => { sources.set(id, { updateImage }); },
      removeSource: (id: string) => { sources.delete(id); },
      getLayer: (id: string) => (layers.has(id) ? { id } : undefined),
      addLayer: (spec: { id: string }) => { layers.add(spec.id); },
      removeLayer: (id: string) => { layers.delete(id); },
      setPaintProperty: vi.fn(),
      isMoving: () => false,
      on: vi.fn(),
      off: vi.fn()
    } as unknown as MapLibreMap;

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(tileBytes.slice(), { status: 200 })) as typeof fetch;
    try {
      const frame = signal<string | null>('f001');
      const windowMode = signal<'hour' | 'day'>('hour');
      const polar = signal<'pg-sport' | 'hang-glider'>('pg-sport');
      let latestDisplay: ReturnType<Parameters<typeof installXcField>[0]['onDisplay']> extends void ? Parameters<Parameters<typeof installXcField>[0]['onDisplay']>[0] : never = null;
      const destroy = installXcField({
        map: mockMap, baseUrl: 'https://api.windmark.test',
        build: signal(multiFrameBuild), frame, timeZone: signal('UTC'),
        active: signal(true), shape: signal('open'), windowMode, polar, opacity: signal(0.8),
        onDisplay: d => { latestDisplay = d; },
        onFailed: vi.fn(), onVisible: vi.fn()
      });

      await vi.waitFor(() => expect(layers.has('av-xc-distance')).toBe(true));
      expect(latestDisplay!.read(45, -2)).toMatchObject({ status: 'valid', km: 72 });
      frame.value = 'f002';
      expect(latestDisplay!.read(45, -2)).toMatchObject({ status: 'hazard', km: null });
      frame.value = 'f003';
      expect(latestDisplay!.read(48, -6)).toMatchObject({ status: 'unavailable', km: null });

      // Per-wing bearings differ between pg-sport (22.5°) and hang-glider (315°)
      frame.value = 'f004';
      expect(latestDisplay!.read(45, 0)?.bearingDeg).toBe(22.5);
      polar.value = 'hang-glider';
      expect(latestDisplay!.read(45, 0)?.bearingDeg).toBe(315);

      // Day peak on Day 1 at (45, -2) picks 13:00 (72 km), never blending 14:00's 240 km neighbors into 168 km
      polar.value = 'pg-sport';
      frame.value = 'f001';
      windowMode.value = 'day';
      expect(latestDisplay!.read(45, -2)).toMatchObject({ status: 'valid', km: 72, peakTimeLabel: '13:00' });

      // Scrubbing frames on the same calendar day in 'day' mode reuses the uploaded image (0 redundant updateImage calls)
      const uploadsBeforeScrub = updateImage.mock.calls.length;
      frame.value = 'f002';
      frame.value = 'f001';
      expect(updateImage.mock.calls.length).toBe(uploadsBeforeScrub);
      destroy();

      // Denied initial budget reservation drops tiles and reports 'failed'
      const deniedFailures: unknown[] = [];
      const deniedBudget: PreparationBudget = { reserve: () => null } as unknown as PreparationBudget;
      const destroyDenied = installXcField({
        map: mockMap, baseUrl: 'https://api.windmark.test', budget: deniedBudget,
        build: signal(multiFrameBuild), frame: signal('f001'), timeZone: signal('UTC'),
        active: signal(true), shape: signal('open'), windowMode: signal('hour'),
        polar: signal('pg-sport'), opacity: signal(0.8),
        onDisplay: vi.fn(), onFailed: s => deniedFailures.push(s), onVisible: vi.fn()
      });
      await vi.waitFor(() => expect(deniedFailures.at(-1)).toBe('failed'));
      expect(layers.has('av-xc-distance')).toBe(false);
      destroyDenied();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('Preserves Day-peak hazards and unavailable midday states over 0 km dawn frames, reports outside/offline states, and fires 0 detail fetches on hour scrubs', async () => {
    const dayBuild: PinnedBuild = {
      manifest: {
        model: 'icon-eu',
        buildId: '20261227T060000Z-00000000-0000-0000-0000-000000000019',
        expiresAt: '2099-12-29T00:00:00.000Z',
        frames: [
          { id: 'f001', validTime: '2026-12-27T05:00:00.000Z' }, // calm 0 km dawn
          { id: 'f002', validTime: '2026-12-27T11:00:00.000Z' }, // storm / unavailable midday
          { id: 'f003', validTime: '2026-12-27T15:00:00.000Z' }  // storm / unavailable afternoon
        ]
      },
      expiresAtMs: Date.parse('2099-12-29T00:00:00.000Z')
    } as unknown as PinnedBuild;

    // Cell 0 & 2: 0 km dawn + 2 hazard hours -> Day peak must report 'hazard', never 'valid' 0 km
    // Cell 1 & 3: 0 km dawn + 2 unavailable hours -> Day peak must report 'unavailable'
    const ff = new Uint8Array(12).fill(XC_FRAME_DAYLIGHT);
    for (const f of [1, 2]) {
      ff[f * 4 + 0] |= XC_FRAME_HAZARD;
      ff[f * 4 + 2] |= XC_FRAME_HAZARD;
      ff[f * 4 + 1] |= XC_FRAME_UNAVAILABLE;
      ff[f * 4 + 3] |= XC_FRAME_UNAVAILABLE;
    }
    const zeroPlane = new Uint8Array(12);
    // Provide 8 overlapping z5 detail tiles around Europe so viewport overlaps > 6 detail tiles
    const detailAddrs: number[] = [];
    for (let tx = 15; tx <= 18; tx++) {
      for (let ty = 10; ty <= 11; ty++) detailAddrs.push((tx << 8) | ty);
    }
    const ovBytes = deflateRawSync(encodeXcTile({
      model: 'icon-eu', buildId: dayBuild.manifest.buildId, z: 0, x: 0, y: 0,
      columns: 2, rows: 2, bounds: [-10, 40, 20, 55], polars: XC_POLARS,
      frames: ['f001', 'f002', 'f003'], activeFrames: [0, 1, 2],
      detailTiles: detailAddrs,
      cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
      frameFlags: ff,
      openCodes: XC_POLARS.map(() => zeroPlane),
      closedCodes: XC_POLARS.map(() => zeroPlane)
    }));

    const detailBytesByUrl = new Map<string, Uint8Array>();
    for (const addr of detailAddrs) {
      const tx = addr >> 8, ty = addr & 255;
      detailBytesByUrl.set(`/xc/5/${tx}/${ty}`, deflateRawSync(encodeXcTile({
        model: 'icon-eu', buildId: dayBuild.manifest.buildId, z: 5, x: tx, y: ty,
        columns: 2, rows: 2, bounds: [-10, 40, 20, 55], polars: XC_POLARS,
        frames: ['f001', 'f002', 'f003'], activeFrames: [0, 1, 2],
        cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
        frameFlags: ff,
        openCodes: XC_POLARS.map(() => zeroPlane),
        closedCodes: XC_POLARS.map(() => zeroPlane)
      })));
    }

    const updateImage = vi.fn();
    const sources = new Map<string, { updateImage: typeof updateImage }>();
    const layers = new Set<string>();
    const styleHandlers: Array<() => void> = [];
    const zoomMap = {
      getBounds: () => ({ getWest: () => -10, getSouth: () => 40, getEast: () => 20, getNorth: () => 55 }),
      getZoom: () => 6.2,
      getStyle: () => ({ layers: [] }),
      getSource: (id: string) => sources.get(id),
      addSource: (id: string) => { sources.set(id, { updateImage }); },
      removeSource: (id: string) => { sources.delete(id); },
      getLayer: (id: string) => (layers.has(id) ? { id } : undefined),
      addLayer: (spec: { id: string }) => { layers.add(spec.id); for (const fn of styleHandlers) fn(); },
      removeLayer: (id: string) => { layers.delete(id); },
      setPaintProperty: () => { for (const fn of styleHandlers) fn(); },
      isMoving: () => false,
      on: (ev: string, fn: () => void) => { if (ev === 'styledata') styleHandlers.push(fn); },
      off: vi.fn()
    } as unknown as MapLibreMap;

    let detailFetchCount = 0;
    let failFirstDetail = false;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.endsWith('/xc/0/0/0')) return new Response(ovBytes.slice(), { status: 200 });
      detailFetchCount++;
      if (failFirstDetail && u.endsWith('/xc/5/16/11')) {
        return new Response(JSON.stringify({ title: 'not-found' }), { status: 404 });
      }
      const match = [...detailBytesByUrl.entries()].find(([suffix]) => u.endsWith(suffix));
      return new Response((match ? match[1] : ovBytes).slice(), { status: 200 });
    }) as typeof fetch;

    try {
      const frame = signal<string | null>('f001');
      const windowMode = signal<'hour' | 'day'>('day');
      const buildSig = signal<PinnedBuild | null>(dayBuild);
      const failures: unknown[] = [];
      let latestDisplay: Parameters<Parameters<typeof installXcField>[0]['onDisplay']>[0] = null;
      const destroy = installXcField({
        map: zoomMap, baseUrl: 'https://api.windmark.test',
        build: buildSig, frame, timeZone: signal('UTC'),
        active: signal(true), shape: signal('open'), windowMode, polar: signal('pg-sport'), opacity: signal(0.8),
        onDisplay: d => { latestDisplay = d; },
        onFailed: s => failures.push(s),
        onVisible: vi.fn()
      });

      await vi.waitFor(() => expect(detailFetchCount).toBe(6), { timeout: 5000 });
      await vi.waitFor(() => expect(updateImage.mock.calls.length).toBe(7), { timeout: 5000 });
      // Western side (lon -8) has 0 km dawn + 2 hazard hours -> Day peak reports 'hazard'
      expect(latestDisplay!.read(48, -8)).toMatchObject({ status: 'hazard', km: null });
      // Eastern side (lon 18) has 0 km dawn + 2 unavailable hours -> Day peak reports 'unavailable'
      expect(latestDisplay!.read(48, 18)).toMatchObject({ status: 'unavailable', km: null });
      // Point outside regional model bounds reports 'outside'
      expect(latestDisplay!.read(10, -80)).toMatchObject({ status: 'outside', km: null });

      // Scrubbing timeline hours across all 3 frames at zoom 6.2 with 8 overlapping z5 tiles fires 0 extra HTTP fetches
      // AND 0 extra WebGL updateImage uploads in Day peak even when MapLibre fires 'styledata' on setPaintProperty!
      const uploadsBefore = updateImage.mock.calls.length;
      frame.value = 'f002';
      frame.value = 'f003';
      frame.value = 'f001';
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(detailFetchCount).toBe(6);
      expect(updateImage.mock.calls.length).toBe(uploadsBefore);

      // Offline pack (`fromDevice: true`) clears raster and reports `'offline'`
      expect(xcStatusFor(true, 'offline')).toBe('Offline: XC reach unavailable');
      buildSig.value = { ...dayBuild, fromDevice: true } as PinnedBuild;
      expect(failures.at(-1)).toBe('offline');
      expect(layers.has('av-xc-distance')).toBe(false);
      destroy();

      // Sibling detail tile succeeding does NOT clear `'coarse'` while failed sibling tile remains in view
      failFirstDetail = true;
      const siblingFailures: unknown[] = [];
      const destroySibling = installXcField({
        map: zoomMap, baseUrl: 'https://api.windmark.test',
        build: signal(dayBuild), frame: signal('f001'), timeZone: signal('UTC'),
        active: signal(true), shape: signal('open'), windowMode: signal('hour'),
        polar: signal('pg-sport'), opacity: signal(0.8),
        onDisplay: vi.fn(), onFailed: s => siblingFailures.push(s), onVisible: vi.fn()
      });
      await vi.waitFor(() => expect(siblingFailures.at(-1)).toBe('coarse'));
      destroySibling();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('hides XC hazard hatching at night and when xcHatches is disabled, preserves daytime hazard readouts, and handles Day-peak sustained/missing states', async () => {
    expect(xcLegend({ units: metricUnits, xcShape: 'open', xcWindow: 'hour', xcPolar: 'pg-sport', xcHatches: true }).marks?.some(m => m.label === 'hazard')).toBe(true);
    expect(xcLegend({ units: metricUnits, xcShape: 'open', xcWindow: 'hour', xcPolar: 'pg-sport', xcHatches: false }).marks?.some(m => m.label === 'hazard')).toBe(false);
    // Triangle mode with hatches disabled omits `marks` entirely so LayerKey does not mount an empty div.
    expect(xcLegend({ units: metricUnits, xcShape: 'triangle', xcWindow: 'hour', xcPolar: 'pg-sport', xcHatches: false }).marks).toBeUndefined();

    const nightBuild = {
      manifest: {
        model: 'icon-eu',
        buildId: 'xc-night-1',
        expiresAt: '2026-12-29T00:00:00.000Z',
        frames: [
          { id: 'f001', validTime: '2026-12-27T02:00:00.000Z', intervalStart: '2026-12-27T01:00:00.000Z', intervalEnd: '2026-12-27T02:00:00.000Z' },
          { id: 'f002', validTime: '2026-12-27T11:00:00.000Z', intervalStart: '2026-12-27T10:00:00.000Z', intervalEnd: '2026-12-27T11:00:00.000Z' },
          { id: 'f003', validTime: '2026-12-27T12:00:00.000Z', intervalStart: '2026-12-27T11:00:00.000Z', intervalEnd: '2026-12-27T12:00:00.000Z' },
          { id: 'f004', validTime: '2026-12-27T13:00:00.000Z', intervalStart: '2026-12-27T12:00:00.000Z', intervalEnd: '2026-12-27T13:00:00.000Z' }
        ]
      },
      expiresAtMs: Date.parse('2026-12-29T00:00:00.000Z')
    } as unknown as PinnedBuild;

    const cellFlags = new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND);
    // 4 frames x 4 cells:
    // - f001 (02:00Z night): leaked DAYLIGHT|HAZARD everywhere -> suppressed in From hour and ignored in Day peak
    // - Cell 0 (48..52N, -5..5E): 1 stray daylight hazard (f002) + 2 calm 0 km daylight hours -> Day peak stays calm valid 0
    // - Cell 1 (48..52N, 5..15E): 2 daylight hazards (f002, f003) + 1 calm 0 km -> Day peak reports sustained hazard
    // - Cell 2 (42..48N, -5..5E): 2 calm 0 km daylight hours + 1 midday unavailable (f003) -> Day peak preserves unavailable
    // - Cell 3 (42..48N, 5..15E): daylight hazard on all midday frames
    const frameFlags = new Uint8Array(16).fill(XC_FRAME_DAYLIGHT);
    frameFlags.fill(XC_FRAME_DAYLIGHT | XC_FRAME_HAZARD, 0, 4); // f001 night leak
    frameFlags[4 + 0] |= XC_FRAME_HAZARD;
    frameFlags[4 + 1] |= XC_FRAME_HAZARD;
    frameFlags[8 + 1] |= XC_FRAME_HAZARD;
    frameFlags[8 + 2] |= XC_FRAME_UNAVAILABLE;
    frameFlags[4 + 3] |= XC_FRAME_HAZARD;
    frameFlags[8 + 3] |= XC_FRAME_HAZARD;
    frameFlags[12 + 3] |= XC_FRAME_HAZARD;
    const z4 = () => Array.from({ length: 4 }, () => new Uint8Array(16));
    const ovBytes = deflateRawSync(encodeXcTile({
      model: 'icon-eu', buildId: 'xc-night-1', z: 0, x: 0, y: 0, bounds: [-5, 42, 15, 52],
      columns: 2, rows: 2, frames: ['f001', 'f002', 'f003', 'f004'], activeFrames: [0, 1, 2, 3], polars: XC_POLARS,
      cellFlags, frameFlags, openCodes: z4(), closedCodes: z4()
    }));

    const updateImage = vi.fn();
    const sources = new Map<string, { updateImage: ReturnType<typeof vi.fn> }>();
    const layers = new Set<string>();
    const map = {
      getBounds: () => ({ getWest: () => -2, getSouth: () => 44, getEast: () => 12, getNorth: () => 50 }),
      getZoom: () => 5,
      getStyle: () => ({ layers: [] }),
      getSource: (id: string) => sources.get(id),
      addSource: (id: string) => { sources.set(id, { updateImage }); },
      removeSource: (id: string) => { sources.delete(id); },
      getLayer: (id: string) => (layers.has(id) ? { id } : undefined),
      addLayer: (spec: { id: string }) => { layers.add(spec.id); },
      removeLayer: (id: string) => { layers.delete(id); },
      setPaintProperty: vi.fn(),
      on: vi.fn(),
      off: vi.fn()
    } as unknown as Parameters<typeof installXcField>[0]['map'];
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response(ovBytes.slice(), { status: 200 })) as typeof fetch;
    const countNonZeroPixels = () => {
      const img = updateImage.mock.calls.at(-1)![0].image as ImageData;
      let n = 0;
      for (let i = 3; i < img.data.length; i += 4) if (img.data[i]! > 0) n++;
      return n;
    };
    try {
      const frame = signal<string | null>('f001');
      const windowMode = signal<'hour' | 'day'>('hour');
      const hatches = signal(true);
      let latestDisplay: Parameters<Parameters<typeof installXcField>[0]['onDisplay']>[0] = null;
      const destroy = installXcField({
        map, baseUrl: 'https://api.windmark.test',
        build: signal(nightBuild), frame, timeZone: signal('UTC'),
        active: signal(true), shape: signal('open'), windowMode,
        polar: signal('pg-sport'), hatches, opacity: signal(0.8),
        onDisplay: d => { latestDisplay = d; }, onFailed: vi.fn(), onVisible: vi.fn()
      });

      await vi.waitFor(() => expect(updateImage).toHaveBeenCalledTimes(1));
      // 02:00Z in Europe is night: leaked DAYLIGHT|HAZARD paints 0 hazard pixels and reads as valid 0.
      expect(countNonZeroPixels()).toBe(0);
      expect(latestDisplay!.read(45, 10)).toMatchObject({ status: 'valid', km: 0 });

      // Midday 12:00Z with hatches enabled paints hazard pixels and reads as 'hazard'.
      frame.value = 'f003';
      expect(countNonZeroPixels()).toBeGreaterThan(0);
      expect(latestDisplay!.read(45, 10)).toMatchObject({ status: 'hazard', km: null });

      // Turning xcHatches off clears visual hazard pixels while keeping daytime inspection readout as 'hazard' (Ridge contract).
      hatches.value = false;
      expect(countNonZeroPixels()).toBe(0);
      expect(latestDisplay!.read(45, 10)).toMatchObject({ status: 'hazard', km: null });

      // Day peak: ignores single stray hazard + leaked night frame (cell 0 -> valid 0),
      // reports sustained 2h daylight hazard (cell 1 -> hazard), and preserves partial missingness (cell 2 -> unavailable).
      hatches.value = true;
      windowMode.value = 'day';
      expect(latestDisplay!.read(50, 0)).toMatchObject({ status: 'valid', km: 0 });
      expect(latestDisplay!.read(50, 10)).toMatchObject({ status: 'hazard', km: null });
      expect(latestDisplay!.read(45, 0)).toMatchObject({ status: 'unavailable', km: null });
      destroy();
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
