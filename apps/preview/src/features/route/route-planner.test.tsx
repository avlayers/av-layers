import { describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { createStartup } from '../../app/startup';
import { createPreviewStore } from '../../stores/app-store';
import type { PreviewContext } from '../../app/context';
import { encodeRoute } from './route-model';
import * as routeExport from './route-export';
import * as routeGround from './route-ground';
import { createRouteSession } from './route-planner';

const HOUR = 3_600_000;

function makeBuild(model: 'gfs' | 'icon-eu', fromIso: string, hours: number, buildId: string) {
  const start = Date.parse(fromIso);
  const frames = Array.from({ length: hours }, (_, h) => {
    const validTime = new Date(start + h * HOUR).toISOString();
    return { id: `h${h}`, validTime, intervalStart: new Date(start + (h - 1) * HOUR).toISOString(), intervalEnd: validTime };
  });
  return fixtureBuild({ model, buildId, frames, layers: ['usable-lift-msl'] });
}

function mockMap(container: HTMLElement) {
  const noop = () => {};
  const toggle = () => ({ isEnabled: () => false, enable: noop, disable: noop, disableRotation: noop, enableRotation: noop });
  return {
    getContainer: () => container,
    getCanvasContainer: () => container,
    getCanvas: () => ({ style: { cursor: '' } }),
    dragRotate: toggle(),
    touchZoomRotate: toggle(),
    touchPitch: toggle(),
    keyboard: toggle(),
    on: noop, off: noop, once: noop,
    getBearing: () => 0, getPitch: () => 0, getZoom: () => 9,
    easeTo: noop, fitBounds: noop,
    getBounds: () => ({ contains: () => true }),
    isStyleLoaded: () => false,
    getSource: () => undefined,
    getLayer: () => undefined,
    addSource: noop, removeSource: noop, addLayer: noop, removeLayer: noop,
    hasImage: () => true, addImage: noop, removeImage: noop,
    project: ([lon, lat]: [number, number]) => ({ x: lon * 10, y: lat * 10 }),
    unproject: ([x, y]: [number, number]) => ({ lat: y / 10, lng: x / 10, wrap: () => ({ lat: y / 10, lng: x / 10 }) })
  };
}

describe('route planner model switch and date shift', () => {
  it('keeps out-of-horizon departure unshifted across model switch, restores on switch-back, and binds strip and URL on explicit shift', async () => {
    const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));
    const win = new Window();
    const prevDoc = globalThis.document, prevWin = globalThis.window, prevNav = globalThis.navigator;
    const prevRaf = globalThis.requestAnimationFrame, prevCancelRaf = globalThis.cancelAnimationFrame;
    globalThis.document = win.document as unknown as Document;
    globalThis.window = win as unknown as typeof globalThis.window;
    Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
    globalThis.requestAnimationFrame = cb => setTimeout(() => cb(Date.now()), 0) as unknown as number;
    globalThis.cancelAnimationFrame = id => clearTimeout(id);
    try {
      const root = document.createElement('div');
      const host = document.createElement('div');
      host.id = 'route-host';
      root.appendChild(host);
      document.body.appendChild(root);

      const longBuild = makeBuild('gfs', '2026-03-30T00:00:00Z', 6 * 24, '20260330T000000Z-00000000-0000-4000-8000-000000000001');
      const shortBuild = makeBuild('icon-eu', '2026-03-30T00:00:00Z', 48, '20260330T000000Z-00000000-0000-4000-8000-000000000002');
      const startup = createStartup('', null, false);
      const store = createPreviewStore(startup.initial);
      const apr3Iso = '2026-04-03T09:00:00.000Z'; // Apr 3 11:00 CEST (Europe/Paris)
      store.writer.forecast({ build: longBuild, selectedFrame: 'h105', timeZone: 'Europe/Paris' });
      store.writer.intent({ requestedTime: apr3Iso });

      const map = mockMap(root);
      const writeUrl = vi.fn();
      const selectFrame = vi.fn((id: string) => {
        const currentBuild = store.view.forecast.peek().build!;
        const frame = currentBuild.manifest.frames.find(f => f.id === id);
        store.writer.forecast({ selectedFrame: id });
        if (frame) store.writer.intent({ requestedTime: frame.validTime });
      });

      const ctx = {
        store,
        aborted: () => false,
        intent: () => store.view.intent.peek(),
        state: { routeRun: false },
        services: {
          api: { routePack: () => new Promise(() => {}) },
          windCache: {},
          forecastScheduler: { fetch: () => new Promise(() => {}) }
        },
        live: { map, channels: [], camera: { zoneAt: () => ({ timeZone: 'Europe/Paris', fallback: false }) } }
      } as unknown as PreviewContext;

      const session = createRouteSession(ctx, { writeUrl }, {
        root, hint: vi.fn(), snap: () => null, launch: () => null,
        selectFrame, openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
      });

      const points = [{ lat: 46.41, lon: 8.13 }, { lat: 46.55, lon: 8.35 }];
      const encoded = encodeRoute(points);
      session.restore(encoded, false, { routeAt: apr3Iso, validTime: apr3Iso });

      expect(session.encoded()).toBe(encoded);
      expect(session.briefing().routeAt).toBe(apr3Iso);
      expect(host.querySelector('.route-shift')).toBeNull();

      // Switch to shorter-horizon model (Mar 30-31): departure stays unshifted, geometry intact, explicit dated action offered.
      store.writer.forecast({ build: shortBuild, selectedFrame: 'h33', timeZone: 'Europe/Paris' });
      await flush();
      expect(session.encoded()).toBe(encoded);
      expect(session.briefing().routeAt).toBe(apr3Iso);
      expect(host.querySelector('.route-shift')?.textContent).toBe('→ Mar 31 11:00');
      expect(host.querySelector('.route-ooh-action')?.textContent).toContain('Switch to Mar 31 11:00');
      expect(host.querySelector('.route-times')).toBeNull();

      // Switch back to longer-horizon model: original Apr 3 departure is restored and out-of-horizon state clears.
      store.writer.forecast({ build: longBuild, selectedFrame: 'h105', timeZone: 'Europe/Paris' });
      await flush();
      expect(session.encoded()).toBe(encoded);
      expect(session.briefing().routeAt).toBe(apr3Iso);
      expect(host.querySelector('.route-shift')).toBeNull();

      // Switch to shorter-horizon model again and explicitly accept the dated shift.
      store.writer.forecast({ build: shortBuild, selectedFrame: 'h12', timeZone: 'Europe/Paris' });
      await flush();
      writeUrl.mockClear();
      selectFrame.mockClear();
      host.querySelector<HTMLButtonElement>('.route-shift')!.click();
      await flush();

      const mar31Iso = '2026-03-31T09:00:00.000Z';
      expect(selectFrame).toHaveBeenCalledWith('h33');
      expect(writeUrl).toHaveBeenCalledWith('replace');
      expect(session.briefing().routeAt).toBe(mar31Iso);
      expect(host.querySelector('.route-shift')).toBeNull();
      expect(session.encoded()).toBe(encoded);

      // DST transition with custom minute offset: Mar 27 11:30 CET (10:30Z) -> Mar 30 11:30 CEST (09:30Z).
      // Accepting keeps the :30 offset even when selectFrame updates the map to the whole-hour frame h9 (09:00Z).
      session.restore(encoded, false, { routeAt: '2026-03-27T10:30:00.000Z' });
      await flush();
      expect(session.briefing().routeAt).toBe('2026-03-27T10:30:00.000Z');
      expect(host.querySelector('.route-shift')?.textContent).toBe('→ Mar 30 11:30');
      selectFrame.mockClear();
      host.querySelector<HTMLButtonElement>('.route-shift')!.click();
      await flush();
      expect(selectFrame).toHaveBeenCalledWith('h9');
      expect(session.briefing().routeAt).toBe('2026-03-30T09:30:00.000Z');
      expect(host.querySelector('.route-shift')).toBeNull();

      session.restore(null, false);
      await flush();
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancelRaf;
      void win.happyDOM.close();
    }
  });
});

describe('route planner export elevation provenance', () => {
  it('blocks task export and omits elevation for a valley waypoint 300 m from a cliff launch when DEM is missing, while keeping exact launches', async () => {
    const flush = () => new Promise<void>(resolve => setTimeout(resolve, 20));
    const win = new Window();
    const prevDoc = globalThis.document, prevWin = globalThis.window, prevNav = globalThis.navigator;
    const prevRaf = globalThis.requestAnimationFrame, prevCancelRaf = globalThis.cancelAnimationFrame;
    globalThis.document = win.document as unknown as Document;
    globalThis.window = win as unknown as typeof globalThis.window;
    Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
    globalThis.requestAnimationFrame = cb => setTimeout(() => cb(Date.now()), 0) as unknown as number;
    globalThis.cancelAnimationFrame = id => clearTimeout(id);
    const groundSpy = vi.spyOn(routeGround, 'groundAlong').mockImplementation(async points => new Float32Array(points.length).fill(Number.NaN));
    const downloadSpy = vi.spyOn(routeExport, 'download').mockImplementation(() => {});
    try {
      const root = document.createElement('div');
      const host = document.createElement('div');
      host.id = 'route-host';
      root.appendChild(host);
      document.body.appendChild(root);

      const build = makeBuild('gfs', '2026-03-30T00:00:00Z', 24, '20260330T000000Z-00000000-0000-4000-8000-000000000003');
      const startup = createStartup('', null, false);
      const store = createPreviewStore(startup.initial);
      store.writer.forecast({ build, selectedFrame: 'h12', timeZone: 'Europe/Paris' });

      const map = mockMap(root);
      const hint = vi.fn();
      const cliffLaunch = { lat: 45.8427, lon: 6.23, name: 'Cliff Launch', altitude: 1570 };
      const goalLaunch = { lat: 45.9, lon: 6.3, name: 'Goal Launch', altitude: 900 };
      const launch = vi.fn((at: { lat: number; lon: number }, radiusM: number) => {
        const dLat = (cliffLaunch.lat - at.lat) * 111_320;
        const dLon = (cliffLaunch.lon - at.lon) * 111_320 * Math.cos(at.lat * Math.PI / 180);
        if (Math.hypot(dLat, dLon) <= radiusM) return cliffLaunch;
        const gLat = (goalLaunch.lat - at.lat) * 111_320;
        const gLon = (goalLaunch.lon - at.lon) * 111_320 * Math.cos(at.lat * Math.PI / 180);
        if (Math.hypot(gLat, gLon) <= radiusM) return goalLaunch;
        return null;
      });

      const ctx = {
        store,
        aborted: () => false,
        intent: () => store.view.intent.peek(),
        state: { routeRun: false },
        services: {
          api: { routePack: () => new Promise(() => {}) },
          windCache: {},
          forecastScheduler: { fetch: () => new Promise(() => {}) }
        },
        live: { map, channels: [], camera: { zoneAt: () => ({ timeZone: 'Europe/Paris', fallback: false }) } }
      } as unknown as PreviewContext;

      const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
        root, hint, snap: () => null, launch,
        selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
      });

      // Valley waypoint ~300 m south of cliffLaunch, plus goalLaunch; DEM missing.
      const valleyRoute = encodeRoute([{ lat: 45.84, lon: 6.23 }, { lat: goalLaunch.lat, lon: goalLaunch.lon }]);
      session.restore(valleyRoute, false);
      await flush();

      const button = (label: string) => [...host.querySelectorAll('button')].find(el => el.textContent === label) as HTMLButtonElement;

      // Task export (.xctsk) must block (#526) instead of substituting the 300 m cliff launch's 1570 m altitude.
      button('.xctsk').click();
      await flush();
      expect(downloadSpy).not.toHaveBeenCalled();
      expect(hint).toHaveBeenCalledWith('No ground heights');
      expect(button('.xctsk').disabled).toBe(true);

      // GPX export proceeds without fabricating <ele>1570</ele> for the valley waypoint.
      button('.gpx').click();
      await flush();
      expect(downloadSpy).toHaveBeenCalledTimes(1);
      const gpxText = downloadSpy.mock.calls[0]![0].text;
      expect(gpxText).toContain('<wpt lat="45.840000" lon="6.230000"><name>TP01</name></wpt>');
      expect(gpxText).not.toContain('<ele>1570</ele>');
      expect(gpxText).toContain('<ele>900</ele>');

      // Exact-launch turnpoints explicitly selected still export task heights when DEM is missing.
      downloadSpy.mockClear();
      hint.mockClear();
      session.restore(encodeRoute([{ lat: cliffLaunch.lat, lon: cliffLaunch.lon }, { lat: goalLaunch.lat, lon: goalLaunch.lon }]), false);
      await flush();
      expect(button('.xctsk').disabled).toBe(false);
      button('.xctsk').click();
      await flush();
      expect(hint).not.toHaveBeenCalledWith('No ground heights');
      expect(downloadSpy).toHaveBeenCalledTimes(1);
      const xctsk = JSON.parse(downloadSpy.mock.calls[0]![0].text);
      expect(xctsk.turnpoints.map((tp: { waypoint: { altSmoothed?: number } }) => tp.waypoint.altSmoothed)).toEqual([1570, 900]);

      session.restore(null, false);
      await flush();
    } finally {
      groundSpy.mockRestore();
      downloadSpy.mockRestore();
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancelRaf;
      void win.happyDOM.close();
    }
  });
});
