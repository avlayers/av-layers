// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtureBuild } from '~tests/forecast-fixture';
import { createDismissStack } from '../../app/dismiss-stack';
import type { PreviewCommands } from '../../app/preview-commands';
import { installShortcuts } from '../../app/shortcuts';
import {
  parseSnowglobeSearch,
  resetSnowglobeState,
  setSnowglobeLiveUrlConfig,
  snowglobe3D,
  snowglobeGlide,
  snowglobeOpen,
  withoutSnowglobeSearch,
  withSnowglobeUrl
} from '../../app/snowglobe-state';
import { createStartup } from '../../app/startup';
import { App } from '../../shell/app';
import { createPreviewStore } from '../../stores/app-store';
import { GlidePanel } from '../glide/glide-panel';
import {
  buildSnowglobeFrameData,
  CLOUD_VOL_XZ,
  CLOUD_VOL_Y,
  loadSnowglobeDayFrames,
  resolveDaylightFrames,
  sunDirectionWorld
} from './snowglobe-data';
import { SnowglobeRenderer } from './snowglobe-gl';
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
    window.history.replaceState(null, '', '/');
    resetSnowglobeState();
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
    const wanaka = { lat: -44.67, lon: 169.19 };
    const middayUtcMs = Date.UTC(2026, 11, 22, 1, 0, 0);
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
    for (let iz = 16; iz < CLOUD_VOL_XZ - 16; iz++) {
      for (let ix = 16; ix < CLOUD_VOL_XZ - 16; ix++) {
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
  });

  it('re-emits the priority frame with vertical wind levels when /profile resolves after 320 ms', async () => {
    const terrain = makeSyntheticTerrain();
    const base = fixtureBuild();
    const build = {
      ...base,
      manifest: {
        ...base.manifest,
        layers: ['usable-lift-msl', 'thermal-velocity', 'surface-lcl-msl', 'cloud-cover-low', 'wind-10m-u', 'wind-10m-v'] as never,
        surfaces: [
          {
            ...base.manifest.surfaces[0]!,
            kind: 'native' as const,
            layers: ['usable-lift-msl'] as never,
            profiles: {} as never
          }
        ]
      }
    };
    const frameId = build.manifest.frames[0]!.id;
    const validMs = Date.parse(build.manifest.frames[0]!.validTime);

    let resolveProfile!: (val: unknown) => void;
    const slowProfile = new Promise(resolve => { resolveProfile = resolve; });
    const cell = (value: number, support = 0) => ({
      value,
      status: 'valid' as const,
      support,
      interpolated: false,
      surfaceId: 's0'
    });
    const samples = vi.fn().mockImplementation(async (_build, req: { points: unknown[] }) => ({
      points: req.points.map((_, index) => ({
        index,
        sample: {
          frames: [
            {
              id: frameId,
              layers: {
                'usable-lift-msl': cell(1950, 32),
                'thermal-velocity': cell(2.0, 32),
                'surface-lcl-msl': cell(2050),
                'wind-10m-u': cell(3.0),
                'wind-10m-v': cell(1.0),
                'cloud-cover-low': cell(25)
              }
            }
          ]
        }
      }))
    }));
    const profile = vi.fn().mockReturnValue(slowProfile);

    const emitted: Array<{ levelsCount: number; spatialReady: boolean }> = [];
    const ac = new AbortController();
    const runPromise = loadSnowglobeDayFrames({
      api: { samples, profile } as never,
      build,
      terrain,
      daylight: [{ id: frameId, validMs }],
      priorityFrameId: frameId,
      signal: ac.signal,
      onFrame: frame => {
        emitted.push({ levelsCount: frame.levels.length, spatialReady: frame.spatialReady });
      }
    });

    await vi.waitFor(() => {
      expect(emitted.length).toBe(1);
    }, { timeout: 1500 });
    expect(emitted[0]).toEqual({ levelsCount: 0, spatialReady: true });

    resolveProfile({
      frames: [
        {
          id: frameId,
          profile: {
            status: 'valid',
            modelTerrainM: 800,
            surfacePressureHpa: 920,
            levels: [
              { pressureHpa: 900, heightM: 920, temperatureC: 12, dewPointC: 6, uWindMps: 3.1, vWindMps: 0.8, omegaPaS: 0 },
              { pressureHpa: 820, heightM: 1650, temperatureC: 7, dewPointC: 2, uWindMps: 5.4, vWindMps: 2.2, omegaPaS: -0.5 }
            ]
          }
        }
      ]
    });
    await runPromise;

    await vi.waitFor(() => {
      expect(emitted.length).toBe(2);
    });
    expect(emitted[1]).toEqual({ levelsCount: 2, spatialReady: true });
  });

  it('renders the 3D view button next to Share in GlidePanel and promotes latest snapshot on open', async () => {
    const on3D = vi.fn(() => { snowglobe3D?.(); });
    const onShare = vi.fn();
    await act(async () => {
      render(
        <GlidePanel
          at={{ name: 'Tiger Mountain', lat: 47.503, lon: -121.983 }}
          settings={{ ratio: 8.5, speedKmh: 36, extraM: 10, extraSinkMs: 0.5 }}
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
    const setRatio = vi.fn();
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
});
