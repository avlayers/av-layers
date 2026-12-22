// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtureBuild } from '~tests/forecast-fixture';
import { createDismissStack } from '../../app/dismiss-stack';
import type { PreviewCommands } from '../../app/preview-commands';
import {
  glide3D,
  parseSnowglobeSearch,
  setSnowglobeLiveUrlConfig,
  snowglobeGlide,
  snowglobeOpen,
  withSnowglobeUrl
} from '../../app/snowglobe-state';
import { createStartup } from '../../app/startup';
import { App } from '../../shell/app';
import { createPreviewStore } from '../../stores/app-store';
import { GlidePanel } from '../glide/glide-panel';
import { buildSnowglobeFrameData, CLOUD_VOL_XZ, CLOUD_VOL_Y, resolveDaylightFrames, sunDirectionWorld } from './snowglobe-data';
import { SnowglobeRenderer } from './snowglobe-gl';
import type { SnowglobeTerrain } from './snowglobe-tiles';

describe('snowglobe daylight progression and shell wiring', () => {
  let host: HTMLElement;

  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('.css')) return new Response('', { status: 200, headers: { 'content-type': 'text/css' } });
      return new Response(null, { status: 404 });
    });
    host = document.createElement('div');
    host.className = 'app';
    document.body.append(host);
  });

  afterEach(() => {
    snowglobeOpen.value = false;
    snowglobeGlide.value = null;
    render(null, host);
    host.remove();
    vi.restoreAllMocks();
  });

  it('filters out night frames and keeps chronological daylight hours for the selected local day', () => {
    const startMs = Date.UTC(2026, 11, 21, 11, 0, 0);
    const frames = Array.from({ length: 36 }, (_, step) => {
      const iso = new Date(startMs + step * 3_600_000).toISOString();
      return { id: `f${String(step).padStart(2, '0')}`, validTime: iso, intervalStart: iso, intervalEnd: iso };
    });
    const base = fixtureBuild();
    const build = {
      ...base,
      manifest: { ...base.manifest, frames }
    };
    // Mt Maude / Wanaka, NZ (UTC+13 in December summer)
    const wanaka = { lat: -44.67, lon: 169.19 };
    const middayUtcMs = Date.UTC(2026, 11, 22, 1, 0, 0); // 14:00 NZDT
    const daylight = resolveDaylightFrames(build, wanaka, middayUtcMs, 'Pacific/Auckland');

    expect(daylight.length).toBeGreaterThanOrEqual(12);
    expect(daylight.length).toBeLessThan(20);
    for (const item of daylight) {
      expect(item.sunElevationDeg).toBeGreaterThan(-3);
    }
    for (let i = 1; i < daylight.length; i++) {
      expect(daylight[i]!.validMs).toBeGreaterThan(daylight[i - 1]!.validMs);
    }
  });

  it('maps solar azimuth and elevation into Y-up world coordinates (+X east, -Z north)', () => {
    const wanaka = { lat: -44.67, lon: 169.19 };
    const morningMs = Date.UTC(2026, 11, 21, 19, 30, 0); // 08:30 NZDT -> sun in east (+X)
    const afternoonMs = Date.UTC(2026, 11, 22, 4, 30, 0); // 17:30 NZDT -> sun in west (-X)

    const [mx, my] = sunDirectionWorld(wanaka, morningMs);
    const [ax, ay] = sunDirectionWorld(wanaka, afternoonMs);

    expect(mx).toBeGreaterThan(0.2);
    expect(my).toBeGreaterThan(0.15);
    expect(ax).toBeLessThan(-0.2);
    expect(ay).toBeGreaterThan(0.15);
  });

  it('renders the 3D view button on an open PointCard and mounts SnowglobeView above the live Clock', async () => {
    const build = fixtureBuild();
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id, timeZone: 'Pacific/Auckland' });
    store.writer.point({
      open: true,
      at: { lat: -44.67, lon: 169.19 },
      location: 'Mt Maude',
      elevationM: 1180,
      validMs: Date.parse(build.manifest.frames[0]!.validTime),
      card: {
        liftMslM: 2340,
        liftAglM: 1160,
        dryTopMslM: 2340,
        climbMps: 2.4,
        windMps: 4.1,
        windFromDeg: 270,
        gustMps: 6.2,
        launchGustKmh: 22,
        cloudBase: false,
        noLift: false,
        sheared: false,
        stars: null
      }
    });

    const selectFrameId = vi.fn();
    const commands = {
      selectLayer: vi.fn(),
      selectRidge: vi.fn(),
      prepareLayer: vi.fn(),
      hint: vi.fn(),
      setWind: vi.fn(),
      showReticle: vi.fn(),
      toggleWeatherLayer: vi.fn(),
      prepareWeatherChannel: vi.fn(),
      selectReference: vi.fn(),
      selectFrameId,
      pointElsewhere: () => null,
      closePoint: vi.fn(),
      toggleSaved: vi.fn(),
      retryPacks: vi.fn(),
      pointAction: vi.fn(),
      revealPoint: vi.fn()
    } as unknown as PreviewCommands;

    await act(async () => {
      render(<App store={store} commands={commands} />, host);
    });

    // No standalone 3D icon in the PointCard header; "3D view" lives inside the `...` (More) overflow menu!
    expect(host.querySelector('.point-head-tools > [data-point-action="snowglobe"]')).toBeNull();
    const moreDetails = host.querySelector<HTMLDetailsElement>('details.point-more');
    expect(moreDetails).not.toBeNull();
    moreDetails!.open = true;

    const trigger = host.querySelector<HTMLButtonElement>('.point-more-body [data-point-action="snowglobe"]');
    expect(trigger).not.toBeNull();
    expect(trigger?.textContent).toContain('3D view');

    await act(async () => {
      trigger!.click();
    });
    await vi.waitFor(() => {
      expect(host.querySelector('#snowglobe-view')).not.toBeNull();
    }, { timeout: 4000 });

    const sg = host.querySelector('#snowglobe-view');
    expect(sg).not.toBeNull();
    expect(host.dataset.snowglobe).toBe('');
    // Ridge lift and Glide ring are off by default; Lift, Clouds, and Wind are on by default, and altitudes display in MSL
    expect(sg?.querySelector('button[aria-label="Ridge lift"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(sg?.querySelector('button[aria-label="Glide ring"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(sg?.querySelector('button[aria-label="Top of lift"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(sg?.textContent).toContain('MSL');
    const clockFoot = host.querySelector<HTMLElement>('#clock-foot');
    expect(clockFoot).not.toBeNull();
    expect(sg?.textContent).toContain('Mt Maude');

    // Pressing or dragging on #clock-foot must never trigger dismiss-stack outside-close on SnowglobeView!
    const ac = new AbortController();
    const popovers = createDismissStack(document, ac.signal);
    document.addEventListener('pointerdown', e => { popovers.pressOutside(e.target); }, { signal: ac.signal });
    await act(async () => {
      clockFoot!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(host.querySelector('#snowglobe-view')).not.toBeNull();
    ac.abort();

    const back = host.querySelector<HTMLButtonElement>('.sg-back');
    expect(back).not.toBeNull();
    await act(async () => {
      back!.click();
    });

    expect(host.querySelector('#snowglobe-view')).toBeNull();
    expect(host.dataset.snowglobe).toBeUndefined();
  });

  it('distinguishes basin-pooled valley fog from discrete flat-base Cumulus cells with blue-sky lanes', () => {
    const heights = new Float32Array(129 * 129);
    const tex64 = new Float32Array(64 * 64).fill(300);
    // Synthetic peak (1,400 m) rising out of a 200 m valley basin
    const terrain: SnowglobeTerrain = {
      center: { lat: 47.5, lon: -121.98 },
      metresPerLon: 75_000,
      centerElevM: 900,
      minElevM: 200,
      maxElevM: 1400,
      heights,
      heightTex64: tex64,
      elevAt: (e, n) => (Math.hypot(e, n) < 3500 ? 1350 : 220)
    };

    const cell = (value: number | null, support = 0) => ({
      value,
      status: (value === null ? 'no-usable-lift' : 'valid') as 'no-usable-lift' | 'valid',
      support,
      interpolated: false,
      surfaceId: 's0'
    });

    const fogFrame = buildSnowglobeFrameData('f0', Date.UTC(2026, 11, 22, 16), terrain, null, {
      id: 'f0',
      validTime: '2026-12-22T16:00:00Z',
      intervalStart: '2026-12-22T16:00:00Z',
      intervalEnd: '2026-12-22T16:00:00Z',
      layers: {
        'usable-lift-msl': cell(null),
        'surface-lcl-msl': cell(460),
        'cloud-cover-low': cell(62),
        visibility: cell(1500),
        'sfc-temp-c': cell(4.0),
        'sfc-dewpoint-c': cell(3.6)
      }
    }, null);

    expect(fogFrame.hasClouds).toBe(true);
    // Valley basin inside disc (ix=26, iz=26 -> r~9.6 km, 220 m ground) has Regime A fog (G=20), while center 1,350 m summit stays clear
    const mid = Math.floor(CLOUD_VOL_XZ / 2);
    let valleyFogCount = 0;
    let summitFogCount = 0;
    for (let iy = 0; iy < CLOUD_VOL_Y; iy++) {
      const vOff = (26 + 26 * CLOUD_VOL_XZ + iy * CLOUD_VOL_XZ * CLOUD_VOL_XZ) * 2;
      const sOff = (mid + mid * CLOUD_VOL_XZ + iy * CLOUD_VOL_XZ * CLOUD_VOL_XZ) * 2;
      if (fogFrame.cloudVolume[vOff]! > 20 && fogFrame.cloudVolume[vOff + 1] === 20) valleyFogCount++;
      if (fogFrame.cloudVolume[sOff]! > 20) summitFogCount++;
    }
    expect(valleyFogCount).toBeGreaterThan(4);
    expect(summitFogCount).toBe(0);

    // Scattered high-base Cumulus (36% mid-cloud at 2,400 m LCL) keeps clear blue-sky gaps between discrete Cu cells
    const cuFrame = buildSnowglobeFrameData('f1', Date.UTC(2026, 11, 22, 21), terrain, null, {
      id: 'f1',
      validTime: '2026-12-22T21:00:00Z',
      intervalStart: '2026-12-22T21:00:00Z',
      intervalEnd: '2026-12-22T21:00:00Z',
      layers: {
        'usable-lift-msl': cell(2320, 32),
        'thermal-velocity': cell(2.2),
        'surface-lcl-msl': cell(2420),
        'cloud-cover-low': cell(0),
        'cloud-cover-mid': cell(36)
      }
    }, null);

    expect(cuFrame.hasClouds).toBe(true);
    let cloudyColumns = 0;
    let clearSkyColumns = 0;
    for (let iz = 16; iz < CLOUD_VOL_XZ - 16; iz++) {
      for (let ix = 16; ix < CLOUD_VOL_XZ - 16; ix++) {
        let colMax = 0;
        for (let iy = 0; iy < CLOUD_VOL_Y; iy++) {
          const off = (ix + iz * CLOUD_VOL_XZ + iy * CLOUD_VOL_XZ * CLOUD_VOL_XZ) * 2;
          if (cuFrame.cloudVolume[off]! > colMax) colMax = cuFrame.cloudVolume[off]!;
        }
        if (colMax > 30) cloudyColumns++;
        else clearSkyColumns++;
      }
    }
    expect(cloudyColumns).toBeGreaterThan(150);
    expect(clearSkyColumns).toBeGreaterThan(400);
  });

  it('renders the 3D view button next to Share in GlidePanel and syncs the 3D glide flight path HUD', async () => {
    const on3D = vi.fn(() => { snowglobeOpen.value = true; });
    const onShare = vi.fn();
    await act(async () => {
      render(
        <GlidePanel
          at={{ name: 'Tiger Mountain', lat: 47.503, lon: -121.983 }}
          settings={{ ratio: 8.5, speedKmh: 36, extraM: 0, extraSinkMs: 0.5 }}
          ground={880}
          mode="Forecast"
          pinned={false}
          units="imperial"
          hit={null}
          status={null}
          returning={false}
          pending={false}
          onForecast={() => {}}
          onChange={() => {}}
          onMode={() => {}}
          onProbe={() => {}}
          onRetry={() => {}}
          onRelease={() => {}}
          onFit={() => {}}
          on3D={on3D}
          onShare={onShare}
          onClose={() => {}}
        />,
        host
      );
    });

    const headTools = [...host.querySelectorAll<HTMLButtonElement>('.glide-head button')];
    const labels = headTools.map(btn => btn.getAttribute('aria-label'));
    expect(labels).toContain('3D view');
    expect(labels).toContain('Share');
    // 3D view button sits immediately before Share in the Glide header
    expect(labels.indexOf('3D view')).toBe(labels.indexOf('Share') - 1);

    glide3D(
      { lat: 47.503, lon: -121.983, name: 'Tiger Mountain' },
      880,
      { extraM: 0, ratio: 8.5 },
      { lat: 47.532, lon: -122.028 },
      {
        missing: '',
        flight: {
          arrival: 260,
          distance: 4800,
          path: [
            { xy: [-121.983, 47.503], altitude: 880, ground: 880, distance: 0 },
            { xy: [-122.005, 47.518], altitude: 620, ground: 240, distance: 2400 },
            { xy: [-122.028, 47.532], altitude: 380, ground: 120, distance: 4800 }
          ]
        }
      }
    );
    expect(snowglobeGlide.value?.path.length).toBe(3);
    expect(snowglobeGlide.value?.arrivalM).toBe(260);

    headTools[labels.indexOf('3D view')]!.click();
    expect(on3D).toHaveBeenCalledTimes(1);
    expect(snowglobeOpen.value).toBe(true);
  });

  it('clicking on the 3D terrain selects a new point in Point mode or updates arrival in Glide mode', async () => {
    const fakeGl = new Proxy({}, {
      get: (_target, prop) => {
        if (prop === 'getShaderParameter' || prop === 'getProgramParameter') return () => true;
        if (prop === 'getExtension') return () => null;
        if (typeof prop === 'string' && prop.startsWith('create')) return () => ({});
        if (typeof prop === 'string' && prop === prop.toUpperCase()) return 1;
        return () => {};
      }
    }) as unknown as WebGL2RenderingContext;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((contextId: string) => (
      contextId === 'webgl2' ? fakeGl : null
    ) as never);
    vi.spyOn(SnowglobeRenderer.prototype, 'start').mockImplementation(() => {});

    const build = fixtureBuild();
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id, timeZone: 'America/Los_Angeles' });
    store.writer.point({
      open: true,
      at: { lat: 47.503, lon: -121.983 },
      location: 'Tiger Mountain',
      elevationM: 880,
      validMs: Date.parse(build.manifest.frames[0]!.validTime)
    });

    const pickPoint = vi.fn((pt: { lat: number; lon: number }) => {
      store.writer.point({
        open: true,
        at: pt,
        location: `${pt.lat.toFixed(3)}°, ${pt.lon.toFixed(3)}°`,
        busy: true
      });
    });
    const commands = {
      selectLayer: vi.fn(),
      selectRidge: vi.fn(),
      prepareLayer: vi.fn(),
      hint: vi.fn(),
      setWind: vi.fn(),
      showReticle: vi.fn(),
      toggleWeatherLayer: vi.fn(),
      prepareWeatherChannel: vi.fn(),
      selectReference: vi.fn(),
      selectFrameId: vi.fn(),
      pickPoint,
      openSite: vi.fn(),
      pointElsewhere: () => null,
      closePoint: vi.fn(),
      toggleSaved: vi.fn(),
      retryPacks: vi.fn(),
      pointAction: vi.fn(),
      revealPoint: vi.fn()
    } as unknown as PreviewCommands;

    const setFocusSpy = vi.spyOn(SnowglobeRenderer.prototype, 'setPointFocus');
    const setTerrainSpy = vi.spyOn(SnowglobeRenderer.prototype, 'setTerrain');
    const pickTerrainSpy = vi.spyOn(SnowglobeRenderer.prototype, 'pickTerrain').mockReturnValue({
      eastM: 2_200,
      northM: -1_400,
      elevM: 640
    });

    snowglobeOpen.value = true;
    await act(async () => {
      render(<App store={store} commands={commands} />, host);
    });
    await vi.waitFor(() => {
      expect(host.querySelector('#snowglobe-view .sg-canvas')).not.toBeNull();
      // Wait for loadSnowglobeTerrain to finish so .sg-status switches away from 'Terrain'
      expect(host.querySelector('#snowglobe-view .sg-status')?.textContent).not.toBe('Terrain');
    }, { timeout: 4000 });

    const canvas = host.querySelector<HTMLCanvasElement>('#snowglobe-view .sg-canvas')!;
    canvas.setPointerCapture = vi.fn();

    const terrainLoadsBeforeClick = setTerrainSpy.mock.calls.length;
    await act(async () => {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 240, clientY: 200, bubbles: true }));
      canvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 241, clientY: 200, bubbles: true }));
    });
    expect(pickPoint).toHaveBeenCalledTimes(1);
    const pickedPoint = pickPoint.mock.calls[0]![0] as { lat: number; lon: number };
    expect(pickedPoint.lon).toBeGreaterThan(-121.983);
    expect(pickedPoint.lat).toBeLessThan(47.503);
    // Intra-basin 3D hop glides the camera via setPointFocus without reloading the 30 km terrain mesh!
    expect(setFocusSpy).toHaveBeenCalledWith(expect.objectContaining({
      eastM: expect.closeTo(2_200, 1),
      northM: expect.closeTo(-1_400, 1),
      animate: true
    }));
    expect(setTerrainSpy.mock.calls.length).toBe(terrainLoadsBeforeClick);

    // Consolidated Glide + Point Explorer mode:
    // 1. Tapping the in-dock "Glide ring" toggle projects the full 3D glide ring from the current launch (2200, -1400)!
    const glideBtn = host.querySelector<HTMLButtonElement>('#snowglobe-view button[aria-label="Glide ring"]');
    expect(glideBtn).not.toBeNull();
    expect(glideBtn?.getAttribute('aria-pressed')).toBe('false');
    await act(async () => {
      glideBtn!.click();
    });
    expect(glideBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('#snowglobe-view')?.textContent).toContain('Glide 8:1');

    // 2. Clicking INSIDE the reachable 3D glide ring sets/adjusts the 3D Glide Arrival Target without moving launch!
    pickTerrainSpy.mockReturnValue({ eastM: 4_000, northM: -1_400, elevM: 0 });
    await act(async () => {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, clientX: 260, clientY: 210, bubbles: true }));
      canvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientX: 260, clientY: 210, bubbles: true }));
    });
    expect(pickPoint).toHaveBeenCalledTimes(1);
    expect(host.querySelector('#snowglobe-view')?.textContent).toContain('AGL');

    // 3. Clicking OUTSIDE the reachable 3D glide ring Red-Ring Jumps the Launch to the new ridge and recalculates glide!
    pickTerrainSpy.mockReturnValue({ eastM: 12_500, northM: 7_000, elevM: 920 });
    await act(async () => {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 3, clientX: 310, clientY: 160, bubbles: true }));
      canvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 3, clientX: 310, clientY: 160, bubbles: true }));
    });
    expect(pickPoint).toHaveBeenCalledTimes(2);
    expect(glideBtn?.getAttribute('aria-pressed')).toBe('true');

    // 4. When synced with 2D GlidePanel (`glide3D`), clicking inside the glide ring also forwards to `glidePick`!
    const glidePick = vi.fn();
    glide3D(store.view.point.value.at!, 880, { extraM: 0, ratio: 8.5 }, null, null, glidePick);
    pickTerrainSpy.mockReturnValue({ eastM: 10_500, northM: 6_200, elevM: 120 });
    await act(async () => {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 4, clientX: 270, clientY: 205, bubbles: true }));
      canvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 4, clientX: 270, clientY: 205, bubbles: true }));
    });
    expect(glidePick).toHaveBeenCalledTimes(1);
  });

  it('encodes & restores 3D deep-link URL state, wind sectors, share/snapshot tools, and multi-turnpoint XC route stepping', async () => {
    const fakeGl = new Proxy({}, {
      get: (_target, prop) => {
        if (prop === 'getShaderParameter' || prop === 'getProgramParameter') return () => true;
        if (prop === 'getExtension') return () => null;
        if (typeof prop === 'string' && prop.startsWith('create')) return () => ({});
        if (typeof prop === 'string' && prop === prop.toUpperCase()) return 1;
        return () => {};
      }
    }) as unknown as WebGL2RenderingContext;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((contextId: string) => (
      contextId === 'webgl2' ? fakeGl : null
    ) as never);

    // 1. Round-trip shareable 3D URL parameters (`3d=1`, azimuth, pitch, glide ratio, TOL start, target, ridge, airspace)
    snowglobeOpen.value = true;
    setSnowglobeLiveUrlConfig({
      azimuthDeg: 214.4,
      elevDeg: 14.2,
      glide: true,
      glideRatio: 10,
      glideFromTol: true,
      glideTo: { lat: 19.0842, lon: -100.1321 },
      ridge: true,
      airspace: true
    });
    const encodedUrl = withSnowglobeUrl('https://windmark.app/?lat=19.062&lon=-100.106&z=12');
    expect(encodedUrl).toContain('3d=1');
    expect(encodedUrl).toContain('3da=214');
    expect(encodedUrl).toContain('3dg=10');
    expect(encodedUrl).toContain('3dtol=1');
    expect(encodedUrl).toContain('3dt=19.0842%2C-100.1321');
    const parsed = parseSnowglobeSearch(new URL(encodedUrl).search);
    expect(parsed).toEqual({
      azimuthDeg: 214,
      elevDeg: 14,
      glide: true,
      glideRatio: 10,
      glideFromTol: true,
      glideTo: { lat: 19.0842, lon: -100.1321 },
      ridge: true,
      airspace: true
    });

    // 2. Encode a 3-turnpoint XC route in `window.location.search` and verify turnpoint stepping + launch wind sectors!
    const { encodeRoute } = await import('../route/route-model');
    const routeStr = encodeRoute([
      { lat: 19.062, lon: -100.106 },
      { lat: 19.098, lon: -100.132 },
      { lat: 19.145, lon: -100.151 }
    ]);
    const prevHref = window.location.href;
    const base = fixtureBuild();
    const startMs = Date.UTC(2026, 11, 22, 18, 0, 0);
    const frames = [0, 1, 2, 3].map(h => {
      const iso = new Date(startMs + h * 3_600_000).toISOString();
      return { id: `f0${h}`, validTime: iso, intervalStart: iso, intervalEnd: iso };
    });
    const build = { ...base, manifest: { ...base.manifest, frames } };
    window.history.replaceState(null, '', `/?route=${encodeURIComponent(routeStr)}&routeSpeed=10&routeAt=${encodeURIComponent(frames[0]!.validTime)}&3d=1`);

    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build, selectedFrame: 'f00', timeZone: 'America/Mexico_City' });
    store.writer.point({
      open: true,
      at: { lat: 19.062, lon: -100.106 },
      location: 'El Peñon',
      elevationM: 2250,
      site: { lat: 19.062, lon: -100.106, altitude: 2255, wind: 0b00_10_10_00_00_00_00_00 },
      validMs: startMs,
      card: {
        liftMslM: 3360,
        liftAglM: 1110,
        dryTopMslM: 3360,
        climbMps: 2.8,
        windMps: 3.4,
        windFromDeg: 225,
        gustMps: 5.0,
        launchGustKmh: 18,
        cloudBase: true,
        noLift: false,
        sheared: false,
        stars: null
      }
    });

    const selectFrameId = vi.fn();
    const shareView = vi.fn();
    const pickPoint = vi.fn();
    const commands = {
      selectLayer: vi.fn(),
      selectRidge: vi.fn(),
      prepareLayer: vi.fn(),
      hint: vi.fn(),
      setWind: vi.fn(),
      showReticle: vi.fn(),
      toggleWeatherLayer: vi.fn(),
      prepareWeatherChannel: vi.fn(),
      selectReference: vi.fn(),
      selectFrameId,
      shareView,
      pickPoint,
      openSite: vi.fn(),
      pointElsewhere: () => null,
      closePoint: vi.fn(),
      toggleSaved: vi.fn(),
      retryPacks: vi.fn(),
      pointAction: vi.fn(),
      revealPoint: vi.fn()
    } as unknown as PreviewCommands;

    const setFocusSpy = vi.spyOn(SnowglobeRenderer.prototype, 'setPointFocus');
    const setRouteSpy = vi.spyOn(SnowglobeRenderer.prototype, 'setRoute');
    vi.spyOn(SnowglobeRenderer.prototype, 'start').mockImplementation(() => {});

    await act(async () => {
      render(<App store={store} commands={commands} />, host);
    });
    await vi.waitFor(() => {
      expect(host.querySelector('#snowglobe-view')).not.toBeNull();
    }, { timeout: 4000 });

    // Launch wind-sector wedge mask & live surface wind alignment are forwarded into the 3D renderer
    expect(setFocusSpy).toHaveBeenCalledWith(expect.objectContaining({
      windSectors: 0b00_10_10_00_00_00_00_00,
      surfaceWindFromDeg: 225,
      surfaceWindMps: 3.4
    }));

    // 3D Multi-turnpoint XC route cylinders/ribbons & turnpoint time-stepper are active
    expect(setRouteSpy).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Start' }),
        expect.objectContaining({ label: 'TP1' }),
        expect.objectContaining({ label: 'Goal' })
      ]),
      0
    );
    expect(host.querySelector('#snowglobe-view')?.textContent).toContain('Start 1/3');

    const nextTpBtn = host.querySelector<HTMLButtonElement>('#snowglobe-view button[aria-label="Next turnpoint"]');
    expect(nextTpBtn).not.toBeNull();
    await act(async () => {
      nextTpBtn!.click();
    });
    expect(host.querySelector('#snowglobe-view')?.textContent).toContain('TP1 2/3');
    expect(pickPoint).toHaveBeenCalledWith(expect.objectContaining({ lat: expect.closeTo(19.098, 2) }));
    expect(selectFrameId).toHaveBeenCalled();

    // Share 3D view & Save 3D snapshot buttons are mounted in `.sg-top-tools`
    const shareBtn = host.querySelector<HTMLButtonElement>('#snowglobe-view button[aria-label="Share 3D view"]');
    const snapBtn = host.querySelector<HTMLButtonElement>('#snowglobe-view button[aria-label="Save 3D snapshot"]');
    expect(shareBtn).not.toBeNull();
    expect(snapBtn).not.toBeNull();
    await act(async () => {
      shareBtn!.click();
    });
    expect(shareView).toHaveBeenCalledTimes(1);

    window.history.replaceState(null, '', prevHref);
  });
});
