// @vitest-environment happy-dom
import { deflateRawSync } from 'node:zlib';
import { h, render } from 'preact';
import { bytesResponse, deferred, fakeFetch } from '~tests/client-fetch';
import { waitFor } from '~tests/wait-for';
import { batch, signal } from '@preact/signals';
import { describe, expect, it, vi } from 'vitest';
import { withinGeographicBounds, type GeographicBounds } from '@av/contracts/geometry';
import {
  decodeXcBearing, decodeXcKm, encodeXcBearing, encodeXcKm, encodeXcTile, XC_CELL_COVERED, XC_CELL_LAND,
  XC_DETAIL_ZOOM, XC_FRAME_DAYLIGHT, XC_FRAME_HAZARD, XC_FRAME_UNAVAILABLE, XC_POLARS,
  xcTileAddr, xcTileBounds, type XcPolarId, type XcTile
} from '@av/contracts/xc-file';
import { createPreparationBudget, type PinnedBuild, type PreparationBudget } from '@av/client';
import * as xcClient from '@av/client/xc';
import { xcTileBytes } from '@av/client/xc-sample';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { STAR_FIELD } from '../../layers/bands';
import { toUnitPreferences } from '../../platform/units';
import { DEFAULT_THEME } from '../../themes/registry';
import { HATCH_WASH, hatchLine } from '../lift-map/lift-colour';
import { invMercY, lonNear, mercY } from '../map/mercator';
import { fieldChoice } from '../../shell/field-dock';
import { rgbInk } from '../point/tier-colours';
import { installXcField } from './xc-field';
import { createPreviewStore } from '../../stores/app-store';
import { createStartup } from '../../app/startup';
import type { PreviewCommands } from '../../app/preview-commands';
import { routeSuggestions } from '../route/route-suggestions';
import { xcKey, xcLegend } from './xc-install';
import { sampleXcRgba, XC_MIN_KM, xcHtml, xcStatusFor, type XcDisplay } from './xc-status';

const metricUnits = toUnitPreferences('metric');
const imperialUnits = toUnitPreferences('imperial');

const futureExpiresMs = () => Date.now() + 86_400_000;

const makeBuild = (buildId: string): PinnedBuild => {
  const expiresAtMs = futureExpiresMs();
  return {
    manifest: {
      model: 'gfs',
      buildId,
      expiresAt: new Date(expiresAtMs).toISOString(),
      frames: [
        { id: 'f001', validTime: '2026-12-27T13:00:00.000Z', intervalStart: '2026-12-27T12:00:00.000Z', intervalEnd: '2026-12-27T13:00:00.000Z' }
      ]
    },
    expiresAtMs
  } as unknown as PinnedBuild;
};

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
        .toEqual(['Club paraglider', 'Sport paraglider', 'Comp paraglider', 'HG: Hang glider']);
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
    expect(xcHtml({ build: b, frame: 'f001', layer: 'xc-distance', km: 540, bearingDeg: 90, shape: 'open', status: 'valid' }, metricUnits)).toContain('540+ km E');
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
      const budget = createPreparationBudget(8192);
      const destroy = installXcField({
        map: mockMap, budget,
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

      await waitFor(() => expect(layers.has('av-xc-distance')).toBe(true));
      expect(budget.used).toBeGreaterThan(0);
      // Deactivate and re-activate without throwing on null controller
      active.value = false;
      expect(layers.has('av-xc-distance')).toBe(false);
      active.value = true;
      await waitFor(() => expect(layers.has('av-xc-distance')).toBe(true));

      // Switch to a new build whose XC file is 404 not-ready: stale layer & display clear immediately
      failB = true;
      buildSig.value = buildB;
      await waitFor(() => expect(failures.at(-1)).toBe('not-ready'));
      expect(layers.has('av-xc-distance')).toBe(false);
      expect(displays.at(-1)).toBeNull();
      expect(budget.used).toBe(0);

      destroy();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('retries an overview the network or server failed every 30 s and on retry(), and leaves refused and missing ones (#2000)', async () => {
    const build = makeBuild('20261227T060000Z-00000000-0000-0000-0000-000000000001');
    const bytes = deflateRawSync(encodeXcTile({
      model: build.manifest.model, buildId: build.manifest.buildId, z: 0, x: 0, y: 0,
      columns: 2, rows: 2, bounds: [-10, 40, 10, 50], polars: XC_POLARS,
      frames: ['f001'], activeFrames: [0],
      cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
      frameFlags: new Uint8Array(4).fill(XC_FRAME_DAYLIGHT),
      openCodes: XC_POLARS.map(() => new Uint8Array(4).fill(encodeXcKm(120))),
      closedCodes: XC_POLARS.map(() => new Uint8Array(4).fill(encodeXcKm(120)))
    }));
    if (typeof globalThis.ImageData === 'undefined') {
      (globalThis as unknown as { ImageData: unknown }).ImageData = class {
        readonly data: Uint8ClampedArray;
        constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
      };
    }
    const layers = new Set<string>(), sources = new Map<string, { updateImage: ReturnType<typeof vi.fn> }>();
    const map = {
      getBounds: () => ({ getWest: () => -5, getSouth: () => 42, getEast: () => 5, getNorth: () => 48 }), getZoom: () => 5, getStyle: () => ({ layers: [] }),
      getSource: (id: string) => sources.get(id), addSource: (id: string) => { sources.set(id, { updateImage: vi.fn() }); }, removeSource: (id: string) => { sources.delete(id); },
      getLayer: (id: string) => (layers.has(id) ? { id } : undefined), addLayer: (spec: { id: string }) => { layers.add(spec.id); }, removeLayer: (id: string) => { layers.delete(id); },
      setPaintProperty: vi.fn(), isMoving: () => false, on: vi.fn(), off: vi.fn()
    } as unknown as MapLibreMap;
    let answer: () => Response = () => new Response(null, { status: 503 });
    const origFetch = globalThis.fetch, fetched = vi.fn(async () => answer());
    globalThis.fetch = fetched as unknown as typeof fetch;
    vi.useFakeTimers();
    const install = (budget?: PreparationBudget) => {
      const failures: unknown[] = [];
      const field = installXcField({
        map, ...(budget ? { budget } : {}), baseUrl: 'https://api.windmark.test', build: signal(build), frame: signal('f001'), timeZone: signal('UTC'), active: signal(true),
        shape: signal('open'), windowMode: signal('hour'), polar: signal('pg-sport'), opacity: signal(0.75), onDisplay: vi.fn(), onFailed: state => failures.push(state), onVisible: vi.fn()
      });
      return { field, failures };
    };
    try {
      // Each attempt is the client's request and its one transient retry 400 ms later.
      const server = install();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(server.failures.at(-1)).toBe('failed');
      expect(fetched).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(fetched).toHaveBeenCalledTimes(4);
      answer = () => new Response(bytes.slice(), { status: 200 });
      server.field.retry();
      await waitFor(() => expect(layers.has('av-xc-distance')).toBe(true));
      expect(fetched).toHaveBeenCalledTimes(5);
      // Loaded: neither the timer nor retry() asks again.
      server.field.retry();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetched).toHaveBeenCalledTimes(5);
      server.field();

      for (const [label, respond, budget] of [
        ['missing', () => new Response(JSON.stringify({ title: 'no-xc' }), { status: 404 }), undefined],
        ['refused for room', () => new Response(bytes.slice(), { status: 200 }), createPreparationBudget(1)]
      ] as const) {
        answer = respond;
        fetched.mockClear();
        const { field, failures } = install(budget);
        await waitFor(() => expect(failures.at(-1), label).toBe('failed'));
        field.retry();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(fetched, label).toHaveBeenCalledTimes(1);
        field();
      }
    } finally {
      vi.useRealTimers();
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

      await waitFor(() => expect(layers.has('av-xc-distance')).toBe(true));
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
      await waitFor(() => expect(deniedFailures.at(-1)).toBe('failed'));
      expect(layers.has('av-xc-distance')).toBe(false);
      destroyDenied();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('keeps the chosen date in Los Angeles when the world map clock moves', async () => {
    const frames = ['2026-07-14T21:00:00.000Z', '2026-07-15T02:00:00.000Z', '2026-07-15T10:00:00.000Z', '2026-07-15T21:00:00.000Z']
      .map((validTime, i) => ({ id: `f00${i + 1}`, validTime }));
    const base = makeBuild('20260714T060000Z-00000000-0000-0000-0000-000000000021');
    const build = { ...base, manifest: { ...base.manifest, frames } } as unknown as PinnedBuild;
    const codes = XC_POLARS.map(() => Uint8Array.from([30, 30, 30, 30, 0, 0, 0, 0, 0, 0, 0, 0, 90, 90, 90, 90], encodeXcKm));
    const bytes = deflateRawSync(encodeXcTile({
      model: 'gfs', buildId: build.manifest.buildId, z: 0, x: 0, y: 0, columns: 2, rows: 2, bounds: [-180, -60, 180, 60],
      polars: XC_POLARS, frames: frames.map(f => f.id), activeFrames: [0, 1, 2, 3],
      cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND), frameFlags: new Uint8Array(16).fill(XC_FRAME_DAYLIGHT),
      openCodes: codes, closedCodes: codes, dirCodes: XC_POLARS.map(() => new Uint8Array(16).fill(encodeXcBearing(90)))
    }));
    const layers = new Set<string>(), sources = new Map<string, object>();
    let west = -170, east = 170;
    const map = {
      getBounds: () => ({ getWest: () => west, getSouth: () => -50, getEast: () => east, getNorth: () => 50 }),
      getZoom: () => 1, getStyle: () => ({ layers: [] }), isMoving: () => false, on: vi.fn(), off: vi.fn(), setPaintProperty: vi.fn(),
      getSource: (id: string) => sources.get(id), addSource: (id: string) => { sources.set(id, { updateImage: vi.fn() }); },
      removeSource: (id: string) => { sources.delete(id); }, getLayer: (id: string) => (layers.has(id) ? { id } : undefined),
      addLayer: (spec: { id: string }) => { layers.add(spec.id); }, removeLayer: (id: string) => { layers.delete(id); }
    } as unknown as MapLibreMap;
    vi.stubGlobal('fetch', async () => new Response(bytes.slice(), { status: 200 }));
    try {
      const timeZone = signal('America/Los_Angeles'), frame = signal<string | null>('f004');
      let display: XcDisplay | null = null;
      const destroy = installXcField({
        map, baseUrl: 'https://api.windmark.test', build: signal(build), frame, timeZone,
        active: signal(true), shape: signal('open'), windowMode: signal('day'), polar: signal('pg-sport'), opacity: signal(0.8),
        onDisplay: d => { display = d; }, onFailed: vi.fn(), onVisible: vi.fn()
      });
      await waitFor(() => expect(display).not.toBeNull());
      // Each frame falls on 15 July by its own clock.
      for (const [zone, id] of [['America/Los_Angeles', 'f004'], ['Europe/Paris', 'f003'], ['Asia/Tokyo', 'f002']] as const) {
        batch(() => { timeZone.value = zone; frame.value = id; });
        expect(display!.read(37, -118)).toMatchObject({ status: 'valid', km: expect.closeTo(90), bearingDeg: 90 });
      }
      // Without a zone, 02:00 UTC on 15 July is still 14 July in a view of California.
      west = -130; east = -106;
      timeZone.value = 'UTC';
      expect(display!.read(37, -118)).toMatchObject({ status: 'valid', km: expect.closeTo(30) });
      destroy();
    } finally {
      vi.unstubAllGlobals();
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

      await waitFor(() => expect(detailFetchCount).toBe(6), 5000);
      await waitFor(() => expect(updateImage.mock.calls.length).toBe(7), 5000);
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

      // Offline pack (`fromDevice: true`) keeps cached tile when switching same buildId, and renders stored tiles cold offline
      expect(xcStatusFor(true, 'offline')).toBe('Offline: XC reach unavailable');
      buildSig.value = { ...dayBuild, fromDevice: true } as PinnedBuild;
      expect(layers.has('av-xc-distance')).toBe(true);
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
      await waitFor(() => expect(siblingFailures.at(-1)).toBe('coarse'));
      destroySibling();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('renders offline from fromDevice builds, enables XC in field-dock, and degrades to offline/coarse on device-miss', async () => {
    const offlineBuild = { ...makeBuild('20261227T060000Z-00000000-0000-0000-0000-000000000099'), fromDevice: true } as PinnedBuild;
    const mockStore = {
      view: {
        intent: signal({ model: 'gfs', reference: 'agl', terrainWave: false, units: metricUnits, theme: 'light', satelliteActive: false, ridge: false, xcDistance: false, requestedLayer: 'lift' }),
        forecast: signal({ build: offlineBuild, layers: [] }),
        notices: signal({ ridgeFar: false, ridgeFailed: false, xcFailed: false })
      }
    };
    const mockCmds = { selectXcDistance: vi.fn(), selectLayer: vi.fn(), selectRidge: vi.fn(), prepareLayer: vi.fn(), hint: vi.fn() };
    expect(fieldChoice(mockStore as never, mockCmds as never, 'xc-distance', '').has).toBe(true);
    mockStore.view.notices.value = { ridgeFar: false, ridgeFailed: false, xcFailed: 'offline' as never };
    expect(fieldChoice(mockStore as never, mockCmds as never, 'xc-distance', '').has).toBe(false);

    const detailAddr = (16 << 8) | 11;
    const mkBytes = (z: number, x: number, y: number, km: number, detailTiles?: number[]) => {
      const code = encodeXcKm(km);
      return deflateRawSync(encodeXcTile({
        model: 'gfs', buildId: offlineBuild.manifest.buildId, z, x, y,
        columns: 2, rows: 2, bounds: [0, 40, 12, 50], polars: XC_POLARS,
        frames: ['f001'], activeFrames: [0],
        ...(detailTiles ? { detailTiles } : {}),
        cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
        frameFlags: new Uint8Array(4).fill(XC_FRAME_DAYLIGHT),
        openCodes: XC_POLARS.map(() => new Uint8Array(4).fill(code)),
        closedCodes: XC_POLARS.map(() => new Uint8Array(4).fill(code))
      }));
    };
    const ovBytes = mkBytes(0, 0, 0, 80, [detailAddr]);
    const detBytes = mkBytes(5, 16, 11, 130);

    const layers = new Set<string>(), sources = new Map<string, { updateImage: ReturnType<typeof vi.fn> }>();
    const map = {
      getBounds: () => ({ getWest: () => 5, getSouth: () => 45, getEast: () => 8, getNorth: () => 47 }),
      getZoom: () => 6.2,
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

    const origFetch = globalThis.fetch;
    try {
      // 1. Both overview and detail stored on device -> renders detail offline cleanly.
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.endsWith('/xc/0/0/0')) return new Response(ovBytes.slice(), { status: 200, headers: { 'x-av-device': '1' } });
        if (u.endsWith('/xc/5/16/11')) return new Response(detBytes.slice(), { status: 200, headers: { 'x-av-device': '1' } });
        return new Response(null, { status: 404, headers: { 'x-av-miss': '1' } });
      }) as typeof fetch;
      let display: Parameters<Parameters<typeof installXcField>[0]['onDisplay']>[0] = null;
      const readAt = (lat: number, lon: number) => display?.read(lat, lon);
      const failures: unknown[] = [];
      const destroy1 = installXcField({
        map, baseUrl: 'https://api.windmark.test', build: signal(offlineBuild), frame: signal('f001'),
        timeZone: signal('UTC'), active: signal(true), shape: signal('open'), windowMode: signal('hour'),
        polar: signal('pg-sport'), opacity: signal(0.8),
        onDisplay: d => { display = d; }, onFailed: s => failures.push(s), onVisible: vi.fn()
      });
      await waitFor(() => expect(readAt(46, 6)?.km).toBe(130));
      expect(layers.has('av-xc-distance')).toBe(true);
      expect(failures.at(-1)).toBe(false);
      destroy1();

      // 2. Overview stored, detail returns 404 x-av-miss -> stays on coarse overview with 'coarse'.
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/xc/0/0/0')) return new Response(ovBytes.slice(), { status: 200, headers: { 'x-av-device': '1' } });
        return new Response(JSON.stringify({ title: 'unknown-resource' }), { status: 404, headers: { 'x-av-miss': '1' } });
      }) as typeof fetch;
      const coarseFailures: unknown[] = [];
      const destroy2 = installXcField({
        map, baseUrl: 'https://api.windmark.test', build: signal(offlineBuild), frame: signal('f001'),
        timeZone: signal('UTC'), active: signal(true), shape: signal('open'), windowMode: signal('hour'),
        polar: signal('pg-sport'), opacity: signal(0.8),
        onDisplay: d => { display = d; }, onFailed: s => coarseFailures.push(s), onVisible: vi.fn()
      });
      await waitFor(() => expect(coarseFailures.at(-1)).toBe('coarse'));
      expect(layers.has('av-xc-distance')).toBe(true);
      expect(readAt(46, 6)).toMatchObject({ km: 80, approximate: true });
      destroy2();

      // 3. Overview returns 404 x-av-miss -> clears raster and reports 'offline' with zero retries.
      const missFetch = vi.fn(async () => new Response(JSON.stringify({ title: 'unknown-resource' }), { status: 404, headers: { 'x-av-miss': '1' } }));
      globalThis.fetch = missFetch as typeof fetch;
      const missFailures: unknown[] = [];
      const destroy3 = installXcField({
        map, baseUrl: 'https://api.windmark.test', build: signal(offlineBuild), frame: signal('f001'),
        timeZone: signal('UTC'), active: signal(true), shape: signal('open'), windowMode: signal('hour'),
        polar: signal('pg-sport'), opacity: signal(0.8),
        onDisplay: vi.fn(), onFailed: s => missFailures.push(s), onVisible: vi.fn()
      });
      await waitFor(() => expect(missFailures.at(-1)).toBe('offline'));
      expect(layers.has('av-xc-distance')).toBe(false);
      expect(missFetch).toHaveBeenCalledTimes(1);
      destroy3();

      // 4. Online server 404 no-xc (without x-av-miss) on a fromDevice build reports 'failed', NOT 'offline'.
      globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ title: 'no-xc' }), { status: 404 })) as typeof fetch;
      const noXcFailures: unknown[] = [];
      const destroy4 = installXcField({
        map, baseUrl: 'https://api.windmark.test', build: signal(offlineBuild), frame: signal('f001'),
        timeZone: signal('UTC'), active: signal(true), shape: signal('open'), windowMode: signal('hour'),
        polar: signal('pg-sport'), opacity: signal(0.8),
        onDisplay: vi.fn(), onFailed: s => noXcFailures.push(s), onVisible: vi.fn()
      });
      await waitFor(() => expect(noXcFailures.at(-1)).toBe('failed'));
      destroy4();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('hides XC hazard hatching at night and when xcHatches is disabled, preserves daytime hazard readouts, and handles Day-peak sustained/missing states', async () => {
    expect(xcLegend({ units: metricUnits, xcShape: 'open', xcWindow: 'hour', xcPolar: 'pg-sport', xcHatches: true }).marks?.some(m => m.label === 'hazard')).toBe(true);
    expect(xcLegend({ units: metricUnits, xcShape: 'open', xcWindow: 'hour', xcPolar: 'pg-sport', xcHatches: false }).marks?.some(m => m.label === 'hazard')).toBe(false);
    // Triangle mode with hatches disabled omits `marks` entirely so LayerKey does not mount an empty div.
    expect(xcLegend({ units: metricUnits, xcShape: 'triangle', xcWindow: 'hour', xcPolar: 'pg-sport', xcHatches: false }).marks).toBeUndefined();

    const nightExpiresAtMs = futureExpiresMs();
    const nightBuild = {
      manifest: {
        model: 'icon-eu',
        buildId: 'xc-night-1',
        expiresAt: new Date(nightExpiresAtMs).toISOString(),
        frames: [
          { id: 'f001', validTime: '2026-12-27T02:00:00.000Z', intervalStart: '2026-12-27T01:00:00.000Z', intervalEnd: '2026-12-27T02:00:00.000Z' },
          { id: 'f002', validTime: '2026-12-27T11:00:00.000Z', intervalStart: '2026-12-27T10:00:00.000Z', intervalEnd: '2026-12-27T11:00:00.000Z' },
          { id: 'f003', validTime: '2026-12-27T12:00:00.000Z', intervalStart: '2026-12-27T11:00:00.000Z', intervalEnd: '2026-12-27T12:00:00.000Z' },
          { id: 'f004', validTime: '2026-12-27T13:00:00.000Z', intervalStart: '2026-12-27T12:00:00.000Z', intervalEnd: '2026-12-27T13:00:00.000Z' }
        ]
      },
      expiresAtMs: nightExpiresAtMs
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
      const fetchMock = vi.fn(async () => new Response(ovBytes.slice(), { status: 200 }));
      globalThis.fetch = fetchMock as typeof fetch;
      const frame = signal<string | null>('f001');
      const shape = signal<'open' | 'triangle'>('open');
      const windowMode = signal<'hour' | 'day'>('hour');
      const polar = signal<XcPolarId>('pg-sport');
      const hatches = signal(true);
      let latestDisplay: Parameters<Parameters<typeof installXcField>[0]['onDisplay']>[0] = null;
      const destroy = installXcField({
        map, baseUrl: 'https://api.windmark.test',
        build: signal(nightBuild), frame, timeZone: signal('UTC'),
        active: signal(true), shape, windowMode,
        polar, hatches, opacity: signal(0.8),
        onDisplay: d => { latestDisplay = d; }, onFailed: vi.fn(), onVisible: vi.fn()
      });

      await waitFor(() => expect(updateImage).toHaveBeenCalledTimes(1));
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

      // Scrubbing hours and switching shape/window/polar adds ZERO tile requests.
      const fetchesBefore = fetchMock.mock.calls.length;
      for (const f of ['f001', 'f002', 'f003', 'f004']) frame.value = f;
      for (const sh of ['triangle', 'open'] as const) shape.value = sh;
      for (const wm of ['hour', 'day'] as const) windowMode.value = wm;
      for (const p of XC_POLARS) polar.value = p;
      expect(fetchMock).toHaveBeenCalledTimes(fetchesBefore);
      destroy();

      // Short day (2 daylight frames), 3-hour cadence (09/12/15Z), night-only tile, and missing vs inactive frame.
      for (const [id, times] of [
        ['xc-short-day', ['2026-12-27T11:00:00.000Z', '2026-12-27T12:00:00.000Z']],
        ['xc-3h-step', ['2026-12-27T09:00:00.000Z', '2026-12-27T12:00:00.000Z', '2026-12-27T15:00:00.000Z']]
      ] as const) {
        const b = {
          manifest: {
            model: 'gfs', buildId: id, expiresAt: new Date(nightExpiresAtMs).toISOString(),
            frames: times.map((validTime, i) => ({ id: `f00${i + 1}`, validTime }))
          },
          expiresAtMs: nightExpiresAtMs
        } as unknown as PinnedBuild;
        const nSlots = times.length * 4;
        const flags = new Uint8Array(nSlots).fill(XC_FRAME_DAYLIGHT);
        flags[0] |= XC_FRAME_HAZARD; // single hazardous frame in cell 0
        const bytes = deflateRawSync(encodeXcTile({
          model: 'gfs', buildId: id, z: 0, x: 0, y: 0, bounds: [-5, 42, 15, 52],
          columns: 2, rows: 2, frames: times.map((_, i) => `f00${i + 1}`), activeFrames: times.map((_, i) => i),
          polars: XC_POLARS, cellFlags, frameFlags: flags,
          openCodes: XC_POLARS.map(() => new Uint8Array(nSlots)),
          closedCodes: XC_POLARS.map(() => new Uint8Array(nSlots))
        }));
        globalThis.fetch = vi.fn(async () => new Response(bytes.slice(), { status: 200 })) as typeof fetch;
        let disp: Parameters<Parameters<typeof installXcField>[0]['onDisplay']>[0] = null;
        const stop = installXcField({
          map, baseUrl: 'https://api.windmark.test', build: signal(b), frame: signal('f001'), timeZone: signal('UTC'),
          active: signal(true), shape: signal('open'), windowMode: signal('day'), polar: signal('pg-sport'),
          hatches: signal(true), opacity: signal(0.8), onDisplay: d => { disp = d; }, onFailed: vi.fn(), onVisible: vi.fn()
        });
        await waitFor(() => expect(disp).not.toBeNull());
        expect(disp!.read(50, 0)).toMatchObject({ status: 'hazard', km: null });
        stop();
      }

      // Night-only tile (activeFrames: []) with an outlook frame beyond mapFrameCount (missing -> unavailable vs inactive -> valid 0).
      const nightOnlyBuild = {
        manifest: {
          model: 'gfs', buildId: 'xc-night-only', expiresAt: new Date(nightExpiresAtMs).toISOString(),
          mapFrameCount: 1,
          frames: [
            { id: 'f001', validTime: '2026-12-27T02:00:00.000Z' },
            { id: 'f002', validTime: '2026-12-27T12:00:00.000Z' }
          ]
        },
        expiresAtMs: nightExpiresAtMs
      } as unknown as PinnedBuild;
      const nightOnlyBytes = deflateRawSync(encodeXcTile({
        model: 'gfs', buildId: 'xc-night-only', z: 0, x: 0, y: 0, bounds: [-5, 42, 15, 52],
        columns: 2, rows: 2, frames: ['f001'], activeFrames: [], polars: XC_POLARS,
        cellFlags, frameFlags: new Uint8Array(0),
        openCodes: XC_POLARS.map(() => new Uint8Array(0)),
        closedCodes: XC_POLARS.map(() => new Uint8Array(0))
      }));
      globalThis.fetch = vi.fn(async () => new Response(nightOnlyBytes.slice(), { status: 200 })) as typeof fetch;
      const nightOnlyFrame = signal<string | null>('f001');
      let nightDisp: Parameters<Parameters<typeof installXcField>[0]['onDisplay']>[0] = null;
      const stopNight = installXcField({
        map, baseUrl: 'https://api.windmark.test', build: signal(nightOnlyBuild), frame: nightOnlyFrame, timeZone: signal('UTC'),
        active: signal(true), shape: signal('open'), windowMode: signal('hour'), polar: signal('pg-sport'),
        hatches: signal(true), opacity: signal(0.8), onDisplay: d => { nightDisp = d; }, onFailed: vi.fn(), onVisible: vi.fn()
      });
      await waitFor(() => expect(nightDisp).not.toBeNull());
      expect(nightDisp!.read(45, 5)).toMatchObject({ status: 'valid', km: 0 });
      expect(countNonZeroPixels()).toBe(0);
      nightOnlyFrame.value = 'f002';
      expect(nightDisp!.read(45, 5)).toMatchObject({ status: 'unavailable', km: null });
      stopNight();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('produces bit-for-bit identical RGBA output across open/triangle, hour/day, all polars, overview/detail tiles, and antimeridian wrap', async () => {
    // Independent reference implementation mirroring the exact unoptimized xcTileAddr + withinGeographicBounds + closure spec.
    const pack32 = (c: readonly [number, number, number, number], a = c[3]) => ((a << 24) | (c[2] << 16) | (c[1] << 8) | c[0]) >>> 0;
    const lut = Uint32Array.from({ length: 1024 }, (_, i) => pack32(sampleXcRgba(i * 0.25)));
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
    const spanLon = (w: number, e: number) => (e >= w ? e - w : 360 - w + e);
    const referencePaint = (
      viewBounds: GeographicBounds,
      overview: XcTile,
      details: ReadonlyMap<number, XcTile>,
      frameId: string,
      shape: 'open' | 'triangle',
      windowMode: 'hour' | 'day',
      polar: XcPolarId,
      outW: number,
      outH: number
    ): Uint8ClampedArray => {
      const out = new Uint8ClampedArray(outW * outH * 4);
      const out32 = new Uint32Array(out.buffer);
      const [west, south, east, north] = viewBounds;
      const yN = mercY(north), ySpan = yN - mercY(south);
      const invW = (east - west) / (outW - 1), invH = ySpan / (outH - 1);
      const veil = STAR_FIELD.veil[DEFAULT_THEME], hazInk = pack32(veil), hazWash = pack32(veil, Math.round(veil[3] * HATCH_WASH));

      const evalRef = (lat: number, lon: number, needMeta: boolean): { status: string; km: number; bearingDeg: number | null } => {
        const tile = details.get(xcTileAddr(lat, lon)) ?? overview;
        if (!withinGeographicBounds(lat, lon, tile.bounds)) return { status: 'outside', km: 0, bearingDeg: null };
        const [w, s, e, n] = tile.bounds, { columns, rows, cellFlags, frameFlags } = tile;
        const maxC = columns - 1, maxR = rows - 1, ls = spanLon(w, e);
        const fx = ls > 0 ? clamp((spanLon(w, lon) / ls) * maxC, 0, maxC) : 0;
        const fy = n > s ? clamp(((n - lat) / (n - s)) * maxR, 0, maxR) : 0;
        const c0 = fx | 0, c1 = Math.min(maxC, c0 + 1), tx = fx - c0;
        const r0 = fy | 0, r1 = Math.min(maxR, r0 + 1), ty = fy - r0;
        const near = Math.round(fy) * columns + Math.round(fx);
        const cf = cellFlags[near]!;
        if ((cf & XC_CELL_COVERED) === 0) return { status: 'outside', km: 0, bearingDeg: null };
        if ((cf & XC_CELL_LAND) === 0) return { status: 'water', km: 0, bearingDeg: null };
        const pIdx = tile.polars.indexOf(polar);
        if (pIdx < 0) return { status: 'unavailable', km: 0, bearingDeg: null };
        const codes = shape === 'triangle' ? tile.closedCodes[pIdx]! : tile.openCodes[pIdx]!;
        const dirPlane = needMeta ? tile.dirCodes?.[pIdx] : undefined;
        const cells = columns * rows;
        const hourKm = (aIdx: number): number => {
          const aOff = aIdx * cells, nf = frameFlags[aOff + near]!;
          if ((nf & XC_FRAME_DAYLIGHT) === 0) return -1;
          if (nf & XC_FRAME_UNAVAILABLE) return -2;
          if (nf & XC_FRAME_HAZARD) return -3;
          let wSum = 0, wTot = 0;
          for (let k = 0; k < 4; k++) {
            const weight = (k & 1 ? tx : 1 - tx) * (k & 2 ? ty : 1 - ty);
            if (weight <= 0) continue;
            const ci = (k & 2 ? r1 : r0) * columns + (k & 1 ? c1 : c0), cfl = cellFlags[ci]!;
            if ((cfl & XC_CELL_COVERED) === 0) continue;
            const ff = frameFlags[aOff + ci]!;
            if (ff & XC_FRAME_UNAVAILABLE) continue;
            wTot += weight;
            if ((cfl & XC_CELL_LAND) && (ff & (XC_FRAME_HAZARD | XC_FRAME_DAYLIGHT)) === XC_FRAME_DAYLIGHT) {
              wSum += weight * decodeXcKm(codes[aOff + ci]!);
            }
          }
          return wTot <= 0 ? -2 : wSum / wTot;
        };
        if (windowMode === 'day') {
          let validCnt = 0, hazCnt = 0, unavCnt = 0, bestKm = -1, bestAIdx = -1;
          for (let aIdx = 0; aIdx < tile.activeFrames.length; aIdx++) {
            const val = hourKm(aIdx);
            if (val === -3) hazCnt++;
            else if (val === -2) unavCnt++;
            else if (val >= 0) { validCnt++; if (val > bestKm) { bestKm = val; bestAIdx = aIdx; } }
          }
          if (bestKm < XC_MIN_KM && (hazCnt >= 2 || (hazCnt > 0 && validCnt + hazCnt + unavCnt <= 2))) {
            return { status: 'hazard', km: 0, bearingDeg: null };
          }
          if (unavCnt > 0 && (bestKm < XC_MIN_KM || unavCnt >= validCnt)) return { status: 'unavailable', km: 0, bearingDeg: null };
          return {
            status: 'valid',
            km: Math.max(0, bestKm),
            bearingDeg: needMeta && bestAIdx >= 0 && dirPlane ? decodeXcBearing(dirPlane[bestAIdx * cells + near]!) : null
          };
        }
        const aIdx = tile.activeFrames.findIndex(f => tile.frames[f] === frameId);
        if (aIdx < 0) return { status: 'valid', km: 0, bearingDeg: null };
        const val = hourKm(aIdx);
        return {
          status: val === -2 ? 'unavailable' : val === -3 ? 'hazard' : 'valid',
          km: val >= 0 ? val : 0,
          bearingDeg: val >= 0 && dirPlane ? decodeXcBearing(dirPlane[aIdx * cells + near]!) : null
        };
      };

      for (let py = 0; py < outH; py++) {
        const rowOff = py * outW, lat = invMercY(yN - py * invH);
        for (let px = 0; px < outW; px++) {
          const s = evalRef(lat, lonNear(west + px * invW, 0), false);
          if (s.status === 'hazard') out32[rowOff + px] = hatchLine(px, py) ? hazInk : hazWash;
          else if (s.status === 'valid' && s.km >= XC_MIN_KM) out32[rowOff + px] = lut[Math.min(1023, (s.km * 4 + 0.5) | 0)]!;
        }
      }
      if (shape === 'open') {
        for (let py = 37; py < outH - 11; py += 74) {
          const lat = invMercY(yN - py * invH);
          for (let px = 37; px < outW - 11; px += 74) {
            const s = evalRef(lat, lonNear(west + px * invW, 0), true);
            if (s.status !== 'valid' || s.km < 25 || s.bearingDeg === null) continue;
            const rad = ((Math.round(s.bearingDeg / 22.5) & 15) * Math.PI) / 8, cos = Math.cos(rad), sin = Math.sin(rad);
            for (let dy = -7; dy <= 7; dy++) {
              const dstRow = (py + dy) * outW + px;
              for (let dx = -7; dx <= 7; dx++) {
                const lx = Math.abs(dx * cos + dy * sin), ly = -dx * sin + dy * cos;
                const tArm = clamp((lx * 3.7 + (ly + 5.5) * 4) / 29.69, 0, 1);
                const d = Math.min(Math.hypot(lx, ly - clamp(ly, -5.5, 5.2)), Math.hypot(lx - 3.7 * tArm, ly + 5.5 - 4 * tArm));
                if (d <= 0.95) out32[dstRow + dx] = 0xf2ffffff;
                else if (d <= 2.05 && out32[dstRow + dx] !== 0xf2ffffff) out32[dstRow + dx] = 0xb92a170f;
              }
            }
          }
        }
      }
      return out;
    };

    // Fiji / South Pacific summer midday (~00:00Z & 02:00Z = local noon & 14:00 at ±180°, so all cells stay daylight).
    const parityBuild: PinnedBuild = {
      manifest: {
        model: 'gfs',
        buildId: '20261227T000000Z-00000000-0000-0000-0000-000000000077',
        expiresAt: '2099-12-29T00:00:00.000Z',
        frames: [
          { id: 'f001', validTime: '2026-12-27T00:00:00.000Z' },
          { id: 'f002', validTime: '2026-12-27T02:00:00.000Z' }
        ]
      },
      expiresAtMs: Date.parse('2099-12-29T00:00:00.000Z')
    } as unknown as PinnedBuild;

    const makePatternTile = (
      z: number, x: number, y: number, bounds: GeographicBounds, seed: number, detailTiles?: readonly number[]
    ): XcTile => {
      const columns = 4, rows = 4, cells = columns * rows, slots = 2 * cells;
      const cellFlags = new Uint8Array(cells).fill(XC_CELL_COVERED | XC_CELL_LAND);
      cellFlags[3] = XC_CELL_COVERED; // water
      cellFlags[12] = 0; // uncovered
      const frameFlags = new Uint8Array(slots).fill(XC_FRAME_DAYLIGHT);
      frameFlags[1] |= XC_FRAME_HAZARD;
      frameFlags[cells + 1] |= XC_FRAME_HAZARD;
      frameFlags[5] |= XC_FRAME_UNAVAILABLE;
      frameFlags[cells + 6] |= XC_FRAME_HAZARD;
      const openCodes = XC_POLARS.map((_, p) => Uint8Array.from({ length: slots }, (__, i) => encodeXcKm(20 + ((seed * 19 + p * 23 + i * 11) % 190))));
      const closedCodes = XC_POLARS.map((_, p) => Uint8Array.from({ length: slots }, (__, i) => encodeXcKm(15 + ((seed * 13 + p * 17 + i * 7) % 140))));
      const dirCodes = XC_POLARS.map((_, p) => Uint8Array.from({ length: slots }, (__, i) => encodeXcBearing(((seed + p * 3 + i * 5) * 22.5) % 360)));
      return {
        model: 'gfs', buildId: parityBuild.manifest.buildId, z, x, y, bounds, columns, rows,
        frames: ['f001', 'f002'], activeFrames: [0, 1], polars: XC_POLARS,
        ...(detailTiles ? { detailTiles } : {}),
        cellFlags, frameFlags, openCodes, closedCodes, dirCodes
      };
    };

    // Detail tiles straddling the antimeridian at lat ~ -18° (ty = 17 at z5): x = 31 ([168.75, 180]) and x = 0 ([-180, -168.75]).
    const addrWest = (31 << 8) | 17;
    const addrEast = (0 << 8) | 17;
    const overviewTile = makePatternTile(0, 0, 0, [165, -26, -165, -10], 1, [addrWest, addrEast]);
    const detailWest = makePatternTile(XC_DETAIL_ZOOM, 31, 17, xcTileBounds(XC_DETAIL_ZOOM, 31, 17), 5);
    const detailEast = makePatternTile(XC_DETAIL_ZOOM, 0, 17, xcTileBounds(XC_DETAIL_ZOOM, 0, 17), 9);
    const detailMap = new Map<number, XcTile>([[addrWest, detailWest], [addrEast, detailEast]]);
    const emptyDetails = new Map<number, XcTile>();

    const ovBytes = deflateRawSync(encodeXcTile(overviewTile));
    const dwBytes = deflateRawSync(encodeXcTile(detailWest));
    const deBytes = deflateRawSync(encodeXcTile(detailEast));

    const runParitySuite = async (zoom: number, expectedDetails: ReadonlyMap<number, XcTile>) => {
      const updateImage = vi.fn();
      const sources = new Map<string, { updateImage: typeof updateImage }>();
      const layers = new Set<string>();
      const map = {
        getBounds: () => ({ getWest: () => 172, getSouth: () => -21, getEast: () => -172, getNorth: () => -13 }),
        getZoom: () => zoom,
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
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.endsWith('/xc/5/31/17')) return new Response(dwBytes.slice(), { status: 200 });
        if (u.endsWith('/xc/5/0/17')) return new Response(deBytes.slice(), { status: 200 });
        return new Response(ovBytes.slice(), { status: 200 });
      }) as typeof fetch;

      try {
        const frame = signal<string | null>('f001');
        const shape = signal<'open' | 'triangle'>('open');
        const windowMode = signal<'hour' | 'day'>('hour');
        const polar = signal<XcPolarId>('pg-sport');
        const destroy = installXcField({
          map, baseUrl: 'https://api.windmark.test',
          build: signal(parityBuild), frame, timeZone: signal('UTC'),
          active: signal(true), shape, windowMode, polar,
          hatches: signal(true), opacity: signal(0.8),
          onDisplay: vi.fn(), onFailed: vi.fn(), onVisible: vi.fn()
        });

        await waitFor(() => expect(updateImage.mock.calls.length).toBe(1 + expectedDetails.size), 5000);

        const asBytes = (a: ArrayBufferView) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
        const snapshots = new Map<string, Uint8Array>();
        const cases: readonly (readonly ['open' | 'triangle', 'hour' | 'day', XcPolarId])[] = [
          ['open', 'hour', 'pg-club'],
          ['open', 'day', 'pg-sport'],
          ['triangle', 'hour', 'pg-comp'],
          ['triangle', 'day', 'hang-glider']
        ];
        for (const [sh, wm, pol] of cases) {
          batch(() => { shape.value = sh; windowMode.value = wm; polar.value = pol; });
          const last = updateImage.mock.calls.at(-1)![0] as {
            image: ImageData;
            coordinates: [[number, number], [number, number], [number, number], [number, number]];
          };
          const vb: GeographicBounds = [last.coordinates[0][0], last.coordinates[2][1], last.coordinates[1][0], last.coordinates[0][1]];
          const expected = referencePaint(vb, overviewTile, expectedDetails, 'f001', sh, wm, pol, last.image.width, last.image.height);
          expect(Buffer.compare(asBytes(last.image.data), asBytes(expected))).toBe(0);
          let nonZero = 0;
          for (let i = 3; i < last.image.data.length; i += 4) if (last.image.data[i]! > 0) nonZero++;
          expect(nonZero).toBeGreaterThan(1000);
          snapshots.set(`${sh}:${wm}:${pol}`, new Uint8Array(asBytes(last.image.data)));
        }
        // Confirm distinct modes actually paint distinct buffers (guards against trivial empty-image parity).
        expect(Buffer.compare(snapshots.get('open:hour:pg-club')!, snapshots.get('triangle:day:hang-glider')!)).not.toBe(0);
        destroy();
        return snapshots.get('open:hour:pg-club')!;
      } finally {
        globalThis.fetch = origFetch;
      }
    };

    // Overview-only fast path (zoom < 5.6, details.size === 0) vs antimeridian detail tiles (zoom >= 5.6, details.size === 2).
    const overviewSnap = await runParitySuite(4.8, emptyDetails);
    const detailSnap = await runParitySuite(6.2, detailMap);
    expect(Buffer.compare(overviewSnap, detailSnap)).not.toBe(0);
  }, 20_000);

  it('does not let a stale build fetch clear a newer build inflight sentinel or read through a retained display', async () => {
    const buildA = makeBuild('20261227T060000Z-00000000-0000-0000-0000-0000000000a1');
    const buildB = makeBuild('20261227T120000Z-00000000-0000-0000-0000-0000000000b2');
    const makeBytes = (b: PinnedBuild, km: number) => deflateRawSync(encodeXcTile({
      model: b.manifest.model, buildId: b.manifest.buildId, z: 0, x: 0, y: 0,
      columns: 2, rows: 2, bounds: [-10, 40, 10, 50], polars: XC_POLARS,
      frames: ['f001'], activeFrames: [0],
      cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
      frameFlags: new Uint8Array(4).fill(XC_FRAME_DAYLIGHT),
      openCodes: XC_POLARS.map(() => new Uint8Array(4).fill(encodeXcKm(km))),
      closedCodes: XC_POLARS.map(() => new Uint8Array(4).fill(encodeXcKm(km)))
    }));
    const bytesA = makeBytes(buildA, 80), bytesB = makeBytes(buildB, 140);

    const moveEndHandlers: Array<() => void> = [];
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
      on: (ev: string, fn: () => void) => { if (ev === 'moveend') moveEndHandlers.push(fn); },
      off: vi.fn()
    } as unknown as MapLibreMap;

    let rejectA!: (err: unknown) => void;
    let resolveB!: (res: Response) => void;
    let fetchACount = 0, fetchBCount = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes(buildA.manifest.buildId)) {
        fetchACount++;
        return new Promise<Response>((_, reject) => { rejectA = reject; });
      }
      fetchBCount++;
      return new Promise<Response>(resolve => { resolveB = resolve; });
    }) as typeof fetch;

    try {
      const buildSig = signal<PinnedBuild | null>(buildA);
      let latestDisplay: Parameters<Parameters<typeof installXcField>[0]['onDisplay']>[0] = null;
      const destroy = installXcField({
        map: mockMap, baseUrl: 'https://api.windmark.test',
        build: buildSig, frame: signal<string | null>('f001'), timeZone: signal('UTC'),
        active: signal(true), shape: signal('open'), windowMode: signal('hour'),
        polar: signal('pg-sport'), opacity: signal(0.8),
        onDisplay: d => { latestDisplay = d; }, onFailed: vi.fn(), onVisible: vi.fn()
      });

      expect(fetchACount).toBe(1);
      // Switch to Build B while Build A's overview fetch is still in flight.
      buildSig.value = buildB;
      expect(fetchBCount).toBe(1);

      // Now Build A's aborted/stale fetch rejects — must NOT delete Build B's active inflight sentinel.
      rejectA(new DOMException('aborted', 'AbortError'));
      await new Promise(resolve => setTimeout(resolve, 10));

      // Triggering a settle while Build B is still in flight must NOT fire a duplicate fetch for Build B.
      for (const fn of moveEndHandlers) fn();
      expect(fetchBCount).toBe(1);

      // Resolve Build B and verify retained display returns null once superseded by Build A.
      resolveB(new Response(bytesB.slice(), { status: 200 }));
      await waitFor(() => expect(latestDisplay?.build.manifest.buildId).toBe(buildB.manifest.buildId));
      const retainedB = latestDisplay!;
      expect(retainedB.read(45, 0)).toMatchObject({ status: 'valid', km: 140 });

      globalThis.fetch = (async () => new Response(bytesA.slice(), { status: 200 })) as typeof fetch;
      buildSig.value = buildA;
      await waitFor(() => expect(latestDisplay?.build.manifest.buildId).toBe(buildA.manifest.buildId));
      expect(retainedB.read(45, 0)).toBeNull();
      expect(latestDisplay!.read(45, 0)).toMatchObject({ status: 'valid', km: 80 });
      destroy();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it.each(['pressure', 'warm', 'impossible', 'late refusal', 'zoom out', 'late fetch', 'padding pending', 'padding late'])('settles visible XC detail after an in-flight pan (%s)', async mode => {
    const lateFetch = mode === 'late fetch' || mode === 'padding late';
    const build = makeBuild('20261227T060000Z-00000000-0000-0000-0000-0000000000f1');
    const tile = (x: number, km: number): XcTile => ({
      model: 'gfs', buildId: build.manifest.buildId,
      ...(x ? { z: 5, x, y: 11, bounds: xcTileBounds(5, x, 11) } :
        { z: 0, x: 0, y: 0, bounds: [0, 40, 23, 50], detailTiles: [xcTileAddr(45, 5), xcTileAddr(45, 16)] }),
      columns: 2, rows: 2, polars: XC_POLARS, frames: ['f001'], activeFrames: [0],
      cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
      frameFlags: new Uint8Array(4).fill(XC_FRAME_DAYLIGHT),
      openCodes: XC_POLARS.map(() => new Uint8Array(4).fill(encodeXcKm(km))),
      closedCodes: XC_POLARS.map(() => new Uint8Array(4).fill(encodeXcKm(km)))
    });
    const overview = tile(0, 60), west = tile(16, 90);
    // Direction planes make the eastern tile too large even after eviction.
    const east = mode === 'impossible' ? { ...tile(17, 140), dirCodes: XC_POLARS.map(() => new Uint8Array(4)) } : tile(17, 140);
    const budget = createPreparationBudget(xcTileBytes(overview) + xcTileBytes(west) + (mode === 'warm' ? xcTileBytes(east) : 0));
    const fetch = fakeFetch(url => {
      const t = url.endsWith('/0/0/0') ? overview : url.endsWith('/16/11') ? west : east;
      return bytesResponse(deflateRawSync(encodeXcTile(t)));
    });
    vi.stubGlobal('fetch', fetch);

    // Hold the western response before or after admission while the eastern tile loads.
    const { fetchXcTile } = xcClient, westPending = deferred(), resume = deferred();
    const refused = deferred(), releaseRefusal = deferred();
    const requests = vi.spyOn(xcClient, 'fetchXcTile').mockImplementation(async (...args) => {
      try {
        const holdWest = args[2].x === west.x;
        if (holdWest && lateFetch) { westPending.resolve(); await resume.promise; }
        const decoded = await fetchXcTile(...args);
        if (holdWest && !lateFetch) { westPending.resolve(); await resume.promise; }
        return decoded;
      } catch (error) {
        if (mode === 'late refusal') { refused.resolve(); await releaseRefusal.promise; }
        throw error;
      }
    });
    let lon = 5, zoom = 8, settle!: () => void, display: XcDisplay | null = null;
    // At 16°E, a 9° view includes the western tile only in its render padding.
    const radius = mode.startsWith('padding') ? 4.5 : 1;
    const map = {
      getBounds: () => ({ getWest: () => lon - radius, getEast: () => lon + radius, getSouth: () => 44, getNorth: () => 46 }),
      getZoom: () => zoom, getStyle: () => ({ layers: [] }),
      getSource: () => ({ updateImage: vi.fn() }), getLayer: () => ({}), setPaintProperty: vi.fn(),
      on: (ev: string, fn: () => void) => { if (ev === 'moveend') settle = fn; }, off: vi.fn()
    } as unknown as MapLibreMap;
    const destroy = installXcField({
      map, baseUrl: 'https://api.windmark.test', budget,
      build: signal(build), frame: signal('f001'), timeZone: signal('UTC'),
      active: signal(true), shape: signal('open'), windowMode: signal('hour'),
      polar: signal('pg-sport'), opacity: signal(0.8),
      onDisplay: d => { display = d; }, onFailed: vi.fn(), onVisible: vi.fn()
    });
    try {
      await westPending.promise;
      settle();
      expect(budget.used).toBe(xcTileBytes(overview) + (lateFetch ? 0 : xcTileBytes(west)));
      lon = 16;
      settle();
      const firstEast = requests.mock.results[2]!.value, fits = mode === 'warm' || lateFetch;
      if (mode === 'late refusal') await refused.promise;
      else if (fits) await expect(firstEast).resolves.toMatchObject({ x: east.x });
      else await expect(firstEast).rejects.toBeInstanceOf(xcClient.XcTileCapacityError);
      if (mode === 'zoom out') { zoom = 4; settle(); }
      resume.resolve();
      const heldWest = requests.mock.results[1]!.value;
      if (lateFetch) await expect(heldWest).rejects.toBeInstanceOf(xcClient.XcTileCapacityError);
      else await heldWest;
      releaseRefusal.resolve();
      if (mode === 'zoom out') { zoom = 8; settle(); }
      if (mode !== 'impossible') await waitFor(() => expect(display?.read(45, lon)?.km).toBe(140));
      settle();
      expect(display!.read(45, 5)?.km).toBeCloseTo(mode === 'warm' || mode === 'impossible' ? 90 : 60);
      expect(display!.read(45, lon)?.km).toBe(mode === 'impossible' ? 60 : 140);
      expect(fetch).toHaveBeenCalledTimes(fits || mode === 'impossible' ? 3 : 4);
      expect(budget.used).toBe(budget.limit);
    } finally {
      resume.resolve();
      releaseRefusal.resolve();
      destroy();
      requests.mockRestore();
    }
    expect(budget.used).toBe(0);
  });

  it('reserves the active overview tile under foreground priority and survives background budget exhaustion', async () => {
    const build = makeBuild('20261227T060000Z-00000000-0000-0000-0000-0000000000f1');
    const detailAddr = (16 << 8) | 11;
    const mkTileBytes = (z: number, x: number, y: number, km: number, detailTiles?: number[]) => deflateRawSync(encodeXcTile({
      model: 'gfs', buildId: build.manifest.buildId, z, x, y,
      columns: 2, rows: 2, bounds: [0, 40, 12, 50], polars: XC_POLARS,
      frames: ['f001'], activeFrames: [0],
      ...(detailTiles ? { detailTiles } : {}),
      cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
      frameFlags: new Uint8Array(4).fill(XC_FRAME_DAYLIGHT),
      openCodes: XC_POLARS.map(() => new Uint8Array(4).fill(encodeXcKm(km))),
      closedCodes: XC_POLARS.map(() => new Uint8Array(4).fill(encodeXcKm(km)))
    }));
    const ovBytes = mkTileBytes(0, 0, 0, 90, [detailAddr]);
    const detBytes = mkTileBytes(5, 16, 11, 150);

    const budget = createPreparationBudget(8192, { foregroundReserveBytes: 2048 });
    const bgFiller = budget.reserve('prefetch', budget.backgroundLimit, 'background');
    expect(bgFiller).not.toBeNull();
    expect(budget.canReserve(1, 'background')).toBe(false);
    const reserveSpy = vi.spyOn(budget, 'reserve');

    const layers = new Set<string>(), sources = new Map<string, { updateImage: ReturnType<typeof vi.fn> }>();
    const map = {
      getBounds: () => ({ getWest: () => 5, getSouth: () => 45, getEast: () => 8, getNorth: () => 47 }),
      getZoom: () => 6.2,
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

    let detailFetches = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/xc/0/0/0')) return new Response(ovBytes.slice(), { status: 200 });
      detailFetches++;
      return new Response(detBytes.slice(), { status: 200 });
    }) as typeof fetch;

    try {
      let latestDisplay: Parameters<Parameters<typeof installXcField>[0]['onDisplay']>[0] = null;
      const failures: unknown[] = [];
      const destroy = installXcField({
        map, baseUrl: 'https://api.windmark.test', budget,
        build: signal(build), frame: signal<string | null>('f001'), timeZone: signal('UTC'),
        active: signal(true), shape: signal('open'), windowMode: signal('hour'),
        polar: signal('pg-sport'), opacity: signal(0.8),
        onDisplay: d => { latestDisplay = d; },
        onFailed: s => failures.push(s),
        onVisible: vi.fn()
      });

      await waitFor(() => expect(detailFetches).toBe(1));
      await waitFor(() => expect(reserveSpy.mock.calls.some(c => c[0] === 'xc-tiles' && c[2] === 'background')).toBe(true));

      expect(reserveSpy.mock.calls.some(c => c[0] === 'xc-tiles' && c[2] === 'foreground')).toBe(true);
      expect(layers.has('av-xc-distance')).toBe(true);
      expect(failures).not.toContain('failed');
      // Detail tile was denied under exhausted background budget without evicting the foreground overview.
      expect(latestDisplay!.read(46, 6)).toMatchObject({ status: 'valid', km: 90, approximate: true });

      destroy();
      bgFiller!.release();
      expect(budget.used).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('invokes cache relief when a 20+ MiB overview tile meets 8 MiB foreground wind plus warm background caches on a 128 MiB budget and bounds detail fetches to <= 2 in flight', async () => {
    const MIB = 1024 * 1024;
    const activeCount = 100;
    const frames = Array.from({ length: activeCount }, (_, i) => ({
      id: `f${String(i + 1).padStart(3, '0')}`,
      validTime: new Date(Date.UTC(2026, 5, 21, i)).toISOString(),
      intervalStart: new Date(Date.UTC(2026, 5, 21, i) - 3_600_000).toISOString(),
      intervalEnd: new Date(Date.UTC(2026, 5, 21, i)).toISOString()
    }));
    const expiresAtMs = futureExpiresMs();
    const bigBuild = {
      manifest: {
        model: 'icon-eu',
        buildId: '20260621T060000Z-00000000-0000-0000-0000-0000000000f2',
        expiresAt: new Date(expiresAtMs).toISOString(),
        frames
      },
      expiresAtMs
    } as unknown as PinnedBuild;

    // 180x86 x 100 active frames = ~19.21 MiB raw overview; exceeds 16 MiB remaining under 104 MiB bg + 8 MiB fg wind.
    const cols = 180, rows = 86, cells = cols * rows, slots = activeCount * cells;
    const detailAddrs = [((16 << 8) | 10), ((16 << 8) | 11), ((17 << 8) | 10), ((17 << 8) | 11)];
    const ovRaw = encodeXcTile({
      model: 'icon-eu', buildId: bigBuild.manifest.buildId, z: 0, x: 0, y: 0,
      bounds: [-23.5, 29.5, 62.5, 70.5], columns: cols, rows,
      frames: frames.map(f => f.id), activeFrames: Array.from({ length: activeCount }, (_, i) => i),
      polars: XC_POLARS, detailTiles: detailAddrs,
      cellFlags: new Uint8Array(cells).fill(XC_CELL_COVERED | XC_CELL_LAND),
      frameFlags: new Uint8Array(slots).fill(XC_FRAME_DAYLIGHT),
      openCodes: XC_POLARS.map(() => new Uint8Array(slots).fill(encodeXcKm(110))),
      closedCodes: XC_POLARS.map(() => new Uint8Array(slots).fill(encodeXcKm(80))),
      dirCodes: XC_POLARS.map(() => new Uint8Array(slots).fill(encodeXcBearing(90)))
    });
    expect(ovRaw.byteLength).toBeGreaterThan(19 * MIB);
    const ovWire = deflateRawSync(ovRaw, { level: 1 });
    const makeSmallDetail = (addr: number) => deflateRawSync(encodeXcTile({
      model: 'icon-eu', buildId: bigBuild.manifest.buildId, z: 5, x: addr >> 8, y: addr & 255,
      bounds: xcTileBounds(5, addr >> 8, addr & 255), columns: 2, rows: 2,
      frames: frames.map(f => f.id), activeFrames: [0],
      polars: XC_POLARS,
      cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
      frameFlags: new Uint8Array(4).fill(XC_FRAME_DAYLIGHT),
      openCodes: XC_POLARS.map(() => new Uint8Array(4).fill(encodeXcKm(140))),
      closedCodes: XC_POLARS.map(() => new Uint8Array(4).fill(encodeXcKm(100)))
    }));
    const detWireByAddr = new Map(detailAddrs.map(a => [a, makeSmallDetail(a)]));

    // 4 GiB mobile budget (128 MiB total, 24 MiB fg reserve): 8 MiB fg Wind + 104 MiB warm bg caches -> only 16 MiB free!
    const budget = createPreparationBudget(128 * MIB, { foregroundReserveBytes: 24 * MIB });
    const fgWind = budget.reserve('wind-display', 8 * MIB, 'foreground')!;
    const bgWarm = budget.reserve('wind-cache', 32 * MIB, 'background')!;
    const bgOther = budget.reserve('other-bg', 64 * MIB, 'background')!;
    expect(budget.used).toBe(104 * MIB);
    const bgRest = budget.reserve('sky', 8 * MIB, 'foreground')!; // 112 MiB used -> only 16 MiB free (< 19.21 MiB overview)
    const relieve = vi.fn(() => { bgWarm.release(); });

    const layers = new Set<string>(), sources = new Map<string, { updateImage: ReturnType<typeof vi.fn> }>();
    const map = {
      getBounds: () => ({ getWest: () => 5, getSouth: () => 45, getEast: () => 15, getNorth: () => 52 }),
      getZoom: () => 6.2,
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

    let inFlightDetails = 0, maxInFlightDetails = 0, completedDetails = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.endsWith('/xc/0/0/0')) return new Response(ovWire.slice(), { status: 200 });
      inFlightDetails++;
      maxInFlightDetails = Math.max(maxInFlightDetails, inFlightDetails);
      await new Promise(resolve => setTimeout(resolve, 15));
      inFlightDetails--;
      completedDetails++;
      const m = /\/xc\/5\/(\d+)\/(\d+)$/.exec(u);
      const addr = m ? (Number(m[1]) << 8) | Number(m[2]) : detailAddrs[0]!;
      return new Response(detWireByAddr.get(addr)!.slice(), { status: 200 });
    }) as typeof fetch;

    try {
      let latestDisplay: Parameters<Parameters<typeof installXcField>[0]['onDisplay']>[0] = null;
      const failures: unknown[] = [];
      const destroy = installXcField({
        map, baseUrl: 'https://api.windmark.test', budget, relieve,
        build: signal(bigBuild), frame: signal<string | null>('f001'), timeZone: signal('UTC'),
        active: signal(true), shape: signal('open'), windowMode: signal('hour'),
        polar: signal('pg-sport'), opacity: signal(0.8),
        onDisplay: d => { latestDisplay = d; },
        onFailed: s => failures.push(s),
        onVisible: vi.fn()
      });

      await waitFor(() => expect(completedDetails).toBe(detailAddrs.length), 5000);
      expect(relieve).toHaveBeenCalledTimes(1);
      expect(maxInFlightDetails).toBeLessThanOrEqual(2);
      expect(layers.has('av-xc-distance')).toBe(true);
      expect(failures).not.toContain('failed');
      const reading = latestDisplay!.read(47, 8);
      expect(reading?.status).toBe('valid');
      expect(reading?.km).toBeCloseTo(140, 6);

      destroy();
      fgWind.release();
      bgOther.release();
      bgRest.release();
      expect(budget.used).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
