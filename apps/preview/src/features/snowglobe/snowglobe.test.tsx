// @vitest-environment happy-dom
import { PointSeriesController, type GeoPoint, type PointSeriesLoader } from '@av/client';
import { CLOUD_SUPPORT_MASK, SUPPORT_OVERDEVELOPED } from '@av/contracts/layers';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '~tests/client-fetch';
import { fixtureBuild } from '~tests/forecast-fixture';
import { createDismissStack } from '../../app/dismiss-stack';
import type { PreviewCommands } from '../../app/preview-commands';
import { installShortcuts } from '../../app/shortcuts';
import {
  parseSnowglobeSearch,
  resetSnowglobeState,
  setSnowglobeLiveUrlConfig,
  setSnowglobeUrlFlushHook,
  snowglobe3D,
  snowglobeGlide,
  snowglobeOpen,
  syncSnowglobeFromSearch,
  withoutSnowglobeSearch,
  withSnowglobeUrl
} from '../../app/snowglobe-state';
import { createStartup } from '../../app/startup';
import { App } from '../../shell/app';
import { createPreviewStore } from '../../stores/app-store';
import { GlidePanel } from '../glide/glide-panel';
import { siteTileAt as tileKey } from '@av/client/sites';
import { SiteCatalog } from '../sites/site-catalog';
import { ensureSatelliteMeta } from '../map/basemap';
import {
  buildSnowglobeFrameData,
  CLOUD_VOL_XZ,
  CLOUD_VOL_Y,
  loadSnowglobeFrame,
  sunDirectionWorld,
  upgradeSnowglobeFrameProfile
} from './snowglobe-data';
import { createSnowglobeGestures, SnowglobeRenderer, type SnowglobeAnchors } from './snowglobe-gl';
import { createSnowglobePinDom, parseCreditSegments, syncSnowglobePins } from './snowglobe-pins';
import * as snowglobeScene from './snowglobe-scene';
import { buildSnowglobeSceneGeometry, sampleWind3D } from './snowglobe-scene';
import * as snowglobeTiles from './snowglobe-tiles';
import { TERRAIN_GRID, type SnowglobeTerrain } from './snowglobe-tiles';

function makeSyntheticTerrain(center = { lat: 47.503, lon: -121.983 }, ridgeElevM = 880, valleyElevM = 120): SnowglobeTerrain {
  const heights = new Float32Array(TERRAIN_GRID * TERRAIN_GRID);
  const elevAt = (eastM: number, northM: number) => {
    const dCenter = Math.hypot(eastM, northM);
    const dPeak2 = Math.hypot(eastM - 2_200, northM + 1_400);
    return Math.max(valleyElevM, ridgeElevM - Math.min(dCenter, dPeak2) * 0.38);
  };
  for (let r = 0; r < TERRAIN_GRID; r++) {
    const nM = ((r / (TERRAIN_GRID - 1)) * 2 - 1) * 15_000;
    for (let c = 0; c < TERRAIN_GRID; c++) {
      const eM = ((c / (TERRAIN_GRID - 1)) * 2 - 1) * 15_000;
      heights[r * TERRAIN_GRID + c] = elevAt(eM, nM);
    }
  }
  const heightTex64 = new Float32Array(64 * 64).fill(valleyElevM);
  return {
    center,
    metresPerLon: Math.cos(center.lat * (Math.PI / 180)) * 111_320,
    heights,
    heightTex64,
    minElevM: valleyElevM,
    maxElevM: ridgeElevM,
    centerElevM: ridgeElevM,
    elevAt
  };
}

function makeFakeWebGL2(): WebGL2RenderingContext {
  return new Proxy({}, {
    get: (_target, prop) => {
      if (prop === 'getShaderParameter' || prop === 'getProgramParameter') return () => true;
      if (prop === 'getExtension') return () => null;
      if (typeof prop === 'string' && prop.startsWith('create')) return () => ({});
      if (typeof prop === 'string' && prop === prop.toUpperCase()) return 1;
      return () => {};
    }
  }) as unknown as WebGL2RenderingContext;
}

describe('snowglobe daylight progression, atmospheric invariants, and shell wiring', () => {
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
    window.dispatchEvent(new Event('online'));
    window.history.replaceState(null, '', '/');
    resetSnowglobeState();
    render(null, host);
    host.remove();
    vi.restoreAllMocks();
  });

  it('loads one frame on demand (2 /samples, 0 duplicate /profile when co-located, 1 center /profile off-center, and 0 /samples offline)', async () => {
    const terrain = makeSyntheticTerrain();
    const base = fixtureBuild();
    const build = {
      ...base,
      manifest: {
        ...base.manifest,
        layers: ['usable-lift-msl', 'thermal-velocity', 'surface-lcl-msl', 'cloud-cover-low', 'wind-10m-u', 'wind-10m-v', 'sfc-temp-c'] as never,
        surfaces: [
          {
            ...base.manifest.surfaces[0]!,
            kind: 'native' as const,
            layers: ['wind-10m-u', 'sfc-temp-c'] as never,
            profiles: {} as never
          }
        ]
      }
    };
    const frame0 = build.manifest.frames[0]!;
    const validMs = Date.parse(frame0.validTime);
    const cell = (value: number, support = 0) => ({
      value,
      status: 'valid' as const,
      support,
      interpolated: false,
      surfaceId: 's0'
    });
    const samples = vi.fn().mockImplementation(async (_b, req: { points: unknown[] }) => ({
      points: req.points.map((_, index) => ({
        index,
        sample: {
          frames: [{
            id: frame0.id,
            layers: {
              'usable-lift-msl': cell(1950, 32),
              'thermal-velocity': cell(2.0, 32),
              'surface-lcl-msl': cell(2050, 32),
              'cloud-cover-low': cell(25),
              'wind-10m-u': cell(3.0),
              'wind-10m-v': cell(1.0),
              'sfc-temp-c': cell(14)
            }
          }]
        }
      }))
    }));
    const profileFrame = {
      id: frame0.id,
      validTime: frame0.validTime,
      intervalStart: frame0.intervalStart,
      intervalEnd: frame0.intervalEnd,
      layers: { 'sfc-temp-c': cell(14) },
      profile: {
        status: 'valid' as const,
        modelTerrainM: 860,
        surfacePressureHpa: 915,
        levels: [
          { pressureHpa: 900, heightM: 920, temperatureC: 12, dewPointC: 6, uWindMps: 3.1, vWindMps: 0.8, omegaPaS: 0 },
          { pressureHpa: 820, heightM: 1650, temperatureC: 7, dewPointC: 2, uWindMps: 5.4, vWindMps: 2.2, omegaPaS: -0.5 }
        ]
      }
    };
    const profile = vi.fn().mockResolvedValue({ frames: [profileFrame] });
    const ac = new AbortController();

    // 1. Co-located PointSeries already holds `/profile`: 2 `/samples`, 0 `/profile`.
    const warm = await loadSnowglobeFrame({
      api: { samples, profile } as never,
      build,
      frameId: frame0.id,
      validMs,
      terrain,
      pointFrame: profileFrame as never,
      profileAtCenter: true,
      signal: ac.signal
    });
    expect(samples).toHaveBeenCalledTimes(2);
    expect(profile).not.toHaveBeenCalled();
    expect(warm?.spatialReady).toBe(true);
    expect(warm?.levels.length).toBe(2);

    // 2. Co-located cold open with `PointSeries` in flight (`skipProfileFetch: true`): 2 `/samples`, 0 duplicate `/profile`.
    samples.mockClear();
    const deferred = await loadSnowglobeFrame({
      api: { samples, profile } as never,
      build,
      frameId: frame0.id,
      validMs,
      terrain,
      profileAtCenter: true,
      skipProfileFetch: true,
      signal: ac.signal
    });
    expect(samples).toHaveBeenCalledTimes(2);
    expect(profile).not.toHaveBeenCalled();
    expect(deferred?.spatialReady).toBe(true);
    expect(deferred?.levels.length).toBe(0);

    // 3. Hopped off-center (`profileAtCenter: false`): 2 `/samples` + 1 canonical `terrain.center` `/profile`.
    samples.mockClear();
    const hopped = await loadSnowglobeFrame({
      api: { samples, profile } as never,
      build,
      frameId: frame0.id,
      validMs,
      terrain,
      pointFrame: profileFrame as never,
      profileAtCenter: false,
      signal: ac.signal
    });
    expect(samples).toHaveBeenCalledTimes(2);
    expect(profile).toHaveBeenCalledTimes(1);
    expect(profile.mock.calls[0]?.[1]).toMatchObject({
      lat: terrain.center.lat,
      lon: terrain.center.lon,
      frames: [frame0.id],
      layers: ['sfc-temp-c']
    });
    expect(hopped?.levels.length).toBe(2);

    // 4. Offline device pack (`offline` event, `build.fromDevice = true`): 0 `/samples`, 1 pack `/profile`.
    samples.mockClear();
    profile.mockClear();
    window.dispatchEvent(new Event('offline'));
    const offlineHop = { lat: 47.55, lon: -122.02 };
    const offlineData = await loadSnowglobeFrame({
      api: { samples, profile } as never,
      build: { ...build, fromDevice: true },
      frameId: frame0.id,
      validMs,
      terrain,
      offlineProfileAt: offlineHop,
      signal: ac.signal
    });
    expect(samples).not.toHaveBeenCalled();
    expect(profile).toHaveBeenCalledTimes(1);
    expect(profile.mock.calls[0]?.[1]).toMatchObject({ lat: offlineHop.lat, lon: offlineHop.lon });
    expect(offlineData?.spatialReady).toBe(false);
    expect(offlineData?.levels.length).toBe(2);
  });

  it('maps solar azimuth and elevation into Y-up world coordinates (+X east, -Z north)', () => {
    const wanaka = { lat: -44.67, lon: 169.19 };
    const morningMs = Date.UTC(2026, 11, 21, 19, 30, 0);
    const afternoonMs = Date.UTC(2026, 11, 22, 4, 30, 0);

    const [mx, my] = sunDirectionWorld(wanaka, morningMs);
    const [ax, ay] = sunDirectionWorld(wanaka, afternoonMs);

    expect(mx).toBeGreaterThan(0.2);
    expect(my).toBeGreaterThan(0.15);
    expect(ax).toBeLessThan(-0.2);
    expect(ay).toBeGreaterThan(0.15);
  });

  it('returns null from loadSnowglobeTerrain on missing DEM tiles and shows No terrain without inventing 0 m sea level', async () => {
    const ac = new AbortController();
    const missingTerrain = await snowglobeTiles.loadSnowglobeTerrain({ lat: 46.55, lon: 7.98 }, ac.signal);
    expect(missingTerrain).toBeNull();

    const fakeGl = makeFakeWebGL2();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((contextId: string) => (
      contextId === 'webgl2' ? fakeGl : null
    ) as never);
    vi.spyOn(SnowglobeRenderer.prototype, 'start').mockImplementation(() => {});

    const build = fixtureBuild();
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id, timeZone: 'Europe/Zurich' });
    store.writer.point({
      open: true,
      at: { lat: 46.55, lon: 7.98 },
      location: 'Grindelwald',
      validMs: Date.parse(build.manifest.frames[0]!.validTime)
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
      pointElsewhere: () => null,
      closePoint: vi.fn(),
      toggleSaved: vi.fn(),
      retryPacks: vi.fn(),
      pointAction: vi.fn(),
      revealPoint: vi.fn()
    } as unknown as PreviewCommands;

    snowglobeOpen.value = true;
    await act(async () => {
      render(<App store={store} commands={commands} />, host);
    });
    await vi.waitFor(() => {
      expect(host.querySelector('#snowglobe-view .sg-error')?.textContent).toContain('No terrain');
    }, { timeout: 4000 });
    expect(host.querySelector('#snowglobe-view')?.textContent).not.toContain('0 m MSL');
  });

  it('renders the 3D view button on an open PointCard without mutating selected Clock hour and preserves PointCard on Escape', async () => {
    const fakeGl = makeFakeWebGL2();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((contextId: string) => (
      contextId === 'webgl2' ? fakeGl : null
    ) as never);
    vi.spyOn(SnowglobeRenderer.prototype, 'start').mockImplementation(() => {});
    vi.spyOn(snowglobeTiles, 'loadSnowglobeTerrain').mockResolvedValue(makeSyntheticTerrain({ lat: -44.67, lon: 169.19 }, 1180, 320));

    const build = fixtureBuild();
    const nightIso = '2026-12-22T12:00:00Z'; // 01:00 NZDT
    const nightBuild = {
      ...build,
      manifest: {
        ...build.manifest,
        frames: [
          { id: 'night0', validTime: nightIso, intervalStart: nightIso, intervalEnd: nightIso },
          ...build.manifest.frames
        ]
      }
    };
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build: nightBuild, selectedFrame: 'night0', timeZone: 'Pacific/Auckland' });
    store.writer.point({
      open: true,
      at: { lat: -44.67, lon: 169.19 },
      location: 'Mt Maude',
      elevationM: 1180,
      validMs: Date.parse(nightIso),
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
    const closePoint = vi.fn();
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
      closePoint,
      toggleSaved: vi.fn(),
      retryPacks: vi.fn(),
      pointAction: vi.fn(),
      revealPoint: vi.fn()
    } as unknown as PreviewCommands;

    await act(async () => {
      render(<App store={store} commands={commands} />, host);
    });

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

    // Opening 3D view preserves the selected Clock hour.
    expect(selectFrameId).not.toHaveBeenCalled();

    const sg = host.querySelector('#snowglobe-view');
    expect(sg).not.toBeNull();
    // Header precedes canvas in DOM order for screen readers and keyboard navigation.
    const children = [...sg!.children];
    expect(children.findIndex(el => el.classList.contains('sg-head'))).toBeLessThan(
      children.findIndex(el => el.classList.contains('sg-canvas'))
    );
    expect(host.dataset.snowglobe).toBe('');
    expect(sg?.querySelector('button[aria-label="Ridge lift"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(sg?.querySelector('button[aria-label="Glide"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(sg?.querySelector('button[aria-label="Top of lift"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(sg?.querySelector('.sg-head button[aria-label="Share"]')).not.toBeNull();
    expect(sg?.querySelector('button[aria-label="Orbit"]')).toBeNull();
    expect(sg?.querySelector('button[aria-label="Save image"]')).toBeNull();
    expect(sg?.querySelector('button[aria-label="Play daylight"]')).toBeNull();
    expect(sg?.textContent).toContain('MSL');
    expect(sg?.textContent).toContain('Mt Maude');
    expect(sg?.textContent).not.toContain('Point only');

    const clockFoot = host.querySelector<HTMLElement>('#clock-foot');
    expect(clockFoot).not.toBeNull();

    // Pressing #clock-foot never triggers dismiss-stack outside-close on SnowglobeView
    const ac = new AbortController();
    const popovers = createDismissStack(document, ac.signal);
    document.addEventListener('pointerdown', e => { popovers.pressOutside(e.target); }, { signal: ac.signal });
    await act(async () => {
      clockFoot!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(host.querySelector('#snowglobe-view')).not.toBeNull();

    // Escape closes SnowglobeView first while keeping PointCard open.
    installShortcuts({
      root: host,
      signal: ac.signal,
      store,
      commands,
      popovers,
      point: { isOpen: () => true, back: closePoint },
      stepFrame: () => false
    });
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(snowglobeOpen.value).toBe(false);
    expect(closePoint).not.toHaveBeenCalled();
    expect(host.querySelector('#snowglobe-view')).toBeNull();
    expect(host.dataset.snowglobe).toBeUndefined();
    ac.abort();
  });

  it('distinguishes valley fog from flat-base Cumulus, withholds blue-day LCL, and never fabricates dry-valley fog or synthetic profile levels', () => {
    const heights = new Float32Array(TERRAIN_GRID * TERRAIN_GRID);
    const tex64 = new Float32Array(64 * 64).fill(300);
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

    // 1. Saturated low-visibility basin fog pools in the 220 m valley while keeping the 1,350 m summit clear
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

    // 2. Sunny alpine Cumulus day (`cloud-cover-low = 40%`, high LCL = 2,420 m, dry 14 K dewpoint spread in valley):
    // builds discrete Cu above LCL with blue-sky lanes and zero valley fog (`G === 20`).
    const cuFrame = buildSnowglobeFrameData('f1', Date.UTC(2026, 11, 22, 21), terrain, null, {
      id: 'f1',
      validTime: '2026-12-22T21:00:00Z',
      intervalStart: '2026-12-22T21:00:00Z',
      intervalEnd: '2026-12-22T21:00:00Z',
      layers: {
        'usable-lift-msl': cell(2380, 32),
        'thermal-velocity': cell(2.4),
        'surface-lcl-msl': cell(2420),
        'cloud-cover-low': cell(40),
        'cloud-cover-mid': cell(25),
        'sfc-temp-c': cell(22),
        'sfc-dewpoint-c': cell(8),
        'bl-wind-u': cell(4.2),
        'bl-wind-v': cell(1.5)
      }
    }, null);

    expect(cuFrame.hasClouds).toBe(true);
    expect(cuFrame.centerLclMslM).toBe(2420);
    // Missing `/profile` leaves `levels` empty without fabricating synthetic upper-air levels.
    expect(cuFrame.levels).toEqual([]);

    let cloudyColumns = 0;
    let clearSkyColumns = 0;
    let dryValleyFogVoxels = 0;
    const innerMargin = Math.round(CLOUD_VOL_XZ / 6);
    for (let iz = innerMargin; iz < CLOUD_VOL_XZ - innerMargin; iz++) {
      for (let ix = innerMargin; ix < CLOUD_VOL_XZ - innerMargin; ix++) {
        let colMax = 0;
        for (let iy = 0; iy < CLOUD_VOL_Y; iy++) {
          const off = (ix + iz * CLOUD_VOL_XZ + iy * CLOUD_VOL_XZ * CLOUD_VOL_XZ) * 2;
          if (cuFrame.cloudVolume[off]! > colMax) colMax = cuFrame.cloudVolume[off]!;
          if (cuFrame.cloudVolume[off]! > 0 && cuFrame.cloudVolume[off + 1] === 20) dryValleyFogVoxels++;
        }
        if (colMax > 30) cloudyColumns++;
        else clearSkyColumns++;
      }
    }
    expect(dryValleyFogVoxels).toBe(0);
    expect(cloudyColumns).toBeGreaterThan(100);
    expect(clearSkyColumns).toBeGreaterThan(400);

    // 3. Pure cloudless blue thermal day (`CLOUD_SUPPORT_MASK === 0`, high dry LCL): withholds `centerLclMslM` and clouds.
    const blueFrame = buildSnowglobeFrameData('f2', Date.UTC(2026, 11, 22, 20), terrain, null, {
      id: 'f2',
      validTime: '2026-12-22T20:00:00Z',
      intervalStart: '2026-12-22T20:00:00Z',
      intervalEnd: '2026-12-22T20:00:00Z',
      layers: {
        'usable-lift-msl': cell(2150, 0),
        'thermal-velocity': cell(2.1),
        'surface-lcl-msl': cell(3400),
        'cloud-cover-low': cell(0),
        'cloud-cover-mid': cell(0),
        'cloud-cover-high': cell(0),
        'sfc-temp-c': cell(24),
        'sfc-dewpoint-c': cell(3)
      }
    }, null);
    expect(blueFrame.centerLclMslM).toBeNull();
    expect(blueFrame.hasClouds).toBe(false);

    // 4. Dry wildfire smoke (`visibility = 4,000 m`, 21 K dewpoint spread): withholds valley fog.
    const smokeFrame = buildSnowglobeFrameData('f3', Date.UTC(2026, 11, 22, 21), terrain, null, {
      id: 'f3',
      validTime: '2026-12-22T21:00:00Z',
      intervalStart: '2026-12-22T21:00:00Z',
      intervalEnd: '2026-12-22T21:00:00Z',
      layers: {
        'usable-lift-msl': cell(2200, 0),
        'thermal-velocity': cell(2.0),
        'surface-lcl-msl': cell(3500),
        'cloud-cover-low': cell(0),
        'cloud-cover-mid': cell(0),
        'cloud-cover-high': cell(0),
        visibility: cell(4000),
        'sfc-temp-c': cell(26),
        'sfc-dewpoint-c': cell(5)
      }
    }, null);
    expect(smokeFrame.hasClouds).toBe(false);

    // 5. Cloud-capped Cumulus (`dry usable-lift-msl = 3,101 m`, `surface-lcl-msl = 2,493 m`, `SUPPORT_CUMULUS = 32`):
    // `pilotCeiling` caps `centerLiftMslM` and `liftMsl64` at `2,493 m`, and cloud-on-launch (`LCL <= ground`) zeroes lift.
    const cappedFrame = buildSnowglobeFrameData('f4', Date.UTC(2026, 11, 22, 20), terrain, null, {
      id: 'f4',
      validTime: '2026-12-22T20:00:00Z',
      intervalStart: '2026-12-22T20:00:00Z',
      intervalEnd: '2026-12-22T20:00:00Z',
      layers: {
        'usable-lift-msl': cell(3101, 32),
        'thermal-velocity': cell(3.0, 32),
        'surface-lcl-msl': cell(2493, 32),
        'cloud-cover-low': cell(45)
      }
    }, null);
    expect(cappedFrame.centerLiftMslM).toBeCloseTo(2493, 0);
    expect(cappedFrame.centerDryLiftMslM).toBeCloseTo(3101, 0);

    const sockedInFrame = buildSnowglobeFrameData('f5', Date.UTC(2026, 11, 22, 20), terrain, null, {
      id: 'f5',
      validTime: '2026-12-22T20:00:00Z',
      intervalStart: '2026-12-22T20:00:00Z',
      intervalEnd: '2026-12-22T20:00:00Z',
      layers: {
        'usable-lift-msl': cell(1600, 96),
        'thermal-velocity': cell(1.8, 96),
        'surface-lcl-msl': cell(1250, 96),
        'cloud-cover-low': cell(85)
      }
    }, null);
    // Center summit is 1,350 m (> 1,250 m LCL), so center usable lift is zeroed (`null`).
    expect(sockedInFrame.centerLiftMslM).toBeNull();
    expect(sockedInFrame.centerClimbMps).toBeNull();

    // 6. Non-convective overcast stratus (`STATUS_NO_LIFT`, `cloud-cover-low = 92%`, 3.5 K dewpoint spread) builds an overcast deck.
    const overcastFrame = buildSnowglobeFrameData('f6', Date.UTC(2026, 11, 22, 17), terrain, null, {
      id: 'f6',
      validTime: '2026-12-22T17:00:00Z',
      intervalStart: '2026-12-22T17:00:00Z',
      intervalEnd: '2026-12-22T17:00:00Z',
      layers: {
        'usable-lift-msl': cell(null),
        'surface-lcl-msl': cell(1780),
        'cloud-cover-low': cell(92),
        'sfc-temp-c': cell(9.5),
        'sfc-dewpoint-c': cell(6.0)
      }
    }, null);
    expect(overcastFrame.hasClouds).toBe(true);

    // 7. Cloud/blue boundary in an 8x8 spatial batch diffuses `supportedLcl8` without blending `0 m MSL` sentinels.
    const boundaryBatch = {
      points: Array.from({ length: 64 }, (_, index) => {
        const cloudy = (index % 8) >= 4;
        return {
          index,
          sample: {
            frames: [{
              id: 'f7',
              layers: {
                'usable-lift-msl': cell(2500, cloudy ? 32 : 0),
                'thermal-velocity': cell(2.2, cloudy ? 32 : 0),
                'surface-lcl-msl': cell(cloudy ? 2600 : 3400, cloudy ? 32 : 0),
                'cloud-cover-low': cell(cloudy ? 48 : 0)
              }
            }]
          }
        };
      })
    } as never;
    const boundaryFrame = buildSnowglobeFrameData('f7', Date.UTC(2026, 11, 22, 20), terrain, boundaryBatch, undefined, null);
    expect(boundaryFrame.centerLclMslM).toBeCloseTo(2600, 0);
    // Cloudy east column stays at ~2,600 m MSL; blue west column stays at 0 (unmasked).
    expect(boundaryFrame.lclMsl64[32 * 64 + 48]!).toBeCloseTo(2600, 0);
    expect(boundaryFrame.lclMsl64[32 * 64 + 12]!).toBe(0);

    // 8. RRFS/WRF mid-level overcast (`cloud-cover-low = 0`, `cloud-cover-mid` absent, high relief) & matched-column `profileSfcTempC`.
    const alpineTerrain = {
      ...terrain,
      minElevM: 600,
      maxElevM: 2800,
      centerElevM: 1200
    };
    const midOvercastFrame = buildSnowglobeFrameData(
      'f8',
      Date.UTC(2026, 11, 22, 21),
      alpineTerrain,
      null,
      {
        id: 'f8',
        validTime: '2026-12-22T21:00:00Z',
        intervalStart: '2026-12-22T21:00:00Z',
        intervalEnd: '2026-12-22T21:00:00Z',
        layers: {
          'usable-lift-msl': cell(1200, 0),
          'thermal-velocity': cell(0, 0),
          'surface-lcl-msl': cell(2900, 0),
          'cloud-cover-low': cell(0),
          'cloud-cover-total': cell(95)
        },
        profile: {
          surfaceId: 's0',
          interpolated: false,
          modelTerrainM: 1200,
          surfacePressureHpa: 877,
          levels: [
            { level: 1, heightM: 1300, uWindMps: 3, vWindMps: 1, omegaPaS: 0, temperatureC: 6, dewPointC: -4, pressureHpa: 866 },
            { level: 2, heightM: 2950, uWindMps: 7, vWindMps: 2, omegaPaS: 0, temperatureC: -3, dewPointC: -3.5, pressureHpa: 705 }
          ]
        } as never
      },
      {
        windValid: true,
        u10: new Float32Array(16).fill(2),
        v10: new Float32Array(16).fill(1),
        gust10: new Float32Array(16).fill(4),
        hasGustLayer: true,
        uBl: new Float32Array(16).fill(4),
        vBl: new Float32Array(16).fill(2),
        coverTotal: new Float32Array(16).fill(0.95),
        coverMid: new Float32Array(16).fill(0),
        coverHigh: new Float32Array(16).fill(0),
        hasMidLayer: false,
        hasHighLayer: false,
        tempC: new Float32Array(16).fill(18),
        dewC: new Float32Array(16).fill(4)
      },
      false
    );
    expect(midOvercastFrame.hasClouds).toBe(true);
    // Off-center profile omits `sfc-temp-c` in `layers`: `profileSfcTempC` stays `null` (no cross-elevation grid substitution).
    expect(midOvercastFrame.profileSfcTempC).toBeNull();

    // 9. Thin 120 m valley fog under high cirrus (`cloudMaxAltM - cloudMinAltM > 4,500 m`, slice spacing > 95 m)
    // is preserved by vertical slab overlap integration, while 35% scattered stratus keeps open sky gaps and cirrus aligns with upper wind.
    const thinFogAndCirrus = buildSnowglobeFrameData(
      'f9',
      Date.UTC(2026, 11, 22, 15),
      terrain,
      null,
      {
        id: 'f9',
        validTime: '2026-12-22T15:00:00Z',
        intervalStart: '2026-12-22T15:00:00Z',
        intervalEnd: '2026-12-22T15:00:00Z',
        layers: {
          'usable-lift-msl': cell(null),
          'surface-lcl-msl': cell(260),
          'cloud-cover-low': cell(55),
          'cloud-cover-high': cell(45),
          'sfc-temp-c': cell(3.0),
          'sfc-dewpoint-c': cell(2.5)
        },
        profile: {
          status: 'valid',
          modelTerrainM: 300,
          surfacePressureHpa: 980,
          levels: [
            { level: 1, heightM: 400, uWindMps: 1, vWindMps: 0, omegaPaS: 0, temperatureC: 3, dewPointC: 2.5, pressureHpa: 965 },
            { level: 2, heightM: 4800, uWindMps: 22, vWindMps: 0, omegaPaS: 0, temperatureC: -18, dewPointC: -20, pressureHpa: 555 }
          ]
        } as never
      },
      null
    );
    expect(thinFogAndCirrus.cloudMaxAltM - thinFogAndCirrus.cloudMinAltM).toBeGreaterThan(4_400);
    let thinFogVoxels = 0;
    let cirrusVoxels = 0;
    for (let i = 0; i < thinFogAndCirrus.cloudVolume.length; i += 2) {
      const d = thinFogAndCirrus.cloudVolume[i]!;
      const reg = thinFogAndCirrus.cloudVolume[i + 1]!;
      if (d > 15 && reg === 20) thinFogVoxels++;
      if (d > 10 && reg === 240) cirrusVoxels++;
    }
    expect(thinFogVoxels).toBeGreaterThan(50);
    expect(cirrusVoxels).toBeGreaterThan(50);

    const scatteredStratus = buildSnowglobeFrameData('f10', Date.UTC(2026, 11, 22, 17), terrain, null, {
      id: 'f10',
      validTime: '2026-12-22T17:00:00Z',
      intervalStart: '2026-12-22T17:00:00Z',
      intervalEnd: '2026-12-22T17:00:00Z',
      layers: {
        'usable-lift-msl': cell(null),
        'surface-lcl-msl': cell(1750),
        'cloud-cover-low': cell(38),
        'sfc-temp-c': cell(10),
        'sfc-dewpoint-c': cell(5)
      }
    }, null);
    let stratusCloudyCols = 0, stratusClearCols = 0;
    for (let iz = 16; iz < CLOUD_VOL_XZ - 16; iz++) {
      for (let ix = 16; ix < CLOUD_VOL_XZ - 16; ix++) {
        let maxD = 0;
        for (let iy = 0; iy < CLOUD_VOL_Y; iy++) {
          const d = scatteredStratus.cloudVolume[(ix + iz * CLOUD_VOL_XZ + iy * CLOUD_VOL_XZ * CLOUD_VOL_XZ) * 2]!;
          if (d > maxD) maxD = d;
        }
        if (maxD > 20) stratusCloudyCols++;
        else stratusClearCols++;
      }
    }
    expect(stratusCloudyCols).toBeGreaterThan(80);
    expect(stratusClearCols).toBeGreaterThan(300);
  });

  it('debounces rapid 100 ms Clock scrubs without leaking stale previous-hour frames and packs uLiftTex.a LCL', async () => {
    vi.useFakeTimers();
    try {
      let lastLiftUpload: Float32Array | null = null;
      const texImage2D = vi.fn((_target, _level, internalFormat, _w, _h, _border, _format, _type, pixels) => {
        if (pixels instanceof Float32Array && pixels.length === 64 * 64 * 4 && internalFormat === 1) {
          lastLiftUpload = pixels;
        }
      });
      const fakeGl = new Proxy({}, {
        get: (_target, prop) => {
          if (prop === 'texImage2D') return texImage2D;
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
      vi.spyOn(snowglobeTiles, 'loadSnowglobeTerrain').mockResolvedValue(makeSyntheticTerrain());

      const base = fixtureBuild();
      const startMs = Date.UTC(2026, 11, 22, 18, 0, 0);
      const frames = [0, 1, 2, 3].map(h => {
        const iso = new Date(startMs + h * 3_600_000).toISOString();
        return { id: `f0${h}`, validTime: iso, intervalStart: iso, intervalEnd: iso };
      });
      const build = {
        ...base,
        manifest: {
          ...base.manifest,
          frames,
          layers: ['usable-lift-msl', 'thermal-velocity', 'surface-lcl-msl', 'cloud-cover-low', 'wind-10m-u', 'wind-10m-v', 'sfc-temp-c'] as never
        }
      };
      const cell = (value: number, support = 0) => ({
        value,
        status: 'valid' as const,
        support,
        interpolated: false,
        surfaceId: 's0'
      });
      const samples = vi.fn().mockImplementation(async (_b, req: { frames: string[]; points: unknown[] }) => ({
        points: req.points.map((_, index) => ({
          index,
          sample: {
            frames: [{
              id: req.frames[0]!,
              layers: {
                'usable-lift-msl': cell(2100, 32),
                'thermal-velocity': cell(2.2, 32),
                'surface-lcl-msl': cell(2240, 32),
                'cloud-cover-low': cell(35),
                'wind-10m-u': cell(3.5),
                'wind-10m-v': cell(1.2)
              }
            }]
          }
        }))
      }));
      const profile = vi.fn().mockResolvedValue({ frames: [] });
      const setFrameSpy = vi.spyOn(SnowglobeRenderer.prototype, 'setFrame');

      window.history.replaceState(null, '', '/?lat=47.503&lon=-121.983&z=12');
      const store = createPreviewStore(createStartup('', null, false).initial);
      store.writer.forecast({ build, selectedFrame: 'f00', timeZone: 'America/Los_Angeles' });
      store.writer.point({
        open: true,
        at: { lat: 47.503, lon: -121.983 },
        location: 'Tiger Mountain',
        elevationM: 880,
        validMs: startMs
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
        pointElsewhere: () => null,
        closePoint: vi.fn(),
        toggleSaved: vi.fn(),
        retryPacks: vi.fn(),
        pointAction: vi.fn(),
        revealPoint: vi.fn()
      } as unknown as PreviewCommands;

      snowglobeOpen.value = true;
      await act(async () => {
        render(
          <App
            store={store}
            commands={commands}
            services={{ api: { samples, profile } as never, mapSource: { baseUrl: 'http://localhost:8787', request: vi.fn() } as never }}
          />,
          host
        );
      });
      for (let tick = 0; tick < 6; tick++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5);
        });
      }
      // Initial frame loads at 0 ms delay with 2 /samples calls and packs LCL (2,240 m) into uLiftTex alpha channel.
      expect(samples).toHaveBeenCalledTimes(2);
      expect(lastLiftUpload).not.toBeNull();
      expect(lastLiftUpload![3]).toBeCloseTo(2240, 0);
      // Opening 3D view without orbiting keeps `&3da=` / `&3de=` out of the browser URL.
      expect(window.location.search).toContain('3d=1');
      expect(window.location.search).not.toContain('3da=');
      expect(window.location.search).not.toContain('3de=');

      // Rapidly scrub Clock across f01 -> f02 -> f03 within 80 ms (< 100 ms debounce):
      samples.mockClear();
      setFrameSpy.mockClear();
      await act(async () => { store.writer.forecast({ selectedFrame: 'f01' }); });
      // Immediately clears previous hour's spatial frame (`setFrame(null, ...)`) so f00 never lingers under f01.
      expect(setFrameSpy).toHaveBeenCalledWith(null, expect.any(Array));
      await act(async () => { await vi.advanceTimersByTimeAsync(40); });
      await act(async () => { store.writer.forecast({ selectedFrame: 'f02' }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(40); });
      await act(async () => { store.writer.forecast({ selectedFrame: 'f03' }); });
      expect(samples).not.toHaveBeenCalled();

      // Settle past 100 ms: only f03 fires 2 /samples calls.
      await act(async () => { await vi.advanceTimersByTimeAsync(110); });
      expect(samples).toHaveBeenCalledTimes(2);
      expect(samples.mock.calls.every(([, req]) => (req as { frames: string[] }).frames[0] === 'f03')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('builds per-Part scanline-unioned enclosing-TMA floor shelves, crossed-vane ridge arrows, single-owner SiteCatalog POIs, and safe credit segments', async () => {
    const terrain = makeSyntheticTerrain({ lat: 46.0, lon: 7.0 }, 920, 420);
    const frame = buildSnowglobeFrameData('f0', Date.UTC(2026, 11, 22, 13), terrain, null, {
      id: 'f0',
      validTime: '2026-12-22T13:00:00Z',
      intervalStart: '2026-12-22T13:00:00Z',
      intervalEnd: '2026-12-22T13:00:00Z',
      layers: {
        'sfc-temp-c': { value: 14, status: 'valid', support: 0, interpolated: false, surfaceId: 's0' }
      },
      profile: {
        status: 'valid',
        modelTerrainM: 500,
        surfacePressureHpa: 955,
        levels: [
          { pressureHpa: 950, heightM: 540, temperatureC: 13.5, dewPointC: 6, uWindMps: 0, vWindMps: 7.5, omegaPaS: 0 },
          { pressureHpa: 935, heightM: 650, temperatureC: 12.2, dewPointC: 5, uWindMps: 0, vWindMps: 8.0, omegaPaS: 0 },
          { pressureHpa: 800, heightM: 1950, temperatureC: 2.0, dewPointC: -2, uWindMps: 0, vWindMps: 9.5, omegaPaS: 0 }
        ]
      } as never
    }, null, true);

    // 1. Wide 50 km enclosing TMA split across two overlapping z7 tile parts (`[-25 km, +500 m]` and `[-500 m, +25 km]`)
    const enclosingTma: snowglobeTiles.SnowglobeAirspaceVolume = {
      id: 'geneva-tma',
      kind: 'ctl',
      cls: 'C',
      label: 'GENEVA TMA · 5500 FT–FL195',
      floorM: 1676,
      ceilingM: 5944,
      floorAglM: null,
      ceilingAglM: null,
      surfaceFloor: false,
      limitsFlight: true,
      parts: [
        [{
          points: [[-25_000, -25_000], [500, -25_000], [500, 25_000], [-25_000, 25_000], [-25_000, -25_000]],
          clipEdge: [false, true, false, false]
        }],
        [{
          points: [[-500, -25_000], [25_000, -25_000], [25_000, 25_000], [-500, 25_000], [-500, -25_000]],
          clipEdge: [false, false, false, true]
        }]
      ]
    };

    // Ridge response grid with one active windward south-facing cell (`(7, 7)` at `-1 km, -1 km`, `rgba[idx + 1] = 210` -> strong positive north wind response)
    const side = 16;
    const ridgeRgba = new Uint8Array(side * side * 4);
    for (let i = 0; i < side * side; i++) {
      ridgeRgba[i * 4] = 128;
      ridgeRgba[i * 4 + 1] = 128;
      ridgeRgba[i * 4 + 3] = 128;
    }
    const windwardCell = (7 * side + 7) * 4;
    ridgeRgba[windwardCell + 1] = 210;
    ridgeRgba[windwardCell + 3] = 255;

    const geom = buildSnowglobeSceneGeometry({
      terrain,
      frame,
      layers: { lift: false, clouds: false, wind: false, ridge: true, airspace: true, imperial: false },
      sunElDeg: 35,
      isMobile: false,
      point: {
        eastM: 0,
        northM: 0,
        siteName: 'Launch',
        liftMslM: null,
        dryLiftMslM: null,
        lclMslM: null,
        climbMps: null,
        rawWStarMps: null,
        noLift: true,
        weatherHazard: false,
        weatherCaution: false,
        windSectors: 0,
        windEstimated: false,
        surfaceWindFromDeg: null,
        surfaceWindMps: 0,
        aloftWind: null,
        launchGustKmh: 18,
        pointLevels: []
      },
      ridge: { side, rgba: ridgeRgba },
      glide: null,
      launchPois: [],
      airspaceVolumes: [enclosingTma],
      routeTurnpoints: [],
      activeRouteIdx: 0
    });

    // Crossed 2-vane 3D ridge arrow emits 10 triangles (2 vanes × [4 shaft + 1 head] = 210 floats), and enclosing TMA emits horizontal floor shelf lines + label.
    expect(geom.triVerts.length).toBe(10 * 3 * 7);
    expect(geom.lineVerts.length).toBeGreaterThan(20 * 2 * 7);
    expect(geom.airspaceLabelSpecs[0]?.label).toContain('GENEVA TMA');

    // 2. Single-owner `SiteCatalog` POI loading (`sitesVisible = true` vs `sitesVisible = false` starred + own saved places)
    const tileFetcher = vi.fn(async (url: string) => (
      url.includes(`/${tileKey(46, 7)}.json`)
        ? { pge: { name: ['Verbier', 'Closed Cliff (no PG)'], lat: [4_601_000, 1_000], lon: [701_000, 1_000], wind: [2 << 8, 2 << 8] } }
        : {}
    ));
    const catalog = new SiteCatalog(tileFetcher);
    catalog.setSaved([
      { name: 'Verbier', lat: 46.01, lon: 7.01 },
      { name: 'Valley Field', lat: 46.03, lon: 7.02, own: true }
    ]);
    const ac = new AbortController();
    const savedOnlyPois = await snowglobeTiles.loadSnowglobeLaunchPois(terrain, ac.signal, catalog, false);
    expect(tileFetcher).not.toHaveBeenCalled();
    expect(savedOnlyPois.map(p => p.name).sort()).toEqual(['Valley Field', 'Verbier']);

    const allPois = await snowglobeTiles.loadSnowglobeLaunchPois(terrain, ac.signal, catalog, true);
    expect(tileFetcher).toHaveBeenCalled();
    expect(allPois.map(p => p.name).sort()).toEqual(['Valley Field', 'Verbier']);

    // 3. `parseCreditSegments` entity decoding and `https:` validation (degrades rejected schemes to plain text, no double-unescaping)
    expect(parseCreditSegments('&copy; ECCC &amp; Co &#39;26 &amp;#169; &ndash; &#7; &#xD800; <a href="https://example.com/lic?a=1&amp;b=2">Licence &#169;</a> <a href="javascript:alert(1)">Bad</a>'))
      .toEqual([
        { text: '© ECCC & Co \'26 &#169; – &#7; &#xD800; ' },
        { text: 'Licence ©', href: 'https://example.com/lic?a=1&b=2' },
        { text: ' ' },
        { text: 'Bad' }
      ]);
  });

  it('preserves RG8 cloud halo regimes across OD Cumulus and Fog, scatters calm-wind Cirrus, upgrades skipProfileFetch frames with 0 duplicate /samples, and preserves user edits across Clock scrubs', async () => {
    const terrain = makeSyntheticTerrain({ lat: 47.503, lon: -121.983 }, 880, 120);
    const cell = (value: number, support = 0) => ({
      value, status: 'valid' as const, support, interpolated: false, surfaceId: 's0'
    });

    // 1. Overdeveloped Cumulus (`SUPPORT_OVERDEVELOPED`, `G = 140` / `0.55` inside `0.25 < cg.g < 0.60` LCL clip & `> 0.52` dark belly):
    // zero voxels anywhere in `cloudVolume` hold `G = 0` (Fog), and every `(±1, ±1, ±1)` halo neighbor around `R > 0` holds `G = 140`.
    const odSup = 32 | SUPPORT_OVERDEVELOPED;
    const odFrame = buildSnowglobeFrameData('f-od', Date.UTC(2026, 11, 22, 21), terrain, null, {
      id: 'f-od', validTime: '2026-12-22T21:00:00Z', intervalStart: '2026-12-22T21:00:00Z', intervalEnd: '2026-12-22T21:00:00Z',
      layers: {
        'usable-lift-msl': cell(2500, odSup),
        'thermal-velocity': cell(3.4, odSup),
        'surface-lcl-msl': cell(2200, odSup),
        'cloud-cover-low': cell(55),
        'sfc-temp-c': cell(22),
        'sfc-dewpoint-c': cell(8)
      }
    }, null);
    let odActive = 0, zeroGCount = 0, odHaloMismatches = 0;
    const sliceStride = CLOUD_VOL_XZ * CLOUD_VOL_XZ;
    for (let iy = 0; iy < CLOUD_VOL_Y; iy++) {
      for (let iz = 0; iz < CLOUD_VOL_XZ; iz++) {
        for (let ix = 0; ix < CLOUD_VOL_XZ; ix++) {
          const v = ix + iz * CLOUD_VOL_XZ + iy * sliceStride;
          const r = odFrame.cloudVolume[v * 2]!, g = odFrame.cloudVolume[v * 2 + 1]!;
          if (g === 0) zeroGCount++;
          if (r > 0) {
            expect(g).toBe(140);
            odActive++;
            for (let dy = -1; dy <= 1; dy++) {
              const ny = iy + dy;
              if (ny < 0 || ny >= CLOUD_VOL_Y) continue;
              for (let dz = -1; dz <= 1; dz++) {
                const nz = iz + dz;
                if (nz < 0 || nz >= CLOUD_VOL_XZ) continue;
                for (let dx = -1; dx <= 1; dx++) {
                  const nx = ix + dx;
                  if (nx < 0 || nx >= CLOUD_VOL_XZ) continue;
                  if (odFrame.cloudVolume[(nx + nz * CLOUD_VOL_XZ + ny * sliceStride) * 2 + 1] !== 140) odHaloMismatches++;
                }
              }
            }
          }
        }
      }
    }
    expect(odActive).toBeGreaterThan(100);
    expect(zeroGCount).toBe(0);
    expect(odHaloMismatches).toBe(0);

    // 2. Calm upper wind (`levels = []`, `upperSpd === 0`) still scatters High Cirrus (`G = 240`) with clear sky lanes.
    const calmCirrus = buildSnowglobeFrameData('f-cir', Date.UTC(2026, 11, 22, 18), terrain, null, {
      id: 'f-cir', validTime: '2026-12-22T18:00:00Z', intervalStart: '2026-12-22T18:00:00Z', intervalEnd: '2026-12-22T18:00:00Z',
      layers: {
        'cloud-cover-low': cell(0),
        'cloud-cover-high': cell(45),
        'cloud-cover-total': cell(45),
        'sfc-temp-c': cell(18),
        'sfc-dewpoint-c': cell(2)
      }
    }, null);
    let cirCloudyCols = 0, cirClearCols = 0;
    for (let iz = 12; iz < CLOUD_VOL_XZ - 12; iz++) {
      for (let ix = 12; ix < CLOUD_VOL_XZ - 12; ix++) {
        let maxD = 0;
        for (let iy = 0; iy < CLOUD_VOL_Y; iy++) {
          const d = calmCirrus.cloudVolume[(ix + iz * CLOUD_VOL_XZ + iy * sliceStride) * 2]!;
          if (d > maxD) maxD = d;
        }
        if (maxD > 15) cirCloudyCols++; else cirClearCols++;
      }
    }
    expect(cirCloudyCols).toBeGreaterThan(40);
    expect(cirClearCols).toBeGreaterThan(150);

    // 3. Cold-open `skipProfileFetch: true` on an RRFS-style build without `cloud-cover-mid`:
    // upgrades `cloudVolume` when `/profile` arrives (`upgradeSnowglobeFrameProfile` fires `0` `/samples` and `1` `/profile`).
    const base = fixtureBuild();
    const rrfsBuild = {
      ...base,
      manifest: {
        ...base.manifest,
        layers: ['usable-lift-msl', 'thermal-velocity', 'surface-lcl-msl', 'cloud-cover-low', 'cloud-cover-total', 'wind-10m-u', 'wind-10m-v', 'sfc-temp-c'] as never,
        surfaces: [{ ...base.manifest.surfaces[0]!, kind: 'native' as const, layers: ['wind-10m-u', 'sfc-temp-c'] as never, profiles: {} as never }]
      }
    };
    const fId = rrfsBuild.manifest.frames[0]!.id;
    const samples = vi.fn().mockImplementation(async (_b, req: { points: unknown[] }) => ({
      points: req.points.map((_, index) => ({
        index,
        sample: {
          frames: [{
            id: fId,
            layers: {
              'cloud-cover-low': cell(0),
              'cloud-cover-total': cell(95),
              'wind-10m-u': cell(2.5),
              'wind-10m-v': cell(1.0),
              'sfc-temp-c': cell(14)
            }
          }]
        }
      }))
    }));
    const profile = vi.fn().mockResolvedValue({
      frames: [{
        id: fId,
        validTime: rrfsBuild.manifest.frames[0]!.validTime,
        intervalStart: rrfsBuild.manifest.frames[0]!.intervalStart,
        intervalEnd: rrfsBuild.manifest.frames[0]!.intervalEnd,
        layers: {},
        profile: {
          status: 'valid',
          modelTerrainM: 500,
          surfacePressureHpa: 950,
          levels: [
            { pressureHpa: 850, heightM: 1450, temperatureC: 6, dewPointC: -4, uWindMps: 3, vWindMps: 1, omegaPaS: 0 },
            { pressureHpa: 700, heightM: 3050, temperatureC: -2, dewPointC: -2.8, uWindMps: 8, vWindMps: 2, omegaPaS: 0 }
          ]
        }
      }]
    });
    const ac = new AbortController();
    const initial = await loadSnowglobeFrame({
      api: { samples, profile }, build: rrfsBuild, frameId: fId, validMs: Date.now(), terrain, skipProfileFetch: true, signal: ac.signal
    });
    expect(samples).toHaveBeenCalledTimes(2);
    expect(profile).not.toHaveBeenCalled();
    expect(initial?.spatialReady).toBe(true);
    expect(initial?.profileResolved).toBe(false);
    expect(initial?.hasClouds).toBe(false);

    samples.mockClear();
    const upgraded = await upgradeSnowglobeFrameProfile({
      api: { samples, profile }, build: rrfsBuild, hit: initial!, terrain, signal: ac.signal
    });
    expect(samples).not.toHaveBeenCalled();
    expect(profile).toHaveBeenCalledTimes(1);
    expect(upgraded?.profileResolved).toBe(true);
    expect(upgraded?.hasClouds).toBe(true);
    expect(upgraded?.pendingLiftBatch).toBeUndefined();

    // 4. Scrubbing `#clock-foot` (`glideState` change) after entering via `&3d=1&3dg=8&3dr=0` preserves user layer & glide-ratio edits.
    const fakeGl = new Proxy({}, {
      get(_t, prop) {
        if (prop === 'createShader' || prop === 'createProgram' || prop === 'createTexture' || prop === 'createBuffer' || prop === 'createVertexArray') return () => ({});
        if (prop === 'getShaderParameter' || prop === 'getProgramParameter') return () => true;
        if (prop === 'getUniformLocation') return () => ({});
        if (prop === 'getAttribLocation') return () => 0;
        if (prop === 'getExtension') return () => ({ MAX_TEXTURE_MAX_ANISOTROPY_EXT: 1, loseContext: () => {} });
        if (prop === 'getParameter') return () => 4;
        return () => {};
      }
    }) as unknown as WebGL2RenderingContext;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((ctxId: string) => (ctxId === 'webgl2' ? fakeGl : null) as never);
    vi.spyOn(SnowglobeRenderer.prototype, 'start').mockImplementation(() => {});
    vi.spyOn(snowglobeTiles, 'loadSnowglobeTerrain').mockResolvedValue(terrain);
    vi.spyOn(snowglobeTiles, 'loadSnowglobeRidge').mockResolvedValue({ side: 16, rgba: new Uint8Array(16 * 16 * 4), unknown: false });

    const prevHref = window.location.href;
    window.history.replaceState(null, '', '/?lat=47.503&lon=-121.983&z=12&3d=1&3dg=8&3dr=0');
    syncSnowglobeFromSearch(window.location.search);
    const startup = createStartup(window.location.search, null, false);
    const store = createPreviewStore(startup.initial);
    const f1Id = rrfsBuild.manifest.frames[1]?.id ?? fId;
    store.writer.forecast({ build: rrfsBuild, selectedFrame: fId, timeZone: 'America/Los_Angeles' });
    snowglobeGlide.value = {
      from: { lat: 47.503, lon: -121.983, name: 'Tiger' }, groundM: 880, startM: 890, ratio: 8,
      settings: { extraM: 10, ratio: 8, speedKmh: 36, extraSinkMs: 0, minArrival: 0 }, mode: 'Forecast',
      to: null, arrivalM: null, distanceM: null, missing: null, path: [], frameId: fId
    };
    const commands = {
      selectLayer: vi.fn(), selectRidge: vi.fn(), prepareLayer: vi.fn(), hint: vi.fn(), setWind: vi.fn(),
      showReticle: vi.fn(), toggleWeatherLayer: vi.fn(), prepareWeatherChannel: vi.fn(), selectReference: vi.fn(),
      selectFrameId: vi.fn(), pointElsewhere: () => null, closePoint: vi.fn(), toggleSaved: vi.fn(),
      retryPacks: vi.fn(), pointAction: vi.fn(), revealPoint: vi.fn()
    } as unknown as PreviewCommands;

    await act(async () => {
      render(<App store={store} commands={commands} services={{ api: { samples, profile } as never, mapSource: { baseUrl: 'http://localhost:8787', request: vi.fn() } as never }} />, host);
    });
    await vi.waitFor(() => { expect(host.querySelector('#snowglobe-view')).not.toBeNull(); });

    const ratioBtn = host.querySelector<HTMLButtonElement>('#snowglobe-view button[title="Glide ratio"]')!;
    const ridgeBtn = host.querySelector<HTMLButtonElement>('#snowglobe-view button[aria-label="Ridge lift"]')!;
    expect(ratioBtn.textContent).toContain('8:1');
    expect(ridgeBtn.getAttribute('aria-pressed')).toBe('false');

    await act(async () => { ratioBtn.click(); ridgeBtn.click(); });
    expect(ratioBtn.textContent).toContain('10:1');
    expect(ridgeBtn.getAttribute('aria-pressed')).toBe('true');

    // Simulate Clock scrub updating `selectedFrame` and `snowglobeGlide.value`: user's `10:1` and `Ridge = on` remain intact!
    await act(async () => {
      store.writer.forecast({ selectedFrame: f1Id });
      snowglobeGlide.value = { ...snowglobeGlide.peek()!, ratio: 10, frameId: f1Id };
    });
    expect(ratioBtn.textContent).toContain('10:1');
    expect(ridgeBtn.getAttribute('aria-pressed')).toBe('true');
    window.history.replaceState(null, '', prevHref);
  });

  it('renders the 3D view button next to Share in GlidePanel and promotes latest snapshot on open', async () => {
    const on3D = vi.fn(() => { snowglobe3D?.(); });
    const onShare = vi.fn();
    await act(async () => {
      render(
        <GlidePanel
          at={{ name: 'Tiger Mountain', lat: 47.503, lon: -121.983 }}
          settings={{ ratio: 8.5, speedKmh: 36, extraM: 10, extraSinkMs: 0.5, minArrival: 0 }}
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
    expect(labels.indexOf('3D view')).toBe(labels.indexOf('Share') - 1);

    // While 3D is closed, 2D Glide updates keep `snowglobeGlide` idle until 3D opens.
    snowglobe3D?.([
      { lat: 47.503, lon: -121.983, name: 'Tiger Mountain' },
      880,
      { extraM: 10, ratio: 8.5, speedKmh: 36, extraSinkMs: 0.5 },
      'Forecast',
      { lat: 47.532, lon: -122.028 },
      {
        missing: '',
        flight: {
          arrival: 260,
          distance: 4800,
          path: [
            { xy: [-121.983, 47.503], altitude: 890, ground: 880, distance: 0 },
            { xy: [-122.005, 47.518], altitude: 620, ground: 240, distance: 2400 },
            { xy: [-122.028, 47.532], altitude: 380, ground: 120, distance: 4800 }
          ]
        }
      },
      () => {},
      () => {},
      () => {}
    ]);
    expect(snowglobeGlide.value).toBeNull();

    headTools[labels.indexOf('3D view')]!.click();
    expect(on3D).toHaveBeenCalledTimes(1);
    expect(snowglobeOpen.value).toBe(true);
    expect(snowglobeGlide.value?.path.length).toBe(3);
    expect(snowglobeGlide.value?.arrivalM).toBe(260);
    expect(snowglobeGlide.value?.groundM).toBe(880);
  });

  it('clicking on 3D terrain selects a point, withholds Forecast glide when wind is missing, and solves reachable arrival via solveGlide', async () => {
    const fakeGl = makeFakeWebGL2();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((contextId: string) => (
      contextId === 'webgl2' ? fakeGl : null
    ) as never);
    vi.spyOn(SnowglobeRenderer.prototype, 'start').mockImplementation(() => {});
    vi.spyOn(snowglobeTiles, 'loadSnowglobeTerrain').mockResolvedValue(makeSyntheticTerrain());

    const build = fixtureBuild();
    const frame0 = build.manifest.frames[0]!;
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build, selectedFrame: frame0.id, timeZone: 'America/Los_Angeles' });
    store.writer.point({
      open: true,
      at: { lat: 47.503, lon: -121.983 },
      location: 'Tiger Mountain',
      elevationM: 880,
      validMs: Date.parse(frame0.validTime)
    });

    const cell = (value: number) => ({
      value,
      status: 'valid' as const,
      support: 0,
      interpolated: false,
      surfaceId: 's0'
    });
    const windSeries = {
      frames: [
        {
          id: frame0.id,
          validTime: frame0.validTime,
          intervalStart: frame0.intervalStart,
          intervalEnd: frame0.intervalEnd,
          layers: {
            'wind-10m-u': cell(2.0),
            'wind-10m-v': cell(0.5),
            'bl-mean-wind-u': cell(3.0),
            'bl-mean-wind-v': cell(0.5)
          }
        }
      ]
    } as never;

    const pickPoint = vi.fn((pt: { lat: number; lon: number }) => {
      store.writer.point({
        open: true,
        at: pt,
        location: `${pt.lat.toFixed(3)}°, ${pt.lon.toFixed(3)}°`,
        busy: false,
        series: windSeries,
        seriesBuild: build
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
      elevM: 880
    });

    snowglobeOpen.value = true;
    await act(async () => {
      render(<App store={store} commands={commands} />, host);
    });
    await vi.waitFor(() => {
      expect(host.querySelector('#snowglobe-view .sg-canvas')).not.toBeNull();
      expect(setTerrainSpy).toHaveBeenCalledTimes(1);
    }, { timeout: 4000 });

    // Before upper-air `/profile` + spatial wind arrive, Forecast glide ring is withheld.
    // Every `.sg-dock-btn` SVG glyph preserves a visible `currentColor` stroke or fill (crucial for icon-only <= 520 px viewports).
    const dockSvgs = [...host.querySelectorAll<SVGElement>('#snowglobe-view .sg-dock-btn svg')];
    expect(dockSvgs.length).toBeGreaterThanOrEqual(5);
    expect(dockSvgs.every(svg => svg.getAttribute('stroke') === 'currentColor' || svg.getAttribute('fill') === 'currentColor')).toBe(true);

    const glideBtn = host.querySelector<HTMLButtonElement>('#snowglobe-view button[aria-label="Glide"]')!;
    await act(async () => {
      glideBtn.click();
    });
    expect(glideBtn.getAttribute('aria-pressed')).toBe('true');

    const canvas = host.querySelector<HTMLCanvasElement>('#snowglobe-view .sg-canvas')!;
    canvas.setPointerCapture = vi.fn();

    // Clicking terrain while upper-air `/profile` wind is missing hops launch without pinning a Forecast arrival.
    await act(async () => {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 240, clientY: 200, bubbles: true }));
      canvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 241, clientY: 200, bubbles: true }));
    });
    expect(pickPoint).toHaveBeenCalledTimes(1);
    expect(setFocusSpy).toHaveBeenCalledWith(expect.objectContaining({
      eastM: expect.closeTo(2_200, 1),
      northM: expect.closeTo(-1_400, 1)
    }));
    expect(setTerrainSpy).toHaveBeenCalledTimes(1);

    // When synced with 2D GlidePanel (`snowglobe3D`) in Still air mode, clicking inside the glide ring solves via `solveGlide`
    // and forwards to `glidePick`; `Clear arrival` calls `glidePick(null)`; and clicking outside calls `moveLaunch`.
    const glidePick = vi.fn();
    const moveLaunch = vi.fn();
    const setRatio = vi.fn<(ratio: number) => void>();
    await act(async () => {
      snowglobe3D?.([
        { lat: 47.503, lon: -121.983, name: 'Tiger Mountain' },
        880,
        { extraM: 10, ratio: 8.5, speedKmh: 36 },
        'Still air',
        null,
        null,
        glidePick,
        moveLaunch,
        setRatio
      ]);
    });
    expect(host.querySelector('#snowglobe-view')?.textContent).toContain('Still air');

    pickTerrainSpy.mockReturnValue({ eastM: 2_600, northM: 0, elevM: 120 });
    await act(async () => {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 4, clientX: 270, clientY: 205, bubbles: true }));
      canvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 4, clientX: 270, clientY: 205, bubbles: true }));
    });
    expect(glidePick).toHaveBeenCalledTimes(1);
    const sgTextAfterGlide = host.querySelector('#snowglobe-view')?.textContent ?? '';
    expect(sgTextAfterGlide).toContain('AGL');
    expect(sgTextAfterGlide).not.toContain('+<1');
    expect(sgTextAfterGlide).not.toMatch(/\+\d+\s*(?:m|ft)\s+AGL/);

    const clearBtn = host.querySelector<HTMLButtonElement>('#snowglobe-view button[aria-label="Clear arrival"]')!;
    await act(async () => {
      clearBtn.click();
    });
    expect(glidePick).toHaveBeenLastCalledWith(null);

    const ratioBtn = host.querySelector<HTMLButtonElement>('#snowglobe-view button[aria-label^="Glide ratio"]')!;
    expect(ratioBtn.getAttribute('aria-label')).toContain('Still air');
    await act(async () => {
      ratioBtn.click();
    });
    expect(setRatio).toHaveBeenCalledTimes(1);

    pickTerrainSpy.mockReturnValue({ eastM: 13_000, northM: 6_500, elevM: 880 });
    await act(async () => {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 5, clientX: 315, clientY: 150, bubbles: true }));
      canvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 5, clientX: 315, clientY: 150, bubbles: true }));
    });
    expect(moveLaunch).toHaveBeenCalledTimes(1);

    // No local 3D solution. Only a settled, current 2D pin may supply an arrival.
    vi.spyOn(SnowglobeRenderer.prototype, 'solveGlideTarget').mockReturnValue(null);
    const flights = vi.spyOn(SnowglobeRenderer.prototype, 'setGlideFlight');
    const flight = {
      arrival: 420, distance: 28_500,
      path: [
        { xy: [-121.983, 47.503], altitude: 890, ground: 880, distance: 0 },
        { xy: [-122.240, 47.690], altitude: 540, ground: 120, distance: 28_500 }
      ]
    };
    const pin = async (frame: string, pending = false, missing = '') => {
      await act(async () => {
        snowglobe3D?.([
          { lat: 47.503, lon: -121.983, name: 'Tiger Mountain' },
          880, { extraM: 10, ratio: setRatio.mock.calls[0]![0], speedKmh: 36 }, 'Forecast',
          { lat: 47.690, lon: -122.240 }, { missing, flight: missing ? null : flight },
          glidePick, moveLaunch, setRatio, frame, pending
        ]);
      });
      return flights.mock.calls.at(-1)?.[0];
    };
    expect(await pin('stale-hour')).toMatchObject({ arrivalM: null });
    expect(await pin(frame0.id, true)).toMatchObject({ arrivalM: null });
    expect(await pin(frame0.id, false, 'No terrain')).toMatchObject({ arrivalM: null, missing: 'No terrain' });
    expect(await pin(frame0.id)).toMatchObject({ arrivalM: 420 });
    await act(async () => { store.writer.forecast({ expired: true }); });
    expect(flights).toHaveBeenLastCalledWith(null);
    expect(host.querySelector('#snowglobe-view')?.textContent ?? '').not.toContain('420 m AGL');
  });

  it('validates 3D URL parameters (rejecting Null Island), renders Hazard cues & credits, and steps XC routes', async () => {
    const fakeGl = makeFakeWebGL2();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((contextId: string) => (
      contextId === 'webgl2' ? fakeGl : null
    ) as never);
    vi.spyOn(SnowglobeRenderer.prototype, 'start').mockImplementation(() => {});
    vi.spyOn(snowglobeTiles, 'loadSnowglobeTerrain').mockResolvedValue(makeSyntheticTerrain({ lat: 19.062, lon: -100.106 }, 2255, 1750));
    vi.spyOn(snowglobeTiles, 'loadSnowglobeLaunchPois').mockResolvedValue([
      { name: 'El Peñon', shortName: 'El Peñon', lat: 19.062, lon: -100.106, eastM: 0, northM: 0, elevM: 2255 }
    ]);

    // 1. Rejects malformed `&3dt=,` Null Island, empty numbers, and out-of-range latitudes, and strips `3d*` cleanly
    expect(parseSnowglobeSearch('?3d=1&3dt=,&3da=&3de=95')).toEqual({ elevDeg: 68 });
    expect(parseSnowglobeSearch('?3d=1&3dt=89.5,10')).toEqual({});
    expect(withoutSnowglobeSearch('?lat=19.06&lon=-100.1&3d=1&3da=180&3dtol=1')).toBe('?lat=19.06&lon=-100.1');

    // 2. Round-trips valid 3D URL parameters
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
    expect(parseSnowglobeSearch(new URL(encodedUrl).search)).toEqual({
      azimuthDeg: 214,
      elevDeg: 14,
      glide: true,
      glideRatio: 10,
      glideFromTol: true,
      glideTo: { lat: 19.0842, lon: -100.1321 },
      ridge: true,
      airspace: true
    });

    // 3. Encode a 3-turnpoint XC route and verify turnpoint stepping, Hazard verdict cue, and attribution credits
    const { encodeRoute } = await import('@av/client/route/model');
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
        windMps: 9.2,
        windFromDeg: 45,
        gustMps: 13.5,
        launchGustKmh: 48,
        aloft: { mps: 10.5, fromDeg: 45 },
        cloudBase: true,
        noLift: false,
        sheared: true,
        stars: {
          status: 'hazard',
          stars: 0,
          text: 'Hazard · Gusts',
          limit: 'gusts',
          factor: null,
          hazards: [{ id: 'gusts', severity: 'hazard' }],
          cautions: [],
          advisories: [],
          missing: [],
          windChecks: 'read',
          hazardInputs: 'read',
          boundaryIncomplete: false,
          rain: { state: 'dry', mmPerHour: 0 }
        } as never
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

    await act(async () => {
      render(<App store={store} commands={commands} />, host);
    });
    await vi.waitFor(() => {
      expect(host.querySelector('#snowglobe-view')).not.toBeNull();
      expect(host.querySelector('#snowglobe-view .sg-credit')?.textContent).toContain('ParaglidingEarth (CC BY-SA 3.0)');
      expect(host.querySelector('#snowglobe-view .sg-credit')?.textContent).toContain('© OpenStreetMap contributors');
    }, { timeout: 4000 });

    expect(setFocusSpy).toHaveBeenCalledWith(expect.objectContaining({
      windSectors: 0b00_10_10_00_00_00_00_00,
      weatherHazard: true,
      surfaceWindFromDeg: 45,
      surfaceWindMps: 9.2,
      aloftWind: { mps: 10.5, fromDeg: 45 }
    }));

    // Hazard disclosure (`<details class="pop">`) and sheared-lift badge render in `.sg-metrics`
    expect(host.querySelector('#snowglobe-view .point-hazard[data-hazard]')).not.toBeNull();
    expect(host.querySelector('#snowglobe-view .point-sheared')).not.toBeNull();

    // Multi-turnpoint XC route cylinders & turnpoint stepper
    expect(setRouteSpy).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Start' }),
        expect.objectContaining({ label: 'TP1' }),
        expect.objectContaining({ label: 'Goal' })
      ]),
      0
    );
    expect(host.querySelector('#snowglobe-view')?.textContent).toContain('Start 1/3');

    const nextTpBtn = host.querySelector<HTMLButtonElement>('#snowglobe-view button[aria-label="Next turnpoint"]')!;
    await act(async () => {
      nextTpBtn.click();
    });
    expect(host.querySelector('#snowglobe-view')?.textContent).toContain('TP1 2/3');
    expect(pickPoint).toHaveBeenCalledWith(expect.objectContaining({ lat: expect.closeTo(19.098, 2) }), 'TP1');
    expect(selectFrameId).toHaveBeenCalled();

    const shareBtn = host.querySelector<HTMLButtonElement>('#snowglobe-view button[aria-label="Share"]')!;
    await act(async () => {
      shareBtn.click();
    });
    expect(shareView).toHaveBeenCalledTimes(1);

    // 4. Expiring the active forecast build immediately clears 3D weather and withholds wind/climb/stars
    await act(async () => {
      store.writer.forecast({ expired: true });
    });
    expect(host.querySelector('#snowglobe-view')?.textContent).toContain('Expired');
    expect(host.querySelector('#snowglobe-view .point-hazard[data-hazard]')).toBeNull();

    window.history.replaceState(null, '', prevHref);
  });

  it('invalidates cached 3D frames across buildId switches and loads launch safety verdicts in Glide 3D when PointCard is closed', async () => {
    const fakeGl = makeFakeWebGL2();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((contextId: string) => (
      contextId === 'webgl2' ? fakeGl : null
    ) as never);
    vi.spyOn(SnowglobeRenderer.prototype, 'start').mockImplementation(() => {});
    vi.spyOn(snowglobeTiles, 'loadSnowglobeTerrain').mockResolvedValue(makeSyntheticTerrain());

    const buildA = fixtureBuild();
    const frame0 = buildA.manifest.frames[0]!;
    const buildB = {
      ...buildA,
      manifest: {
        ...buildA.manifest,
        buildId: `${buildA.manifest.buildId}-next`,
        model: 'av-wrf' as never
      }
    };

    const cell = (value: number, support = 0) => ({
      value,
      status: 'valid' as const,
      support,
      interpolated: false,
      surfaceId: 's0'
    });
    const samples = vi.fn().mockImplementation(async () => ({
      points: Array.from({ length: 64 }, (_, index) => ({
        index,
        sample: {
          frames: [{
            id: frame0.id,
            layers: {
              'usable-lift-msl': cell(1850, 0),
              'thermal-velocity': cell(2.0, 0),
              'wind-10m-u': cell(4.0),
              'wind-10m-v': cell(0.0)
            }
          }]
        }
      }))
    }));
    const profile = vi.fn().mockResolvedValue({ frames: [] });
    const pointSeries = vi.fn().mockReturnValue({
      load: async () => ({
        siteTerrain: { status: 'valid', elevationM: 880 },
        frames: [{
          id: frame0.id,
          validTime: frame0.validTime,
          intervalStart: frame0.intervalStart,
          intervalEnd: frame0.intervalEnd,
          layers: {
            'wind-10m-u': cell(11.0),
            'wind-10m-v': cell(0.0),
            'wind-gust-10m': cell(18.5),
            'star-rating': cell(0),
            'star-rating-reason': cell(2)
          }
        }]
      }),
      dispose: vi.fn()
    });

    const store = createPreviewStore(createStartup('', null, false).initial);
    // PointCard is closed (`point.open === false`), simulating entering 3D directly from Glide 3D.
    store.writer.forecast({ build: buildA, selectedFrame: frame0.id, timeZone: 'America/Los_Angeles' });

    snowglobeOpen.value = true;
    snowglobe3D?.([
      { lat: 47.503, lon: -121.983, name: 'Tiger Mountain' },
      880,
      { extraM: 10, ratio: 8.5, speedKmh: 36 },
      'Still air',
      null,
      null,
      () => {},
      () => {},
      () => {}
    ]);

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
      openSite: vi.fn(),
      pointElsewhere: () => null,
      closePoint: vi.fn(),
      toggleSaved: vi.fn(),
      retryPacks: vi.fn(),
      pointAction: vi.fn(),
      revealPoint: vi.fn()
    } as unknown as PreviewCommands;

    await act(async () => {
      render(
        <App
          store={store}
          commands={commands}
          services={{ api: { samples, profile, pointSeries } as never, mapSource: { baseUrl: 'http://localhost:8787', request: vi.fn() } as never }}
        />,
        host
      );
    });

    await vi.waitFor(() => {
      expect(pointSeries).toHaveBeenCalledTimes(1);
      // Gusts (`G...`) load even with PointCard closed.
      expect(host.querySelector('#snowglobe-view')?.textContent).toMatch(/G\d+/);
    }, { timeout: 4000 });
    const callsBeforeSwitch = samples.mock.calls.length;
    expect(callsBeforeSwitch).toBeGreaterThan(0);

    // Switching to `buildB` with the same `frame0.id` (`f000`) invalidates `framesCacheRef`, renders configured model label & licence credit.
    await act(async () => {
      store.writer.forecast({ build: buildB, selectedFrame: frame0.id });
    });
    await vi.waitFor(() => {
      expect(samples.mock.calls.length).toBeGreaterThan(callsBeforeSwitch);
      expect(host.querySelector('#snowglobe-view')?.textContent).toContain('WRF Caucasus');
      expect(host.querySelector('#snowglobe-view')?.textContent).not.toContain('AV-WRF');
      expect(host.querySelector('#snowglobe-view .sg-credit')?.textContent).toContain('DWD');
      expect(host.querySelector('#snowglobe-view .sg-credit')?.textContent).toContain('CC BY 4.0');
    }, { timeout: 4000 });
  });

  it('retries unknown airspace loads on toggle, preserves openAIP attribution, marks tailwind & unreached turnpoints, and keeps 2D URL clean on close', async () => {
    const fakeGl = makeFakeWebGL2();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((contextId: string) => (
      contextId === 'webgl2' ? fakeGl : null
    ) as never);
    vi.spyOn(SnowglobeRenderer.prototype, 'start').mockImplementation(() => {});
    vi.spyOn(snowglobeTiles, 'loadSnowglobeTerrain').mockResolvedValue(makeSyntheticTerrain({ lat: 45.85, lon: 6.22 }, 1250, 460));
    vi.spyOn(snowglobeTiles, 'loadSnowglobeLaunchPois').mockResolvedValue([]);

    const airspaceSpy = vi.spyOn(snowglobeTiles, 'loadSnowglobeAirspace3D')
      .mockResolvedValueOnce({ volumes: [], unknown: true })
      .mockResolvedValueOnce({
        volumes: [{
          id: 'tma-1',
          kind: 'ctl',
          cls: 'C',
          label: 'GENEVA TMA · 4500 FT–FL195',
          floorM: 1372,
          ceilingM: 5944,
          floorAglM: null,
          ceilingAglM: null,
          surfaceFloor: false,
          limitsFlight: true,
          parts: [[{ points: [[-1000, -1000], [1000, -1000], [1000, 1000]], clipEdge: [false, false, false] }]]
        }],
        unknown: false
      });

    const prevHref = window.location.href;
    window.history.replaceState(null, '', '/?lat=45.85&lon=6.22&z=12');

    const build = fixtureBuild();
    const frame0 = build.manifest.frames[0]!;
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.intent({ airspaceVisible: true });
    store.writer.notices({ runAge: '4h old' });
    store.writer.forecast({ build, selectedFrame: frame0.id, timeZone: 'Europe/Paris' });
    store.writer.point({
      open: true,
      at: { lat: 45.85, lon: 6.22 },
      location: 'Planfait',
      elevationM: 950,
      // West-only launch (`oct = 6`) hit by 18 km/h East wind (`90 deg`) -> tailwind (`!lee && isTail`)
      site: { lat: 45.85, lon: 6.22, altitude: 950, wind: 2 << (2 * 6) },
      validMs: Date.parse(frame0.validTime),
      card: {
        liftMslM: 2100,
        liftAglM: 1150,
        dryTopMslM: 2100,
        climbMps: 2.0,
        windMps: 5.0,
        windFromDeg: 90,
        gustMps: 5.0,
        launchGustKmh: 18,
        aloft: { mps: 3.0, fromDeg: 270 },
        cloudBase: false,
        noLift: false,
        sheared: false,
        stars: null
      }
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
      pointElsewhere: () => null,
      closePoint: vi.fn(),
      toggleSaved: vi.fn(),
      retryPacks: vi.fn(),
      pointAction: vi.fn(),
      revealPoint: vi.fn()
    } as unknown as PreviewCommands;

    // Synchronously opening 3D defers browser URL mutation until history layer flush
    snowglobeOpen.value = true;
    expect(window.location.search).toBe('?lat=45.85&lon=6.22&z=12');
    await Promise.resolve();
    await Promise.resolve();
    expect(window.location.search).toContain('3d=1');

    await act(async () => {
      render(<App store={store} commands={commands} />, host);
    });

    await vi.waitFor(() => {
      expect(host.querySelector('#snowglobe-view')).not.toBeNull();
    }, { timeout: 4000 });

    // Run age, Tailwind non-colour text suffix, zero-spread gust (`G...`), and catalogued activeSite PGE attribution render
    const text = host.querySelector('#snowglobe-view')?.textContent ?? '';
    expect(text).toContain('4h old');
    expect(text).toContain('· Tailwind');
    expect(text).toMatch(/G\d+/);
    expect(host.querySelector('#snowglobe-view .sg-credit')?.textContent).toContain('ParaglidingEarth (CC BY-SA 3.0)');

    const airspaceBtn = host.querySelector<HTMLButtonElement>('#snowglobe-view button[aria-label="Airspace"]');
    if (airspaceBtn) {
      await vi.waitFor(() => {
        expect(airspaceSpy).toHaveBeenCalledTimes(1);
        expect(host.querySelector('#snowglobe-view [aria-label="Airspace didn\'t load"]')).not.toBeNull();
      });
      // Toggle Airspace off and back on: retries because first load was `unknown: true`
      await act(async () => { airspaceBtn.click(); });
      await act(async () => { airspaceBtn.click(); });
      await vi.waitFor(() => {
        expect(airspaceSpy).toHaveBeenCalledTimes(2);
        expect(host.querySelector('#snowglobe-view .sg-credit')?.textContent).toContain('openAIP (CC BY-NC 4.0)');
      });
      // Toggle Airspace off and back on again after valid load: preserves `openAIP (CC BY-NC 4.0)` credit on cached volumes
      await act(async () => { airspaceBtn.click(); });
      expect(host.querySelector('#snowglobe-view .sg-credit')?.textContent).not.toContain('openAIP (CC BY-NC 4.0)');
      await act(async () => { airspaceBtn.click(); });
      expect(host.querySelector('#snowglobe-view .sg-credit')?.textContent).toContain('openAIP (CC BY-NC 4.0)');
    }

    // Blocked XC turnpoint via `openRouteSnowglobe` withholds previous turnpoint's weather, shows `Not reached`, and clears busy status
    const { openRouteSnowglobe, syncRouteSnowglobe } = await import('../../app/snowglobe-state');
    await act(async () => {
      openRouteSnowglobe({
        points: [
          { lat: 45.85, lon: 6.22, name: 'Planfait' },
          { lat: 45.92, lon: 6.30, name: 'Parmelan' }
        ],
        cumulative: [0, 9_500],
        startMs: Date.parse(frame0.validTime),
        speedMps: 8,
        blockedAtM: 4_200,
        scrub: () => {}
      });
    });
    const nextTp = host.querySelector<HTMLButtonElement>('#snowglobe-view button[aria-label="Next turnpoint"]')!;
    await act(async () => { nextTp.click(); });
    const blockedText = host.querySelector('#snowglobe-view')?.textContent ?? '';
    expect(blockedText).toContain('Parmelan 2/2 · —');
    expect(blockedText).toContain('Not reached');
    expect(blockedText).not.toContain('· Tailwind');
    expect(host.querySelector('#snowglobe-view .sg-status')).toBeNull();

    // Post-horizon unblocked XC turnpoint renders `Outside coverage`
    await act(async () => {
      syncRouteSnowglobe({
        points: [
          { lat: 45.85, lon: 6.22, name: 'Planfait' },
          { lat: 45.92, lon: 6.30, name: 'Parmelan' }
        ],
        cumulative: [0, 900_000],
        startMs: Date.parse(frame0.validTime),
        speedMps: 1,
        blockedAtM: null,
        scrub: () => {}
      });
    });
    expect(host.querySelector('#snowglobe-view')?.textContent ?? '').toContain('Outside coverage');

    // Closing via `Back to map` strips `3d=1` cleanly from the 2D browser URL
    const backBtn = host.querySelector<HTMLButtonElement>('#snowglobe-view button[aria-label="Back to map"]')!;
    await act(async () => { backBtn.click(); });
    expect(snowglobeOpen.value).toBe(false);
    expect(window.location.search).toBe('?lat=45.85&lon=6.22&z=12');

    window.history.replaceState(null, '', prevHref);
  });

  it('selecting a new point in 3D view never mutually aborts PointSeriesController, updates DEM ground elevation immediately, and preserves weather context & climb rungs', async () => {
    const fakeGl = makeFakeWebGL2();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((ctxId: string) => (ctxId === 'webgl2' ? fakeGl : null) as never);
    vi.spyOn(SnowglobeRenderer.prototype, 'start').mockImplementation(() => {});
    const terrain = makeSyntheticTerrain({ lat: 45.853, lon: 6.223 }, 960, 480);
    vi.spyOn(snowglobeTiles, 'loadSnowglobeTerrain').mockResolvedValue(terrain);
    vi.spyOn(snowglobeTiles, 'loadSnowglobeLaunchPois').mockResolvedValue([
      { name: 'Col des Frêtes', shortName: 'Col des Frêtes', lat: 45.8564, lon: 6.2467, eastM: 1_840, northM: 380, elevM: 1_640 }
    ]);

    const base = fixtureBuild();
    const build = {
      ...base,
      manifest: {
        ...base.manifest,
        layers: ['usable-lift-msl', 'thermal-velocity', 'surface-lcl-msl', 'cloud-cover-low', 'wind-10m-u', 'wind-10m-v', 'wind-gust-10m', 'sfc-temp-c', 'star-rating', 'star-rating-reason'] as never,
        surfaces: [{ ...base.manifest.surfaces[0]!, kind: 'native' as const, layers: ['wind-10m-u', 'sfc-temp-c'] as never, profiles: {} as never }]
      }
    };
    const frame0 = build.manifest.frames[0]!;
    const cell = (value: number, support = 0) => ({ value, status: 'valid' as const, support, interpolated: false, surfaceId: 's0' });

    const samples = vi.fn().mockImplementation(async (_b, req: { points: unknown[] }) => ({
      points: req.points.map((_, index) => ({
        index,
        sample: { frames: [{ id: frame0.id, layers: { 'usable-lift-msl': cell(2400, 32), 'thermal-velocity': cell(2.4, 32), 'surface-lcl-msl': cell(2500, 32), 'cloud-cover-low': cell(25), 'wind-10m-u': cell(2.0), 'wind-10m-v': cell(1.0) } }] }
      }))
    }));
    const profile = vi.fn().mockResolvedValue({ frames: [] });

    // Real single-active-load PointSeriesLoader behavior: calling `.load()` while active aborts the prior `.load()`!
    let abortedLoads = 0;
    const makeSingleFlightLoader = (pt: GeoPoint, ready: Promise<void>): PointSeriesLoader => {
      let activeAc: AbortController | null = null;
      return {
        async load(_horizon, signal, opts) {
          if (activeAc && !activeAc.signal.aborted) { abortedLoads++; activeAc.abort(); }
          const ac = new AbortController();
          activeAc = ac;
          const onAbort = () => { abortedLoads++; ac.abort(); };
          signal?.addEventListener('abort', onAbort, { once: true });
          await ready;
          signal?.removeEventListener('abort', onAbort);
          if (ac.signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const series = {
            siteTerrain: { status: 'valid' as const, elevationM: pt.lon > 6.24 ? 1_640 : 540, interpolated: false, surfaceId: 's0', surface: null, verticalDatum: null },
            frames: [{
              id: frame0.id, validTime: frame0.validTime, intervalStart: frame0.intervalStart, intervalEnd: frame0.intervalEnd,
              layers: {
                'usable-lift-msl': cell(2450, 32), 'thermal-velocity': cell(2.6, 32), 'surface-lcl-msl': cell(2550, 32),
                'wind-10m-u': cell(3.2), 'wind-10m-v': cell(0.5), 'wind-gust-10m': cell(4.8),
                'star-rating': cell(4), 'star-rating-reason': cell(0)
              },
              profile: {
                status: 'valid', modelTerrainM: 540, surfacePressureHpa: 950,
                levels: [
                  { pressureHpa: 880, heightM: 1200, temperatureC: 10, dewPointC: 2, uWindMps: 3.5, vWindMps: 1.0, omegaPaS: 0 },
                  { pressureHpa: 800, heightM: 1980, temperatureC: 4, dewPointC: -2, uWindMps: 5.0, vWindMps: 1.5, omegaPaS: 0 },
                  { pressureHpa: 750, heightM: 2480, temperatureC: 0, dewPointC: -4, uWindMps: 6.0, vWindMps: 2.0, omegaPaS: 0 }
                ]
              }
            }]
          };
          opts?.onProgress?.(series as never, 1, false);
          if (activeAc === ac) activeAc = null;
          return series as never;
        },
        dispose: vi.fn()
      };
    };

    // Let the initial fallback finish. Hold the selected point until the pending DEM has been checked.
    const loaded = deferred();
    const pointSeriesCtrl = new PointSeriesController({ pointSeries: (_, pt) => makeSingleFlightLoader(pt, loaded.promise) });
    const apiPointSeries = vi.fn((_: unknown, pt: GeoPoint) => makeSingleFlightLoader(pt, Promise.resolve()));
    const setFocusSpy = vi.spyOn(SnowglobeRenderer.prototype, 'setPointFocus');
    const setTerrain = vi.spyOn(SnowglobeRenderer.prototype, 'setTerrain');

    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.intent({ units: 'metric' });
    store.writer.forecast({ build, selectedFrame: frame0.id, timeZone: 'Europe/Paris' });
    store.writer.point({
      open: true, at: { lat: 45.853, lon: 6.223 }, location: 'Annecy - Planfait', elevationM: 960, validMs: Date.parse(frame0.validTime)
    });

    // Simulate real `commands.pickPoint` opening the new point through `PointSeriesController` (`PointSession`)
    const pickPoint = vi.fn((geo: GeoPoint, siteName?: string) => {
      pointSeriesCtrl.open(build, geo);
      store.writer.point({
        open: true, at: geo, location: siteName ?? `${geo.lat.toFixed(3)}°, ${geo.lon.toFixed(3)}°`,
        site: null, elevationM: null, elevationModel: false, card: null, series: null, failed: false, outside: false, busy: true
      });
      void pointSeriesCtrl.load('day', frame0.id, {
        onLoading() { store.writer.point({ busy: true }); },
        onProgress(series) {
          store.writer.point({
            busy: false, failed: false, series, seriesBuild: build,
            elevationM: series.siteTerrain?.status === 'valid' ? series.siteTerrain.elevationM : null
          });
        },
        onError() { store.writer.point({ busy: false, failed: true }); }
      });
    });

    const commands = {
      selectLayer: vi.fn(), selectRidge: vi.fn(), prepareLayer: vi.fn(), hint: vi.fn(), setWind: vi.fn(),
      showReticle: vi.fn(), toggleWeatherLayer: vi.fn(), prepareWeatherChannel: vi.fn(), selectReference: vi.fn(),
      selectFrameId: vi.fn(), pickPoint, pointElsewhere: () => null, closePoint: vi.fn(), toggleSaved: vi.fn(),
      retryPacks: vi.fn(), pointAction: vi.fn(), revealPoint: vi.fn()
    } as unknown as PreviewCommands;

    snowglobeOpen.value = true;
    await act(async () => {
      render(
        <App store={store} commands={commands} services={{ api: { samples, profile, pointSeries: apiPointSeries } as never, pointSeries: pointSeriesCtrl, mapSource: { baseUrl: 'http://localhost:8787', request: vi.fn() } as never }} />,
        host
      );
    });
    await vi.waitFor(() => expect(setTerrain).toHaveBeenCalledWith(terrain));

    // Hop 1: Click terrain ~3.5 km away (`elevationM` was 960 m at Planfait; DEM at 3.5 km away is 480 m, series siteTerrain is 540 m)
    abortedLoads = 0;
    apiPointSeries.mockClear();
    await act(async () => { pickPoint({ lat: 45.865, lon: 6.179 }); });

    // Immediately while loading: shows new DEM elevation (480 m MSL, never stale 960 m!) and does NOT spawn a competing api.pointSeries load
    expect(host.querySelector('#snowglobe-view')?.textContent).not.toContain('960 m MSL');
    expect(host.querySelector('#snowglobe-view')?.textContent).toContain('480 m MSL');
    expect(apiPointSeries).not.toHaveBeenCalled();

    // Once PointSeriesController settles: 0 aborted loads, zero `No forecast`, refined 540 m elevation, TOL/gusts/verdict, and 3 sounding levels passed to renderer!
    await act(async () => { loaded.resolve(); });
    await vi.waitFor(() => {
      const txt = host.querySelector('#snowglobe-view')?.textContent ?? '';
      expect(txt).toContain('540 m MSL');
      expect(txt).not.toContain('No forecast');
      expect(txt).toContain('TOL 2,450 m MSL');
      expect(setFocusSpy).toHaveBeenLastCalledWith(expect.objectContaining({
        pointLevels: expect.arrayContaining([expect.objectContaining({ heightM: 1200 })])
      }));
    });
    expect(abortedLoads).toBe(0);

    // Coarse model-grid ground (`elevationModel: true`) never overrides 30 m 3D DEM terrain (`480 m MSL`).
    await act(async () => {
      store.writer.point({ elevationM: 1420, elevationModel: true });
    });
    expect(host.querySelector('#snowglobe-view')?.textContent).toContain('480 m MSL');
    expect(host.querySelector('#snowglobe-view')?.textContent).not.toContain('1,420 m MSL');
  });

  it('standalone Glide 3D fallback PointSeries loader completes multi-phase onProgress + full day pages without self-aborting on progress or glideState ticks', async () => {
    const fakeGl = makeFakeWebGL2();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((ctxId: string) => (ctxId === 'webgl2' ? fakeGl : null) as never);
    vi.spyOn(SnowglobeRenderer.prototype, 'start').mockImplementation(() => {});
    const terrain = makeSyntheticTerrain({ lat: 45.853, lon: 6.223 }, 960, 610);
    vi.spyOn(snowglobeTiles, 'loadSnowglobeTerrain').mockResolvedValue(terrain);
    vi.spyOn(snowglobeTiles, 'loadSnowglobeLaunchPois').mockResolvedValue([]);

    const base = fixtureBuild();
    const build = {
      ...base,
      manifest: {
        ...base.manifest,
        layers: ['usable-lift-msl', 'thermal-velocity', 'surface-lcl-msl', 'cloud-cover-low', 'wind-10m-u', 'wind-10m-v', 'wind-gust-10m', 'star-rating', 'star-rating-reason'] as never,
        surfaces: [{ ...base.manifest.surfaces[0]!, kind: 'native' as const, layers: ['wind-10m-u'] as never, profiles: {} as never }]
      }
    };
    const frame0 = build.manifest.frames[0]!;
    const frame1 = build.manifest.frames[1]!;
    const cell = (value: number, support = 0) => ({ value, status: 'valid' as const, support, interpolated: false, surfaceId: 's0' });

    const samples = vi.fn().mockResolvedValue({ points: [] });
    const profile = vi.fn().mockResolvedValue({ frames: [] });

    let abortedFallbackLoads = 0;
    const apiPointSeries = vi.fn((_b: unknown, _pt: GeoPoint): PointSeriesLoader => ({
      load(_horizon, signal, opts) {
        const onAbort = () => { abortedFallbackLoads++; };
        signal?.addEventListener('abort', onAbort, { once: true });
        return new Promise((resolve, reject) => {
          // Phase 1 (`t = 5 ms`): `/sample` page 0 resolves before `/profile` page 0 and remaining day pages (`frame1`)
          setTimeout(() => {
            if (signal?.aborted) return;
            opts?.onProgress?.({
              frames: [{
                id: frame0.id, validTime: frame0.validTime, intervalStart: frame0.intervalStart, intervalEnd: frame0.intervalEnd,
                layers: { 'usable-lift-msl': cell(2300, 32), 'thermal-velocity': cell(2.2, 32), 'wind-10m-u': cell(2.5), 'wind-10m-v': cell(1.0), 'star-rating': cell(4), 'star-rating-reason': cell(0) }
              }]
            } as never, 2, true);
          }, 5);
          // Phase 2 (`t = 25 ms`): `/profile` levels + remaining day frames (`frame1`) resolve completely
          setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
            const fullSeries = {
              frames: [
                {
                  id: frame0.id, validTime: frame0.validTime, intervalStart: frame0.intervalStart, intervalEnd: frame0.intervalEnd,
                  layers: { 'usable-lift-msl': cell(2300, 32), 'thermal-velocity': cell(2.2, 32), 'wind-10m-u': cell(2.5), 'wind-10m-v': cell(1.0), 'star-rating': cell(4), 'star-rating-reason': cell(0) },
                  profile: {
                    status: 'valid', modelTerrainM: 610, surfacePressureHpa: 940,
                    levels: [{ pressureHpa: 850, heightM: 1520, temperatureC: 8, dewPointC: 1, uWindMps: 4.0, vWindMps: 1.5, omegaPaS: 0 }]
                  }
                },
                {
                  id: frame1.id, validTime: frame1.validTime, intervalStart: frame1.intervalStart, intervalEnd: frame1.intervalEnd,
                  layers: { 'usable-lift-msl': cell(2680, 32), 'thermal-velocity': cell(3.1, 32), 'wind-10m-u': cell(3.0), 'wind-10m-v': cell(1.2), 'star-rating': cell(5), 'star-rating-reason': cell(0) },
                  profile: {
                    status: 'valid', modelTerrainM: 610, surfacePressureHpa: 940,
                    levels: [{ pressureHpa: 820, heightM: 1810, temperatureC: 6, dewPointC: 0, uWindMps: 5.0, vWindMps: 2.0, omegaPaS: 0 }]
                  }
                }
              ]
            };
            resolve(fullSeries as never);
          }, 25);
        });
      },
      dispose: vi.fn()
    }));

    const setFocusSpy = vi.spyOn(SnowglobeRenderer.prototype, 'setPointFocus');
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.intent({ units: 'metric' });
    store.writer.forecast({ build, selectedFrame: frame0.id, timeZone: 'Europe/Paris' });
    // PointCard is closed (`point.open = false`), standalone Glide 3D owns `selectedAt` at an off-center launch
    const glideBase = {
      from: { lat: 45.875, lon: 6.195, name: 'Semnoz Crest' },
      groundM: 610, startM: 620, ratio: 8,
      settings: { extraM: 10, ratio: 8, speedKmh: 36, extraSinkMs: 0, minArrival: 0 },
      mode: 'Forecast' as const, to: null, arrivalM: null, distanceM: null, missing: null, path: [], frameId: frame0.id
    };
    snowglobeGlide.value = glideBase;
    snowglobeOpen.value = true;

    const commands = {
      selectLayer: vi.fn(), selectRidge: vi.fn(), prepareLayer: vi.fn(), hint: vi.fn(), setWind: vi.fn(),
      showReticle: vi.fn(), toggleWeatherLayer: vi.fn(), prepareWeatherChannel: vi.fn(), selectReference: vi.fn(),
      selectFrameId: vi.fn(), pointElsewhere: () => null, closePoint: vi.fn(), toggleSaved: vi.fn(),
      retryPacks: vi.fn(), pointAction: vi.fn(), revealPoint: vi.fn()
    } as unknown as PreviewCommands;

    await act(async () => {
      render(
        <App store={store} commands={commands} services={{ api: { samples, profile, pointSeries: apiPointSeries } as never, mapSource: { baseUrl: 'http://localhost:8787', request: vi.fn() } as never }} />,
        host
      );
    });

    // Mid-load `glideState` emission for the same launch coordinates must NOT abort or restart the in-flight fallback `api.pointSeries` load!
    await new Promise(r => setTimeout(r, 12));
    await act(async () => { snowglobeGlide.value = { ...glideBase, ratio: 10 }; });

    await vi.waitFor(() => {
      expect(setFocusSpy).toHaveBeenLastCalledWith(expect.objectContaining({
        pointLevels: expect.arrayContaining([expect.objectContaining({ heightM: 1520 })])
      }));
    });
    expect(abortedFallbackLoads).toBe(0);
    expect(apiPointSeries).toHaveBeenCalledTimes(1);

    // Scrubbing `#clock-foot` to `frame1` immediately displays `frame1`'s loaded series (`TOL 2,680 m MSL`) without extra loads!
    await act(async () => {
      store.writer.forecast({ selectedFrame: frame1.id });
      snowglobeGlide.value = { ...glideBase, ratio: 10, frameId: frame1.id };
    });
    await vi.waitFor(() => {
      const txt = host.querySelector('#snowglobe-view')?.textContent ?? '';
      expect(txt).toContain('2,680 m MSL');
      expect(txt).toContain('5★');
    });
    expect(abortedFallbackLoads).toBe(0);
    expect(apiPointSeries).toHaveBeenCalledTimes(1);

    // Hopping `A -> B` until Phase 1 `onProgress` overwrites `fetchedSeries`, then hopping back to `A` before `B` completes, reloads `A` cleanly!
    await act(async () => {
      snowglobeGlide.value = { ...glideBase, from: { lat: 45.89, lon: 6.21, name: 'Launch B' }, ratio: 10, frameId: frame1.id };
    });
    await new Promise(r => setTimeout(r, 10));
    await act(async () => {
      snowglobeGlide.value = { ...glideBase, ratio: 10, frameId: frame1.id };
    });
    await vi.waitFor(() => {
      expect(apiPointSeries).toHaveBeenCalledTimes(3);
      const txt = host.querySelector('#snowglobe-view')?.textContent ?? '';
      expect(txt).toContain('2,680 m MSL');
      expect(txt).toContain('5★');
    });
    snowglobeGlide.value = null;
  });

  it('toggling satelliteVisible, satelliteSeason, or sitesVisible runs split effects with clearSatellite() without reloading DEM terrain or clearing framesCacheRef', async () => {
    const terrain = makeSyntheticTerrain({ lat: 45.85, lon: 6.22 }, 1550, 480);
    const loadTerrainSpy = vi.spyOn(snowglobeTiles, 'loadSnowglobeTerrain').mockResolvedValue(terrain);
    const satCanvas1 = document.createElement('canvas');
    satCanvas1.width = 64; satCanvas1.height = 64;
    const satCanvas2 = document.createElement('canvas');
    satCanvas2.width = 64; satCanvas2.height = 64;
    const loadSatSpy = vi.spyOn(snowglobeTiles, 'loadSnowglobeSatellite').mockImplementation(async (_t, season, _iso, _mob, _sig, onUpdate) => {
      onUpdate(season === 'q1' ? satCanvas2 : satCanvas1, [`Satellite ${season}`]);
    });
    const loadPoisSpy = vi.spyOn(snowglobeTiles, 'loadSnowglobeLaunchPois').mockImplementation(async (_t, _sig, _cat, sitesVisible) =>
      sitesVisible
        ? [{ name: 'Col de la Forclaz', shortName: 'Forclaz', lat: 45.84, lon: 6.21, eastM: -700, northM: -900, elevM: 1260 }]
        : []
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(makeFakeWebGL2() as never);
    const clearSatSpy = vi.spyOn(SnowglobeRenderer.prototype, 'clearSatellite');
    const setSatSpy = vi.spyOn(SnowglobeRenderer.prototype, 'setSatelliteCanvas');

    const base = fixtureBuild();
    const build = {
      ...base,
      manifest: {
        ...base.manifest,
        layers: ['usable-lift-msl', 'thermal-velocity', 'surface-lcl-msl', 'wind-10m-u', 'wind-10m-v', 'sfc-temp-c'] as never
      }
    };
    const frame0 = build.manifest.frames[0]!;
    const cell = (value: number, support = 0) => ({ value, status: 'valid' as const, support, interpolated: false, surfaceId: 's0' });
    const samples = vi.fn().mockImplementation(async (_b, req: { points: unknown[] }) => ({
      points: req.points.map((_, index) => ({
        index,
        sample: {
          frames: [{
            id: frame0.id,
            layers: {
              'usable-lift-msl': cell(2100, 32), 'thermal-velocity': cell(2.1, 32),
              'surface-lcl-msl': cell(2300, 32), 'wind-10m-u': cell(3.5), 'wind-10m-v': cell(1.2), 'sfc-temp-c': cell(15)
            }
          }]
        }
      }))
    }));
    const profile = vi.fn().mockResolvedValue({
      frames: [{
        id: frame0.id, validTime: frame0.validTime, intervalStart: frame0.intervalStart, intervalEnd: frame0.intervalEnd,
        layers: { 'sfc-temp-c': cell(15) },
        profile: {
          status: 'valid', modelTerrainM: 1200, surfacePressureHpa: 880,
          levels: [{ pressureHpa: 850, heightM: 1500, temperatureC: 9, dewPointC: 2, uWindMps: 4, vWindMps: 1, omegaPaS: 0 }]
        }
      }]
    });

    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.intent({ units: 'metric', satelliteVisible: true, satelliteSeason: 'q3', sitesVisible: true });
    store.writer.forecast({ build, selectedFrame: frame0.id, timeZone: 'Europe/Paris' });
    store.writer.point({ open: true, at: { lat: 45.85, lon: 6.22 }, location: 'Montmin' });
    const commands = {
      selectLayer: vi.fn(), selectRidge: vi.fn(), prepareLayer: vi.fn(), hint: vi.fn(), setWind: vi.fn(),
      showReticle: vi.fn(), toggleWeatherLayer: vi.fn(), prepareWeatherChannel: vi.fn(), selectReference: vi.fn(),
      selectFrameId: vi.fn(), pointElsewhere: () => null, closePoint: vi.fn(), toggleSaved: vi.fn(),
      retryPacks: vi.fn(), pointAction: vi.fn(), revealPoint: vi.fn()
    } as unknown as PreviewCommands;

    snowglobeOpen.value = true;
    await act(async () => {
      render(
        <App store={store} commands={commands} services={{ api: { samples, profile } as never, mapSource: { baseUrl: 'http://localhost:8787', request: vi.fn() } as never }} />,
        host
      );
    });
    await vi.waitFor(() => {
      expect(loadTerrainSpy).toHaveBeenCalledTimes(1);
      expect(loadSatSpy).toHaveBeenCalledTimes(1);
      expect(loadPoisSpy).toHaveBeenCalledTimes(1);
      expect(samples).toHaveBeenCalledTimes(2);
      expect(host.querySelector('#snowglobe-view .sg-credit')?.textContent).toContain('Satellite q3');
    });

    // 1. Disabling satellite calls clearSatellite(), clears credits, and does NOT reload terrain or clear framesCacheRef.
    clearSatSpy.mockClear();
    await act(async () => { store.writer.intent({ satelliteVisible: false }); });
    await vi.waitFor(() => {
      expect(clearSatSpy).toHaveBeenCalledTimes(1);
      expect(host.querySelector('#snowglobe-view .sg-credit')?.textContent).not.toContain('Satellite q3');
    });
    expect(loadTerrainSpy).toHaveBeenCalledTimes(1);
    expect(samples).toHaveBeenCalledTimes(2);
    expect(satCanvas1.width).toBe(0);
    expect(satCanvas1.height).toBe(0);

    // 2. Re-enabling satellite with a new season loads satellite only (no terrain/forecast reload).
    await act(async () => { store.writer.intent({ satelliteVisible: true, satelliteSeason: 'q1' }); });
    await vi.waitFor(() => {
      expect(loadSatSpy).toHaveBeenCalledTimes(2);
      expect(setSatSpy).toHaveBeenLastCalledWith(satCanvas2);
      expect(host.querySelector('#snowglobe-view .sg-credit')?.textContent).toContain('Satellite q1');
    });
    expect(loadTerrainSpy).toHaveBeenCalledTimes(1);
    expect(samples).toHaveBeenCalledTimes(2);

    // 3. Toggling sitesVisible reloads launch POIs only (no terrain/satellite/forecast reload).
    await act(async () => { store.writer.intent({ sitesVisible: false }); });
    await vi.waitFor(() => {
      expect(loadPoisSpy).toHaveBeenCalledTimes(2);
      expect(loadPoisSpy).toHaveBeenLastCalledWith(terrain, expect.any(AbortSignal), null, false);
    });
    expect(loadTerrainSpy).toHaveBeenCalledTimes(1);
    expect(loadSatSpy).toHaveBeenCalledTimes(2);
    expect(samples).toHaveBeenCalledTimes(2);
  });

  it('caches uniform locations in initGlResources(), rebuilds them on WebGL context restore, and releases buffers in clearSatellite() and destroy()', () => {
    let progSeq = 0;
    const getUniformCalls: Array<{ prog: { id: number }; name: string }> = [];
    const uniform1fCalls: Array<{ loc: { progId: number; name: string }; val: number }> = [];
    const uniformM4Calls: Array<{ loc: { progId: number; name: string } }> = [];

    const gl = new Proxy({}, {
      get: (_target, prop) => {
        if (prop === 'createProgram') return () => ({ id: ++progSeq });
        if (prop === 'getUniformLocation') {
          return (prog: { id: number }, name: string) => {
            getUniformCalls.push({ prog, name });
            return { progId: prog.id, name };
          };
        }
        if (prop === 'uniform1f') return (loc: { progId: number; name: string } | null, val: number) => { if (loc) uniform1fCalls.push({ loc, val }); };
        if (prop === 'uniformMatrix4fv') return (loc: { progId: number; name: string } | null) => { if (loc) uniformM4Calls.push({ loc }); };
        if (prop === 'getShaderParameter' || prop === 'getProgramParameter') return () => true;
        if (prop === 'getExtension') return () => null;
        if (typeof prop === 'string' && prop.startsWith('create')) return () => ({});
        if (typeof prop === 'string' && prop === prop.toUpperCase()) return 1;
        return () => {};
      }
    }) as unknown as WebGL2RenderingContext;

    const canvas = document.createElement('canvas');
    Object.defineProperty(canvas, 'clientWidth', { value: 640, configurable: true });
    Object.defineProperty(canvas, 'clientHeight', { value: 480, configurable: true });
    vi.spyOn(canvas, 'getContext').mockReturnValue(gl as never);

    let rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(cb => { rafQueue.push(cb); return rafQueue.length; });
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
    const flushRaf = (now: number) => {
      const cbs = rafQueue;
      rafQueue = [];
      for (const cb of cbs) cb(now);
    };

    const terrain = makeSyntheticTerrain();
    const renderer = new SnowglobeRenderer(canvas, false);
    const initCount = getUniformCalls.length;
    expect(initCount).toBeGreaterThan(30);

    const sat = document.createElement('canvas');
    sat.width = 1280; sat.height = 1280;
    renderer.setTerrain(terrain);
    renderer.setSatelliteCanvas(sat);
    renderer.start();

    // Multiple render frames make ZERO additional gl.getUniformLocation() calls.
    getUniformCalls.length = 0;
    uniform1fCalls.length = 0;
    flushRaf(100);
    renderer.wake();
    flushRaf(116);
    expect(getUniformCalls).toHaveLength(0);
    expect(uniform1fCalls.some(c => c.loc.name === 'uSatReady' && c.val === 1)).toBe(true);
    const preRestoreProgIds = new Set(uniformM4Calls.map(c => c.loc.progId));
    expect(Math.max(...preRestoreProgIds)).toBeLessThanOrEqual(6);

    // WebGL context lost + restored rebuilds programs and uniform location cache with fresh post-restore locations.
    const lostEv = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(lostEv);
    expect(lostEv.defaultPrevented).toBe(true);
    const restoreSceneSpy = vi.spyOn(snowglobeScene, 'buildSnowglobeSceneGeometry');
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(getUniformCalls.length).toBe(initCount);

    uniform1fCalls.length = 0;
    uniformM4Calls.length = 0;
    flushRaf(150);
    expect(restoreSceneSpy).toHaveBeenCalledTimes(1);
    expect(uniformM4Calls.length).toBeGreaterThan(0);
    for (const call of uniformM4Calls) expect(call.loc.progId).toBeGreaterThan(6);
    expect(uniform1fCalls.some(c => c.loc.name === 'uSatReady' && c.val === 1)).toBe(true);

    // clearSatellite() resets uSatReady to 0 and shrinks/releases satSource.
    renderer.clearSatellite();
    expect(sat.width).toBe(0);
    expect(sat.height).toBe(0);
    uniform1fCalls.length = 0;
    flushRaf(170);
    expect(uniform1fCalls.some(c => c.loc.name === 'uSatReady' && c.val === 0)).toBe(true);

    // destroy() shrinks/releases satSource and zeroes large typed-array scratch buffers.
    const sat2 = document.createElement('canvas');
    sat2.width = 1280; sat2.height = 1280;
    renderer.setSatelliteCanvas(sat2);
    renderer.destroy();
    expect(sat2.width).toBe(0);
    expect(sat2.height).toBe(0);
    expect(canvas.width).toBe(1);
    expect(canvas.height).toBe(1);
    expect((renderer as unknown as { streamScratch: Float32Array }).streamScratch.length).toBe(0);
  });

  it('skips onAnchors() on idle camera wind frames, invalidates on anchor inputs, and avoids redundant DOM mutations in syncSnowglobePins()', () => {
    const canvas = document.createElement('canvas');
    let cssW = 800;
    const cssH = 600;
    Object.defineProperty(canvas, 'clientWidth', { get: () => cssW, configurable: true });
    Object.defineProperty(canvas, 'clientHeight', { get: () => cssH, configurable: true });
    vi.spyOn(canvas, 'getContext').mockReturnValue(makeFakeWebGL2() as never);

    let rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(cb => { rafQueue.push(cb); return rafQueue.length; });
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
    const flushRaf = (now: number) => {
      const cbs = rafQueue;
      rafQueue = [];
      for (const cb of cbs) cb(now);
    };

    const onAnchors = vi.fn<(a: SnowglobeAnchors) => void>();
    const terrain = makeSyntheticTerrain();
    const frame = buildSnowglobeFrameData('f00', Date.UTC(2026, 5, 20, 12, 0), terrain, null, {
      id: 'f00', validTime: '2026-06-20T12:00:00Z', intervalStart: '2026-06-20T12:00:00Z', intervalEnd: '2026-06-20T13:00:00Z',
      layers: {},
      profile: {
        status: 'valid', modelTerrainM: 880, surfacePressureHpa: 910,
        levels: [
          { pressureHpa: 900, heightM: 920, temperatureC: 15, dewPointC: 6, uWindMps: 4.5, vWindMps: 1.5, omegaPaS: 0 },
          { pressureHpa: 820, heightM: 1750, temperatureC: 8, dewPointC: 2, uWindMps: 6.5, vWindMps: 2.0, omegaPaS: 0 }
        ]
      }
    } as never, null, true);
    const spatialFrame = { ...frame, spatialReady: true };

    const renderer = new SnowglobeRenderer(canvas, false, onAnchors);
    renderer.setTerrain(terrain);
    renderer.setFrame(spatialFrame, [0.3, 0.7, -0.5, 45]);
    renderer.start();

    // Frame 1 emits anchors; subsequent idle wind-animation frames skip onAnchors().
    flushRaf(100);
    expect(onAnchors).toHaveBeenCalledTimes(1);
    flushRaf(116);
    flushRaf(132);
    flushRaf(148);
    expect(onAnchors).toHaveBeenCalledTimes(1);

    // Camera orbit invalidates and re-emits anchors.
    renderer.orbitBy(0.1, 0);
    flushRaf(164);
    expect(onAnchors).toHaveBeenCalledTimes(2);
    flushRaf(180);
    expect(onAnchors).toHaveBeenCalledTimes(2);

    // Viewport resize invalidates.
    cssW = 900;
    renderer.wake();
    flushRaf(196);
    expect(onAnchors).toHaveBeenCalledTimes(3);

    // Head clearance, credit cutout, and layer toggles each invalidate.
    renderer.setHeadClearancePx(130);
    flushRaf(212);
    expect(onAnchors).toHaveBeenCalledTimes(4);

    renderer.setCreditCutout(420, 560);
    flushRaf(228);
    expect(onAnchors).toHaveBeenCalledTimes(5);

    renderer.setLayers({ lift: true, clouds: true, wind: false, ridge: false, imperial: false });
    flushRaf(244);
    expect(onAnchors).toHaveBeenCalledTimes(6);

    // syncSnowglobePins() performs zero redundant DOM writes when called again with identical anchors.
    const pinDom = createSnowglobePinDom();
    const rungEl = document.createElement('div');
    rungEl.append(document.createElement('i'), document.createElement('span'));
    pinDom.rungs[0] = rungEl;
    const tpEl = document.createElement('button');
    pinDom.turnpoints[0] = tpEl;
    const sampleAnchors: SnowglobeAnchors = {
      lift: null, lcl: null, glideArrival: null, valleyLz: null, airspaces: [], pois: [],
      turnpoints: [{ idx: 0, label: 'TP1', active: true, x: 240, y: 180 }],
      windRungs: [{ key: 'r0', x: 310, y: 220, altitudeM: 1500, u: 5, v: 2, speedMps: 5.4, tier: 'white' }],
      compass: [
        { label: 'N', x: 100, y: 100, visible: true },
        { label: 'E', x: 200, y: 100, visible: false },
        { label: 'S', x: 300, y: 100, visible: false },
        { label: 'W', x: 400, y: 100, visible: false }
      ]
    };
    syncSnowglobePins(pinDom, sampleAnchors, 'metric', []);
    const rungStyleSpy = vi.spyOn(rungEl.style, 'setProperty');
    const tpAttrSpy = vi.spyOn(tpEl, 'setAttribute');
    syncSnowglobePins(pinDom, sampleAnchors, 'metric', []);
    expect(rungStyleSpy).not.toHaveBeenCalled();
    expect(tpAttrSpy).not.toHaveBeenCalled();

    renderer.destroy();
  });

  it('sameFocusMeta() detects per-level pointLevels value updates with identical length and rebuilds 3D wind rungs', () => {
    const bufferDataSpy = vi.fn();
    const gl = new Proxy({}, {
      get: (_target, prop) => {
        if (prop === 'bufferData') return bufferDataSpy;
        if (prop === 'getShaderParameter' || prop === 'getProgramParameter') return () => true;
        if (prop === 'getExtension') return () => null;
        if (typeof prop === 'string' && prop.startsWith('create')) return () => ({});
        if (typeof prop === 'string' && prop === prop.toUpperCase()) return 1;
        return () => {};
      }
    }) as unknown as WebGL2RenderingContext;

    const canvas = document.createElement('canvas');
    Object.defineProperty(canvas, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(canvas, 'clientHeight', { value: 600, configurable: true });
    vi.spyOn(canvas, 'getContext').mockReturnValue(gl as never);
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(cb => { rafQueue.push(cb); return rafQueue.length; });
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
    const flushRaf = (now: number) => { for (const cb of rafQueue.splice(0)) cb(now); };

    let lastAnchors: SnowglobeAnchors | null = null;
    const terrain = makeSyntheticTerrain();
    const frame = buildSnowglobeFrameData('f00', Date.UTC(2026, 5, 20, 12, 0), terrain, null, undefined, null, true);
    const renderer = new SnowglobeRenderer(canvas, false, a => { lastAnchors = a; });
    renderer.setTerrain(terrain);
    renderer.setFrame(frame, [0.3, 0.7, -0.5, 45]);
    renderer.start();

    const baseLevels = [
      { heightM: 920, u: 3.0, v: 1.0, w: 0, rh: 40, tempC: 14, pressureHpa: 900 },
      { heightM: 1850, u: 4.0, v: 1.5, w: 0, rh: 50, tempC: 8, pressureHpa: 820 }
    ];
    renderer.setPointFocus({ eastM: 0, northM: 0, liftMslM: 1850, pointLevels: baseLevels, animate: false });
    flushRaf(100);
    const initialRungs = (lastAnchors as SnowglobeAnchors | null)?.windRungs ?? [];
    expect(initialRungs.length).toBeGreaterThan(0);

    // Passing a fresh array with identical level values skips rebuildBeaconLines().
    bufferDataSpy.mockClear();
    renderer.setPointFocus({
      eastM: 0, northM: 0, liftMslM: 1850,
      pointLevels: baseLevels.map(l => ({ ...l })),
      animate: false
    });
    flushRaf(108);
    expect(bufferDataSpy).not.toHaveBeenCalled();

    // Passing the SAME length (2) with updated wind values marks the scene dirty and rebuilds on the next draw.
    const updatedLevels = [
      { heightM: 920, u: 11.0, v: -4.0, w: 0, rh: 40, tempC: 14, pressureHpa: 900 },
      { heightM: 1850, u: 13.0, v: -5.0, w: 0, rh: 50, tempC: 8, pressureHpa: 820 }
    ];
    renderer.setPointFocus({ eastM: 0, northM: 0, liftMslM: 1850, pointLevels: updatedLevels, animate: false });
    expect(bufferDataSpy).not.toHaveBeenCalled();
    flushRaf(116);
    expect(bufferDataSpy).toHaveBeenCalled();
    const updatedRungs = (lastAnchors as SnowglobeAnchors | null)?.windRungs ?? [];
    expect(updatedRungs.length).toBeGreaterThan(0);
    expect(updatedRungs[0]!.speedMps).toBeGreaterThan(10);

    renderer.destroy();
  });

  it('guards setPointerCapture failures, matches sampleWind3D scratch parity, and supports explicit setSnowglobeUrlFlushHook()', () => {
    // 1. setPointerCapture throwing NotFoundError must not abort pointer tracking / orbit / settle.
    const canvas = document.createElement('canvas');
    canvas.setPointerCapture = vi.fn(() => { throw new DOMException('Invalid pointer', 'NotFoundError'); });
    const rendererStub = {
      orbitBy: vi.fn(), zoomBy: vi.fn(), clearHover: vi.fn(), updateHover: vi.fn(), pickTerrain: vi.fn()
    } as unknown as SnowglobeRenderer;
    const onCameraSettled = vi.fn();
    const onTerrainTap = vi.fn();
    const gestures = createSnowglobeGestures(() => canvas, () => rendererStub, () => ({ onCameraSettled, onTerrainTap }));

    expect(() => {
      gestures.onPointerDown({ pointerId: 7, clientX: 100, clientY: 100 } as PointerEvent);
      gestures.onPointerMove({ pointerId: 7, clientX: 140, clientY: 115, pointerType: 'mouse' } as PointerEvent);
      gestures.onPointerUp({ pointerId: 7, clientX: 140, clientY: 115, type: 'pointerup' } as PointerEvent);
    }).not.toThrow();
    expect(rendererStub.orbitBy).toHaveBeenCalled();
    expect(onCameraSettled).toHaveBeenCalledTimes(1);

    // 2. sampleWind3D scratch output parameter reuses target tuple and matches allocating call.
    const terrain = makeSyntheticTerrain();
    const frame = buildSnowglobeFrameData('f00', Date.UTC(2026, 5, 20, 12, 0), terrain, null, {
      id: 'f00', validTime: '2026-06-20T12:00:00Z', intervalStart: '2026-06-20T12:00:00Z', intervalEnd: '2026-06-20T13:00:00Z',
      layers: {},
      profile: {
        status: 'valid', modelTerrainM: 880, surfacePressureHpa: 910,
        levels: [
          { pressureHpa: 900, heightM: 920, temperatureC: 15, dewPointC: 6, uWindMps: 4.5, vWindMps: 1.5, omegaPaS: -0.2 },
          { pressureHpa: 800, heightM: 1950, temperatureC: 7, dewPointC: 1, uWindMps: 8.5, vWindMps: -2.0, omegaPaS: 0.1 }
        ]
      }
    } as never, {
      windValid: true,
      u10: new Float32Array(16).fill(3.2), v10: new Float32Array(16).fill(1.1),
      gust10: new Float32Array(16).fill(5.0), hasGustLayer: true,
      uBl: new Float32Array(16).fill(5.4), vBl: new Float32Array(16).fill(-0.8),
      coverTotal: new Float32Array(16), coverMid: new Float32Array(16), coverHigh: new Float32Array(16),
      hasMidLayer: false, hasHighLayer: false, tempC: new Float32Array(16).fill(14), dewC: new Float32Array(16).fill(6)
    }, true);
    const scratch: [number, number, number] = [0, 0, 0];
    for (const mslM of [900, 1400, 2600]) {
      const alloc = sampleWind3D(frame, 1200, -800, mslM, 880);
      const reused = sampleWind3D(frame, 1200, -800, mslM, 880, scratch);
      expect(reused).toBe(scratch);
      expect(reused).toEqual(alloc);
    }

    // 3. Explicit setSnowglobeUrlFlushHook() controls when &3d=1 is flushed to window.location.
    window.history.replaceState(null, '', '/?lat=45.85&lon=6.22&z=12');
    let deferredFlush: (() => void) | null = null;
    setSnowglobeUrlFlushHook(flush => { deferredFlush = flush; });
    snowglobeOpen.value = true;
    expect(deferredFlush).not.toBeNull();
    expect(window.location.search).toBe('?lat=45.85&lon=6.22&z=12');
    deferredFlush!();
    expect(window.location.search).toContain('3d=1');
  });

  it('skips the 450 ms wait when satellite metadata is cached or inapplicable, deduplicates cold fetches, bounds stalls, refreshes late credits, and respects abort/retry/offline/Save-Data/seasonal zoom', async () => {
    const terrain = makeSyntheticTerrain({ lat: 47.503, lon: -121.983 }, 880, 120);
    const seasonalFixture = (seasonalMaxZoom = 14) => ({
      maxZoom: 19,
      seasonalMaxZoom,
      tileSize: 256,
      seasons: true,
      attribution: 'Global Base',
      sources: [
        { attribution: 'Copernicus Sentinel', minZoom: 9, maxZoom: seasonalMaxZoom, seasons: ['q1', 'q2', 'q3', 'q4'] },
        { attribution: 'Global Base', minZoom: 0, maxZoom: 19 }
      ]
    });
    const fakeCtx = () => ({
      drawImage: vi.fn(),
      globalCompositeOperation: 'source-over',
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      fillStyle: '',
      fillRect: vi.fn()
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((contextId: string) => (
      contextId === '2d' ? fakeCtx() : null
    ) as never);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: vi.fn() })));
    vi.stubGlobal('navigator', { connection: { type: 'wifi', effectiveType: '4g', saveData: false } });

    const flushMicrotasks = async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    };
    const tileResponse = () => new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    const metaResponse = (payload: object) => new Response(JSON.stringify(payload), { status: 200 });

    // 1. Warm cache hit: after microtasks and ZERO clock advance, starts first tile with ZERO new metadata fetches.
    const warmTiles = 'https://sg-warm.example/v1/satellite/{mode}/{z}/{x}/{y}';
    const warmUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      warmUrls.push(url);
      if (url.endsWith('/v1/satellite/meta')) return metaResponse(seasonalFixture(14));
      return tileResponse();
    });
    await ensureSatelliteMeta(undefined, warmTiles);
    expect(warmUrls).toEqual(['https://sg-warm.example/v1/satellite/meta']);
    warmUrls.length = 0;

    vi.useFakeTimers();
    try {
      const warmUpdates: Array<readonly string[]> = [];
      const warmAc = new AbortController();
      const warmDone = snowglobeTiles.loadSnowglobeSatellite(
        terrain, 'q1', '2026-01-20T12:00:00Z', false, warmAc.signal,
        (_canvas, credits) => { warmUpdates.push(credits); },
        warmTiles
      );
      await flushMicrotasks();
      expect(warmUrls.filter(u => u.endsWith('/v1/satellite/meta'))).toHaveLength(0);
      expect(warmUrls.some(u => u.startsWith('https://sg-warm.example/v1/satellite/q1/'))).toBe(true);
      await warmDone;
      expect(warmUpdates.at(-1)).toEqual(['Copernicus Sentinel', 'Global Base']);

      // 2. Custom template with no metadata endpoint: 0 ms wait and 0 metadata fetches.
      const customTiles = 'https://custom-imagery.example/tiles/{z}/{x}/{y}.jpg';
      const customUrls: string[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        customUrls.push(url);
        return tileResponse();
      });
      const customUpdates: Array<readonly string[]> = [];
      const customDone = snowglobeTiles.loadSnowglobeSatellite(
        terrain, 'q1', '2026-01-20T12:00:00Z', true, new AbortController().signal,
        (_canvas, credits) => { customUpdates.push(credits); },
        customTiles
      );
      await flushMicrotasks();
      expect(customUrls.some(u => u.includes('/meta'))).toBe(false);
      expect(customUrls.some(u => u.startsWith('https://custom-imagery.example/tiles/'))).toBe(true);
      await customDone;
      expect(customUpdates).toHaveLength(1);

      // 3. Two cold consumers share ONE metadata fetch; quick response releases both promptly before 450 ms.
      const coldTiles = 'https://sg-cold-shared.example/v1/satellite/{mode}/{z}/{x}/{y}';
      const coldUrls: string[] = [];
      let resolveColdMeta!: (res: Response) => void;
      vi.spyOn(globalThis, 'fetch').mockImplementation(input => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        coldUrls.push(url);
        if (url.endsWith('/v1/satellite/meta')) return new Promise<Response>(resolve => { resolveColdMeta = resolve; });
        return Promise.resolve(tileResponse());
      });
      const coldDone1 = snowglobeTiles.loadSnowglobeSatellite(terrain, 'q1', '2026-01-20T12:00:00Z', true, new AbortController().signal, vi.fn(), coldTiles);
      const coldDone2 = snowglobeTiles.loadSnowglobeSatellite(terrain, 'q1', '2026-01-20T12:00:00Z', true, new AbortController().signal, vi.fn(), coldTiles);
      await flushMicrotasks();
      expect(coldUrls.filter(u => u.endsWith('/v1/satellite/meta'))).toHaveLength(1);
      expect(coldUrls.filter(u => !u.endsWith('/v1/satellite/meta'))).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(40);
      resolveColdMeta(metaResponse(seasonalFixture(14)));
      await Promise.all([coldDone1, coldDone2]);
      expect(coldUrls.filter(u => u.endsWith('/v1/satellite/meta'))).toHaveLength(1);
      expect(coldUrls.filter(u => u.startsWith('https://sg-cold-shared.example/v1/satellite/q1/')).length).toBeGreaterThan(0);
      expect(vi.getTimerCount()).toBe(0);

      // 4. Stalled metadata cannot delay first tile past 450 ms; late metadata refreshes visible credits.
      const stallTiles = 'https://sg-stall.example/v1/satellite/{mode}/{z}/{x}/{y}';
      const stallUrls: string[] = [];
      let resolveStallMeta!: (res: Response) => void;
      vi.spyOn(globalThis, 'fetch').mockImplementation(input => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        stallUrls.push(url);
        if (url.endsWith('/v1/satellite/meta')) return new Promise<Response>(resolve => { resolveStallMeta = resolve; });
        return Promise.resolve(tileResponse());
      });
      const stallCredits: Array<readonly string[]> = [];
      const stallAc = new AbortController();
      const stallDone = snowglobeTiles.loadSnowglobeSatellite(
        terrain, 'q1', '2026-01-20T12:00:00Z', true, stallAc.signal,
        (_canvas, credits) => { stallCredits.push(credits); },
        stallTiles
      );
      await vi.advanceTimersByTimeAsync(449);
      expect(stallUrls.filter(u => !u.endsWith('/v1/satellite/meta'))).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      await stallDone;
      expect(stallUrls.filter(u => u.startsWith('https://sg-stall.example/v1/satellite/q1/')).length).toBeGreaterThan(0);
      expect(stallCredits).toEqual([['Satellite imagery']]);

      resolveStallMeta(metaResponse(seasonalFixture(14)));
      await flushMicrotasks();
      expect(stallCredits).toEqual([['Satellite imagery'], ['Copernicus Sentinel', 'Global Base']]);

      // 5. Abort before resolution produces zero tile fetches, zero canvas updates, and releases timer/abort listener.
      const abortTiles = 'https://sg-abort.example/v1/satellite/{mode}/{z}/{x}/{y}';
      const abortUrls: string[] = [];
      let resolveAbortMeta!: (res: Response) => void;
      vi.spyOn(globalThis, 'fetch').mockImplementation(input => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        abortUrls.push(url);
        if (url.endsWith('/v1/satellite/meta')) return new Promise<Response>(resolve => { resolveAbortMeta = resolve; });
        return Promise.resolve(tileResponse());
      });
      const abortAc = new AbortController();
      const removeListenerSpy = vi.spyOn(abortAc.signal, 'removeEventListener');
      const abortOnUpdate = vi.fn();
      const abortDone = snowglobeTiles.loadSnowglobeSatellite(
        terrain, 'q1', '2026-01-20T12:00:00Z', true, abortAc.signal, abortOnUpdate, abortTiles
      );
      await vi.advanceTimersByTimeAsync(100);
      abortAc.abort();
      await abortDone;
      expect(vi.getTimerCount()).toBe(0);
      expect(removeListenerSpy).toHaveBeenCalledWith('abort', expect.any(Function));
      await vi.advanceTimersByTimeAsync(500);
      resolveAbortMeta(metaResponse(seasonalFixture(14)));
      await flushMicrotasks();
      expect(abortUrls.filter(u => !u.endsWith('/v1/satellite/meta'))).toHaveLength(0);
      expect(abortOnUpdate).not.toHaveBeenCalled();

      // 6. Retry after metadata failure: 503 settles promptly without waiting 450 ms, next call retries and succeeds.
      const retryTiles = 'https://sg-retry.example/v1/satellite/{mode}/{z}/{x}/{y}';
      let retryMetaAttempts = 0;
      const retryUrls: string[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        retryUrls.push(url);
        if (url.endsWith('/v1/satellite/meta')) {
          retryMetaAttempts++;
          if (retryMetaAttempts === 1) return new Response('unavailable', { status: 503 });
          return metaResponse(seasonalFixture(11));
        }
        return tileResponse();
      });
      const retryCredits1: Array<readonly string[]> = [];
      const retryDone1 = snowglobeTiles.loadSnowglobeSatellite(
        terrain, 'q1', '2026-01-20T12:00:00Z', true, new AbortController().signal,
        (_canvas, credits) => { retryCredits1.push(credits); },
        retryTiles
      );
      await flushMicrotasks();
      await retryDone1;
      expect(retryMetaAttempts).toBe(1);
      expect(retryCredits1).toEqual([['Satellite imagery']]);
      expect(vi.getTimerCount()).toBe(0);

      // Second call retries metadata, succeeds with seasonalMaxZoom=11, and caps desktop Wi-Fi zoom at z11 (<= 16 tiles/pass).
      retryUrls.length = 0;
      const retryCredits2: Array<readonly string[]> = [];
      await snowglobeTiles.loadSnowglobeSatellite(
        terrain, 'q1', '2026-01-20T12:00:00Z', false, new AbortController().signal,
        (_canvas, credits) => { retryCredits2.push(credits); },
        retryTiles
      );
      expect(retryMetaAttempts).toBe(2);
      const seasonalTileUrls = retryUrls.filter(u => !u.endsWith('/v1/satellite/meta'));
      expect(seasonalTileUrls.length).toBeGreaterThan(0);
      expect(seasonalTileUrls.length).toBeLessThanOrEqual(16);
      expect(seasonalTileUrls.every(u => /\/v1\/satellite\/q1\/11\//.test(u))).toBe(true);
      expect(retryCredits2).toEqual([['Copernicus Sentinel', 'Global Base']]);

      // 7. Offline, Save-Data, and pre-aborted signals skip all metadata and tile requests.
      const gatedTiles = 'https://sg-gated.example/v1/satellite/{mode}/{z}/{x}/{y}';
      const gatedFetch = vi.spyOn(globalThis, 'fetch');
      gatedFetch.mockClear();
      const gatedUpdate = vi.fn();
      const preAborted = new AbortController();
      preAborted.abort();
      await snowglobeTiles.loadSnowglobeSatellite(terrain, 'q1', '2026-01-20T12:00:00Z', false, preAborted.signal, gatedUpdate, gatedTiles);
      window.dispatchEvent(new Event('offline'));
      await snowglobeTiles.loadSnowglobeSatellite(terrain, 'q1', '2026-01-20T12:00:00Z', false, new AbortController().signal, gatedUpdate, gatedTiles);
      window.dispatchEvent(new Event('online'));
      vi.stubGlobal('navigator', { connection: { type: 'wifi', effectiveType: '4g', saveData: true } });
      await snowglobeTiles.loadSnowglobeSatellite(terrain, 'q1', '2026-01-20T12:00:00Z', false, new AbortController().signal, gatedUpdate, gatedTiles);
      expect(gatedFetch).not.toHaveBeenCalled();
      expect(gatedUpdate).not.toHaveBeenCalled();

      // 8. Aborting after the 450 ms stall fallback suppresses late metadata credit updates.
      vi.stubGlobal('navigator', { connection: { type: 'wifi', effectiveType: '4g', saveData: false } });
      const lateAbortTiles = 'https://sg-late-abort.example/v1/satellite/{mode}/{z}/{x}/{y}';
      let resolveLateAbortMeta!: (res: Response) => void;
      vi.spyOn(globalThis, 'fetch').mockImplementation(input => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/v1/satellite/meta')) return new Promise<Response>(resolve => { resolveLateAbortMeta = resolve; });
        return Promise.resolve(tileResponse());
      });
      const lateAbortAc = new AbortController();
      const lateAbortCredits: Array<readonly string[]> = [];
      const lateAbortDone = snowglobeTiles.loadSnowglobeSatellite(
        terrain, 'q1', '2026-01-20T12:00:00Z', true, lateAbortAc.signal,
        (_canvas, credits) => { lateAbortCredits.push(credits); },
        lateAbortTiles
      );
      await vi.advanceTimersByTimeAsync(450);
      await lateAbortDone;
      expect(lateAbortCredits).toEqual([['Satellite imagery']]);
      lateAbortAc.abort();
      resolveLateAbortMeta(metaResponse(seasonalFixture(14)));
      await flushMicrotasks();
      expect(lateAbortCredits).toEqual([['Satellite imagery']]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('builds the 3D scene once per cached hour, at most twice per new hour, skips cloud volume on <100 ms scrub, and shows clouds offline and after failed loads', async () => {
    await import('./snowglobe-view');
    vi.useFakeTimers();
    try {
      const texImage3DSpy = vi.fn();
      let lastHasClouds = -1;
      const uniform1fSpy = vi.fn((loc: { name?: string } | null, val: number) => {
        if (loc?.name === 'uHasClouds') lastHasClouds = val;
      });
      const fakeGl = new Proxy({}, {
        get: (_target, prop) => {
          if (prop === 'texImage3D') return texImage3DSpy;
          if (prop === 'getUniformLocation') return (_prog: unknown, name: string) => ({ name });
          if (prop === 'uniform1f') return uniform1fSpy;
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
      vi.spyOn(snowglobeTiles, 'loadSnowglobeTerrain').mockResolvedValue(makeSyntheticTerrain());

      const rafQueue: FrameRequestCallback[] = [];
      vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(cb => { rafQueue.push(cb); return rafQueue.length; });
      vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
      let rafNow = 100;
      const flushRaf = () => {
        rafNow += 16;
        for (const cb of rafQueue.splice(0)) cb(rafNow);
      };

      const sceneBuildSpy = vi.spyOn(snowglobeScene, 'buildSnowglobeSceneGeometry');

      const base = fixtureBuild();
      const startMs = Date.UTC(2026, 11, 22, 18, 0, 0);
      const frames = [0, 1, 2, 3].map(h => {
        const iso = new Date(startMs + h * 3_600_000).toISOString();
        return { id: `f0${h}`, validTime: iso, intervalStart: iso, intervalEnd: iso };
      });
      const build = {
        ...base,
        manifest: {
          ...base.manifest,
          frames,
          layers: ['usable-lift-msl', 'thermal-velocity', 'surface-lcl-msl', 'cloud-cover-low', 'wind-10m-u', 'wind-10m-v', 'sfc-temp-c'] as never
        }
      };
      const cell = (value: number, support = 0) => ({
        value,
        status: 'valid' as const,
        support,
        interpolated: false,
        surfaceId: 's0'
      });
      const makeSeriesFrame = (fr: (typeof frames)[number]) => ({
        id: fr.id,
        validTime: fr.validTime,
        intervalStart: fr.intervalStart,
        intervalEnd: fr.intervalEnd,
        layers: {
          'usable-lift-msl': cell(2100, CLOUD_SUPPORT_MASK),
          'thermal-velocity': cell(2.2, CLOUD_SUPPORT_MASK),
          'surface-lcl-msl': cell(2050, CLOUD_SUPPORT_MASK),
          'cloud-cover-low': cell(45),
          'wind-10m-u': cell(3.5),
          'wind-10m-v': cell(1.2),
          'sfc-temp-c': cell(14)
        },
        profile: {
          status: 'valid' as const,
          modelTerrainM: 880,
          surfacePressureHpa: 912,
          levels: [
            { pressureHpa: 900, heightM: 940, temperatureC: 12, dewPointC: 6, uWindMps: 3.5, vWindMps: 1.2, omegaPaS: 0 },
            { pressureHpa: 800, heightM: 1950, temperatureC: 5, dewPointC: 2, uWindMps: 5.0, vWindMps: 2.0, omegaPaS: 0 }
          ]
        }
      });
      const pointSeriesData = {
        buildId: build.manifest.buildId,
        lat: 47.503,
        lon: -121.983,
        frames: frames.map(makeSeriesFrame)
      };

      let failSamples = false;
      const samples = vi.fn().mockImplementation(async (_b, req: { frames: string[]; points: unknown[] }) => {
        if (failSamples) throw new Error('network error');
        return {
          points: req.points.map((_, index) => ({
            index,
            sample: {
              frames: [{
                id: req.frames[0]!,
                layers: {
                  'usable-lift-msl': cell(2100, CLOUD_SUPPORT_MASK),
                  'thermal-velocity': cell(2.2, CLOUD_SUPPORT_MASK),
                  'surface-lcl-msl': cell(2050, CLOUD_SUPPORT_MASK),
                  'cloud-cover-low': cell(45),
                  'wind-10m-u': cell(3.5),
                  'wind-10m-v': cell(1.2),
                  'sfc-temp-c': cell(14)
                }
              }]
            }
          }))
        };
      });
      const profile = vi.fn().mockResolvedValue({ frames: [] });

      window.history.replaceState(null, '', '/?lat=47.503&lon=-121.983&z=12');
      const store = createPreviewStore(createStartup('', null, false).initial);
      store.writer.forecast({ build, selectedFrame: 'f00', timeZone: 'America/Los_Angeles' });
      store.writer.point({
        open: true,
        at: { lat: 47.503, lon: -121.983 },
        location: 'Tiger Mountain',
        elevationM: 880,
        validMs: startMs,
        series: pointSeriesData as never,
        seriesBuild: build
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
        pointElsewhere: () => null,
        closePoint: vi.fn(),
        toggleSaved: vi.fn(),
        retryPacks: vi.fn(),
        pointAction: vi.fn(),
        revealPoint: vi.fn()
      } as unknown as PreviewCommands;

      const stepTo = async (frameIndex: number) => {
        const fr = frames[frameIndex]!;
        await act(async () => {
          store.writer.forecast({ selectedFrame: fr.id });
          store.writer.point({ validMs: Date.parse(fr.validTime) });
          await vi.advanceTimersByTimeAsync(0);
        });
      };

      snowglobeOpen.value = true;
      await act(async () => {
        render(
          <App
            store={store}
            commands={commands}
            services={{ api: { samples, profile } as never, mapSource: { baseUrl: 'http://localhost:8787', request: vi.fn() } as never }}
          />,
          host
        );
      });
      for (let i = 0; i < 6; i++) {
        await act(async () => { await vi.advanceTimersByTimeAsync(5); });
      }
      flushRaf();
      expect(samples).toHaveBeenCalled();

      // 1. Step to a new hour (f01): at most 2 scene builds (preview and full frame).
      sceneBuildSpy.mockClear();
      texImage3DSpy.mockClear();
      await stepTo(1);
      flushRaf();
      expect(sceneBuildSpy).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(110); });
      flushRaf();
      expect(sceneBuildSpy.mock.calls.length).toBeLessThanOrEqual(2);
      expect(texImage3DSpy).toHaveBeenCalled();
      expect(lastHasClouds).toBe(1);

      // 2. Step back to cached hour (f00): exactly 1 scene build.
      sceneBuildSpy.mockClear();
      await stepTo(0);
      flushRaf();
      expect(sceneBuildSpy).toHaveBeenCalledTimes(1);

      // 3. Step to a new hour (f02) and leave within 100 ms: 0 cloud volume builds/uploads.
      texImage3DSpy.mockClear();
      samples.mockClear();
      await stepTo(2);
      flushRaf();
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      expect(texImage3DSpy).not.toHaveBeenCalled();
      await stepTo(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      expect(samples).not.toHaveBeenCalled();

      // 4. Failed load on new hour (f03): preview builds its cloud volume at 100 ms and keeps showing clouds.
      failSamples = true;
      texImage3DSpy.mockClear();
      lastHasClouds = -1;
      await stepTo(3);
      flushRaf();
      await act(async () => { await vi.advanceTimersByTimeAsync(120); });
      flushRaf();
      expect(texImage3DSpy).toHaveBeenCalled();
      expect(lastHasClouds).toBe(1);

      // 5. Offline on uncached hour (f02): preview builds and shows clouds immediately without waiting 100 ms.
      failSamples = false;
      await act(async () => {
        window.dispatchEvent(new Event('offline'));
      });
      texImage3DSpy.mockClear();
      lastHasClouds = -1;
      await stepTo(2);
      flushRaf();
      expect(texImage3DSpy).toHaveBeenCalledTimes(1);
      expect(lastHasClouds).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
