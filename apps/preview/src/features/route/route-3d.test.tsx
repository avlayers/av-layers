// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PointFrame, PointSeries } from '@av/client';
import type { Route3DCallbacks, Route3DController, Route3DData, Route3DViewState } from '@av/route3d/contract';
import { closeSnowglobe, resetSnowglobeState, snowglobe3D, snowglobeGlide, snowglobeRoute } from '../../app/snowglobe-state';
import { createPreviewStore } from '../../stores/app-store';
import { createStartup } from '../../app/startup';
import { dismissMenuOn } from '@av/route3d/console';
import { tilesAround } from '../airspace/airspace-query';
import { buildV1Point3DData } from './route-3d-point';
import { Route3DV1View } from './route-3d-view';

const controls = { selectFrameId() {}, openSite() {}, hint() {} };

const mockViewer = {
  lastCallbacks: null as Route3DCallbacks | null,
  lastData: null as Route3DData | null,
  statePatches: [] as Partial<Route3DViewState>[],
  jumps: [] as unknown[],
  disposed: false,
  failNext: false,
  draws: true
};

vi.mock('@av/route3d', () => ({
  createRoute3DViewer(_host: HTMLElement, callbacks: Route3DCallbacks): Route3DController {
    mockViewer.lastCallbacks = callbacks;
    mockViewer.disposed = false;
    let playing = false;
    const works3d = !mockViewer.failNext;
    if (!works3d) callbacks.onError?.('3D not supported on this device');
    return {
      works3d,
      updateData(next: Route3DData) {
        mockViewer.lastData = next;
        if (mockViewer.draws) queueMicrotask(() => callbacks.onDrawn?.());
      },
      setState(patch: Partial<Route3DViewState>) {
        mockViewer.statePatches.push(patch);
        if (patch.playing !== undefined && patch.playing !== playing) {
          playing = patch.playing;
          callbacks.onPlayingChange?.(playing);
        }
      },
      jumpTo(target) {
        mockViewer.jumps.push(target);
      },
      focusPilot() {
        mockViewer.statePatches.push({ cameraMode: 'chase' });
      },
      resetNorth() {},
      zoomBy() {},
      stepCamera() {},
      resize() {},
      dispose() {
        mockViewer.disposed = true;
      }
    };
  }
}));

vi.mock('../airspace/airspace-query', () => ({
  metresPerTileUnit: () => 1,
  tilesAround: vi.fn(async () => [])
}));

function makePointFrame(id: string, validTime: string, u10: number, v10: number, uAloft: number, vAloft: number): PointFrame {
  return {
    id,
    validTime,
    layers: {
      'usable-lift-msl': { value: 2400, status: 'valid', unit: 'm' },
      'thermal-top-msl': { value: 2550, status: 'valid', unit: 'm' },
      'surface-lcl-msl': { value: 2900, status: 'valid', unit: 'm' },
      'thermal-velocity': { value: 2.2, status: 'valid', unit: 'm/s' },
      'wind-10m-u': { value: u10, status: 'valid', unit: 'm/s' },
      'wind-10m-v': { value: v10, status: 'valid', unit: 'm/s' },
      'cloud-cover-low': { value: 25, status: 'valid', unit: '%' },
      'cloud-cover-total': { value: 35, status: 'valid', unit: '%' }
    },
    profile: {
      status: 'valid',
      modelTerrainM: 800,
      levels: [
        { pressureHpa: 900, heightM: 1000, temperatureC: 14, dewPointC: 5, uWindMps: u10, vWindMps: v10, omegaPaS: 0 },
        { pressureHpa: 750, heightM: 2500, temperatureC: 2, dewPointC: -4, uWindMps: uAloft, vWindMps: vAloft, omegaPaS: 0 }
      ]
    }
  } as unknown as PointFrame;
}

describe('V1 shared @av/route3d view & adapter', () => {
  let host: HTMLDivElement;

  beforeEach(() => {
    resetSnowglobeState();
    window.dispatchEvent(new Event('online'));
    mockViewer.lastCallbacks = null;
    mockViewer.lastData = null;
    mockViewer.statePatches = [];
    mockViewer.jumps = [];
    mockViewer.disposed = false;
    mockViewer.failNext = false;
    mockViewer.draws = true;
    mockViewer.statePatches = [];
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    render(null, host);
    host.remove();
    resetSnowglobeState();
    window.dispatchEvent(new Event('online'));
  });

  it('pauses point playback on a manual clock change and ignores the old tick', async () => {
    const store = createPreviewStore(createStartup('', null, false).initial);
    const frames = [10, 11, 12, 13].map((hour, i) => makePointFrame(`f${i}`, `2026-07-01T${hour}:00:00Z`, hour, 0, 12, 0));
    store.writer.point({ at: { lat: 46, lon: 8 }, series: { layers: [], frames }, elevationM: 1500 });
    const select = (selectedFrame: string) => store.writer.forecast({ selectedFrame });
    select('f0');
    const selectFrameId = vi.fn(select);
    render(<Route3DV1View view={store.view} commands={{ ...controls, selectFrameId }} onClose={() => {}} />, host);
    await vi.waitFor(() => expect(host.querySelector('.r3d-play')).not.toBeNull());
    const viewer = mockViewer.lastCallbacks!;
    const click = (selector: string) => act(() => host.querySelector<HTMLButtonElement>(selector)!.click());
    click('.r3d-play');
    act(() => viewer.onMetresChange!(100, 0));
    expect(store.view.forecast.peek().selectedFrame).toBe('f1');
    expect(mockViewer.statePatches.filter(p => p.playing !== undefined).at(-1)?.playing).toBe(true);
    act(() => select('f3'));
    expect(mockViewer.statePatches.filter(p => p.playing !== undefined).at(-1)).toMatchObject({ playing: false, metres: 300 });
    act(() => viewer.onMetresChange!(200, 0));
    expect(store.view.forecast.peek().selectedFrame).toBe('f3');
    expect(selectFrameId).toHaveBeenCalledTimes(1);
    if (!host.querySelector('.r3d-hour')) click('.r3d-fold');
    click('[data-act="relief-anchor:hr-f0"]');
    expect(store.view.forecast.peek().selectedFrame).toBe('f0');
    expect(selectFrameId).toHaveBeenLastCalledWith('f0', 'replace');
    click('.r3d-play');
    act(() => viewer.onMetresChange!(200, 0));
    expect(selectFrameId).toHaveBeenLastCalledWith('f2', 'none');
    click('.r3d-play');
    expect(selectFrameId).toHaveBeenLastCalledWith('f2', 'replace');
  });

  it('waits for the selected frame and never labels a mesh fallback as terrain', () => {
    const earlier = makePointFrame('f1', '2026-07-01T11:00:00Z', 2, 0, 12, 0);
    const noon = makePointFrame('f2', '2026-07-01T12:00:00Z', 6, 0, 12, 0);
    const point = {
      at: { lat: 46, lon: 8 }, name: 'Pin', elevationM: null, series: { layers: [], frames: [earlier] }, build: null,
      selectedFrameId: 'f2', validMs: Date.parse(noon.validTime), timeZone: 'UTC', units: 'metric', reference: 'agl', basemap: 'satellite',
      isOnline: true, imagery: null, liftOn: true, airspaceOn: false, glide: null, landmarks: [], airspace: []
    } as const;
    const waiting = buildV1Point3DData({ ...point, isLoading: true });
    expect(waiting.data.lacks).toBe('Loading forecast');
    expect(waiting.data.samples).toMatchObject([{ timeMs: point.validMs, windU: null, verdict: 'unknown' }]);
    expect(waiting.hours).toEqual([]);
    expect(buildV1Point3DData({ ...point, selectedFrameId: 'f1' }).data.lacks).toBe('No forecast');
    const ready = { ...point, series: { layers: [], frames: [earlier, noon] } };
    const { data, selectedMetres } = buildV1Point3DData(ready);
    expect(selectedMetres).toBe(100);
    expect(data.samples[1]).toMatchObject({ windU: expect.closeTo(6), topM: null, verdict: 'unknown' });
    expect(data.anchors[0]?.sub).toBe('');
    expect(data.turnpoints[0]?.distLabel).toBe('');
    const sea = buildV1Point3DData({ ...ready, elevationM: 0, selectedFrameId: null });
    expect(sea.selectedMetres).toBe(100);
    expect(sea.data.turnpoints[0]?.distLabel).toContain('0');
    expect(sea.data.samples[1]?.topM).toBe(2400);
  });

  it('extracts multi-altitude windAtAlt, forecast cloud bands, and offline lacks in buildV1Point3DData', () => {
    const f1 = makePointFrame('f1', '2026-07-01T00:00:00Z', 2, 0, 12, 0);
    const f2 = makePointFrame('f2', '2026-07-01T02:00:00Z', 3, 1, 14, 2);
    const series: PointSeries = { layers: [], frames: [f1, f2] };

    const built = buildV1Point3DData({
      at: { lat: -44.827, lon: 168.832 },
      name: 'Coronet Peak',
      elevationM: 800,
      series,
      build: null,
      selectedFrameId: 'f2',
      validMs: Date.parse('2026-07-01T02:00:00Z'),
      timeZone: 'Pacific/Auckland',
      units: 'metric',
      reference: 'msl',
      basemap: 'satellite',
      isOnline: false,
      imagery: null,
      liftOn: true,
      airspaceOn: false,
      glide: null,
      landmarks: [],
      airspace: []
    });

    expect(built.hours).toHaveLength(2);
    expect(built.selectedMetres).toBe(100);
    expect(built.data.lacks).toBe('Offline');
    const s0 = built.data.samples[0]!;
    expect(s0.cloudLow).toBeCloseTo(0.25);
    expect(s0.cloudMid).toBeNull();
    expect(s0.cape).toBeNull();
    expect(s0.windAtAlt).toBeTypeOf('function');
    expect(s0.windAtAlt!(2500)?.[0]).toBeGreaterThan(10);
  });

  it('keeps a selected hour after dark, reads calm air without lift apart from a hazard, and pairs the card wind with its gust', () => {
    const day = makePointFrame('day', '2026-07-01T11:00:00Z', 3, 4, 14, 2), night = makePointFrame('night', '2026-07-01T23:00:00Z', 3, 4, 14, 2);
    for (const { layers } of [day, night]) {
      Object.assign(layers, { 'usable-lift-msl': { value: null, status: 'no-usable-lift' }, 'wind-gust-10m': { value: 4, status: 'valid', unit: 'm/s' } });
    }
    const built = buildV1Point3DData({
      at: { lat: 46, lon: 8 }, name: '', elevationM: 900, series: { layers: [], frames: [day, night] }, build: null,
      selectedFrameId: 'night', validMs: null, timeZone: 'UTC', units: 'metric', reference: 'msl', basemap: 'satellite',
      isOnline: true, imagery: null, liftOn: true, airspaceOn: false, glide: null, landmarks: [], airspace: []
    });
    expect(built.hours.map(h => h.frameId)).toEqual(['day', 'night']);
    expect(built.selectedMetres).toBe(100);
    expect(built.data.samples[0]).toMatchObject({ windU: expect.closeTo(3), windV: expect.closeTo(4), gustMps: expect.closeTo(5) });
    expect(built.data.samples[0]!.verdict).not.toBe('no');
  });

  it('marks a hazard between stations and a forcing model warning, and reads the ground under each station', async () => {
    const store = createPreviewStore(createStartup('', null, false).initial), at = Date.parse('2026-07-01T11:00:00Z');
    const value = { covered: true, hazard: null, advisories: [], climbMps: 2, liftMslM: 2500, cloudCoverPercent: 10, lowCloudPercent: 0 };
    const atM = [0, 10_000, 20_000];
    snowglobeRoute.value = {
      points: [{ lat: 46, lon: 8 }, { lat: 46.18, lon: 8 }],
      speedMps: 10,
      startMs: at,
      profile: {
        samples: atM.map(m => ({ lat: 46 + m / 111_320, lon: 8, atM: m, etaMs: at + m * 100 })),
        values: atM.map(() => value),
        hazardSpans: [{ startM: 6000, endM: 7000, hazard: 'wind-gust' }],
        parent: [{ state: 'clear' }, { state: 'clear' }, { state: 'warning', assessment: { limit: 'storm' } }],
        speedSpans: [{ startM: 0, endM: 12_000, speedMps: 7 }, { startM: 12_000, endM: 20_000, speedMps: 13 }],
        cumulative: [0, 20_000],
        legSpeedMps: [10],
        speedMps: 10,
        startMs: at,
        unforecastM: 0,
        groundAt: [0, 5000, 10_000, 15_000, 20_000],
        turnpointGround: [500, 900],
        ground: Float32Array.of(500, 600, 700, 800, 900),
        groundMid: Float32Array.of(500, 600, 700, 800, 900)
      } as never
    };
    render(<Route3DV1View view={store.view} onClose={vi.fn()} />, host);
    await vi.waitFor(() => expect(mockViewer.lastData?.mode).toBe('route'));
    expect(mockViewer.lastData!.samples).toMatchObject([
      { groundM: 500, speedMps: 7 },
      { groundM: 700, speedMps: 7, verdict: 'no', reason: 'wind-gust' },
      { groundM: 900, speedMps: 13, verdict: 'no', reason: 'storm' }
    ]);
    expect(mockViewer.lastData!.samples[0]!.verdict).not.toBe('no');
  });

  it('opens Glide with its own day, its reach over the right ground, and its launch height', () => {
    const at = { lat: 46.71, lon: 7.77 };
    const pen = { putImageData: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(pen as never);
    const image = { width: 4, height: 4 } as ImageData;
    const series: PointSeries = { layers: [], frames: [makePointFrame('f1', '2026-07-01T10:00:00Z', 2, 0, 12, 0)] };
    const hit = { flight: { path: [{ xy: [7.77, 46.71], altitude: 1400, ground: 1350, distance: 0 }] } };
    const corners = [[7.6, 46.8], [7.9, 46.8], [7.9, 46.6], [7.6, 46.6]];
    snowglobe3D!([at, 1350, hit, () => true, () => {}, { image, corners }, series] as never);
    snowglobe3D!(null);
    const glide = snowglobeGlide.peek();
    closeSnowglobe();
    const { data, hours } = buildV1Point3DData({
      at, name: 'Launch', elevationM: 900, series: glide!.series ?? null, build: null, selectedFrameId: 'f1', validMs: null, timeZone: 'Europe/Zurich',
      units: 'metric', reference: 'msl', basemap: 'satellite', isOnline: true, imagery: null, liftOn: true, airspaceOn: false, glide, landmarks: [], airspace: []
    });
    expect(hours).toHaveLength(1);
    expect(data.samples[0]!.groundM).toBe(1350);
    expect(data.glidePath).toEqual([{ lat: 46.71, lon: 7.77, altM: 1400, groundM: 1350 }]);
    expect(data.groundOverlay!.bounds).toEqual([7.6, 46.6, 7.9, 46.8]);
    expect(pen.putImageData).toHaveBeenCalledWith(image, 0, 0);
  });

  it('shows loading and missing airspace alongside the forecast gap and ignores late results', async () => {
    const { initial } = createStartup('', null, false);
    const store = createPreviewStore({ ...initial, intent: { ...initial.intent, airspaceVisible: true } });
    let finish!: () => void;
    const previous = new Promise<[]>(resolve => { finish = () => resolve([]); });
    vi.mocked(tilesAround).mockClear().mockReturnValueOnce(previous).mockRejectedValueOnce(new Error('offline'));
    render(<Route3DV1View view={store.view} onClose={() => {}} />, host);
    const gap = () => host.querySelector('.v1-r3d-lack')?.textContent;
    await vi.waitFor(() => expect(gap()).toContain('Loading airspace'));
    await vi.waitFor(() => expect(tilesAround).toHaveBeenCalled());
    act(() => store.writer.point({ at: { lat: 48, lon: 9 } }));
    await vi.waitFor(() => expect(gap()).toContain('No airspace data'));
    expect(gap()).toContain('No forecast');
    act(() => mockViewer.lastCallbacks!.onGround!('absent'));
    expect(gap()).toBe('No terrain data · No forecast · No airspace data');
    act(() => mockViewer.lastCallbacks!.onGround!('ready'));
    expect(gap()).toBe('No forecast · No airspace data');
    await act(async () => { finish(); await previous; });
    expect(gap()).toContain('No airspace data');
    act(() => store.writer.point({ at: { lat: 49, lon: 9 } }));
    await vi.waitFor(() => expect(gap()).not.toContain('airspace'));
  });

  it('focuses Close, keeps the visible point clock interactive and restores covered controls on exit', async () => {
    const store = createPreviewStore(createStartup('', null, false).initial);
    const page = (show: boolean) => (
      <>
        <button id="forecast-here" />
        <div id="map" />
        <div id="topbar" inert />
        <div id="toasts"><button>Update</button></div>
        {show && <Route3DV1View view={store.view} onClose={() => {}} />}
        <div id="map-controls">
          <div class="sh-float" />
          <div id="map-dock"><button id="layers" /><footer id="clock-foot" /></div>
        </div>
      </>
    );
    const node = (selector: string) => host.querySelector<HTMLElement>(selector)!;
    render(page(false), host);
    vi.spyOn(node('#clock-foot'), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 75));
    node('#forecast-here').focus();
    render(page(true), host);
    await vi.waitFor(() => expect(node('#layers').inert).toBe(true));
    expect(document.activeElement).toBe(node('.v1-r3d-close'));
    expect(node('#forecast-here').inert).toBe(true);
    expect(node('#map').inert).toBe(true);
    expect(node('#toasts').inert).toBe(true);
    expect(node('#map-controls').inert).toBeFalsy();
    expect(node('#clock-foot').inert).toBeFalsy();
    render(page(false), host);
    expect(node('#forecast-here').inert).toBe(false);
    expect(node('#layers').inert).toBe(false);
    expect(node('#toasts').inert).toBe(false);
    expect(node('#topbar').inert).toBe(true);
  });

  it('keeps a forecast gap while the ground recovers', async () => {
    const store = createPreviewStore(createStartup('', null, false).initial);
    render(<Route3DV1View view={store.view} onClose={() => {}} />, host);
    await vi.waitFor(() => expect(host.querySelector('.r3d-console')).not.toBeNull());
    act(() => mockViewer.lastCallbacks!.onGround!('absent'));
    expect(host.querySelector('.v1-r3d-lack')?.textContent).toBe('No terrain data · No forecast');
    act(() => mockViewer.lastCallbacks!.onGround!('ready'));
    expect(host.querySelector('.v1-r3d-lack')?.textContent).toBe('No forecast');
  });

  it('draws no forecast without frames and says so', () => {
    const built = buildV1Point3DData({
      at: { lat: 46, lon: 8 },
      name: '',
      elevationM: 900,
      series: null,
      build: null,
      selectedFrameId: null,
      validMs: null,
      timeZone: 'UTC',
      units: 'metric',
      reference: 'msl',
      basemap: 'satellite',
      isOnline: true,
      imagery: null,
      liftOn: true,
      airspaceOn: false,
      glide: null,
      landmarks: [],
      airspace: []
    });
    expect(built.data.lacks).toBe('No forecast');
    expect(built.data.samples).toHaveLength(1);
    expect(built.data.samples[0]).toMatchObject({ topM: null, lclM: null, climbMps: null, windU: null, cloudLow: null, precipRate: null });
  });

  it('shows the bare ground first, then wind and cloud whatever the 2D map shows, and drops them when the forecast goes', async () => {
    const { initial } = createStartup('', null, false);
    const store = createPreviewStore({ ...initial, intent: { ...initial.intent, windVisible: false, cloudsVisible: false, rainVisible: false } });
    const at = Date.parse('2026-07-01T11:00:00Z');
    const route = (ground: number) => ({
      points: [{ lat: 46, lon: 8 }, { lat: 46.1, lon: 8 }],
      speedMps: 11,
      startMs: at,
      profile: {
        samples: [{ lat: 46, lon: 8, atM: 0, etaMs: at }, { lat: 46.1, lon: 8, atM: 11_000, etaMs: at + 1e6 }],
        values: [{ cloudCoverPercent: 90, lowCloudPercent: 20, advisories: [] }, null],
        cumulative: [0, 11_000],
        legSpeedMps: [11],
        speedMps: 11,
        startMs: at,
        blockedAtM: 8000,
        unforecastM: 0,
        groundAt: [0, 11_000],
        turnpointGround: [ground, NaN],
        ground: new Float32Array([ground, NaN]),
        groundMid: new Float32Array([ground, NaN])
      } as never
    });
    mockViewer.lastData = null;
    snowglobeRoute.value = route(NaN);
    render(<Route3DV1View view={store.view} onClose={vi.fn()} />, host);
    await vi.waitFor(() => expect(mockViewer.statePatches.length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(mockViewer.lastData).toMatchObject({ mode: 'point', lacks: null, layers: { ribbon: false } }));
    expect(mockViewer.lastData!.turnpoints).toHaveLength(2);

    act(() => { snowglobeRoute.value = route(1200); });
    await vi.waitFor(() => expect(mockViewer.lastData!.mode).toBe('route'));
    const { samples, layers } = mockViewer.lastData!;
    expect(layers).toMatchObject({ wind: true, clouds: true, rain: true });
    expect(samples.map(({ groundM }) => groundM)).toEqual([1200, 1200]);
    expect(samples[0]).toMatchObject({ cloudLow: 0.2, cloudMid: null, cloudHigh: 0.7 });
    expect(mockViewer.lastData).toMatchObject({ reachM: 8000, turnpoints: [{ clockLabel: '11:00' }, { clockLabel: '—' }] });

    act(() => { snowglobeRoute.value = { ...route(1200), profile: null }; });
    await vi.waitFor(() => expect(mockViewer.lastData).toMatchObject({ mode: 'point', lacks: 'No forecast', layers: { ribbon: false } }));
    expect(host.querySelector('.r3d-play')).toBeNull();
  });

  it('renders V1 unified Flight Console in Route mode with Turnpoints, Display options, speeds, and clean disposal', async () => {
    const store = createPreviewStore(createStartup('', null, false).initial);
    const onClose = vi.fn();
    snowglobeRoute.value = {
      points: [
        { lat: -44.827, lon: 168.832, name: 'Coronet Peak' },
        { lat: -44.71, lon: 168.89, name: 'Treble Cone' }
      ],
      speedMps: 11,
      startMs: Date.parse('2026-07-01T11:00:00Z'),
      profile: {
        samples: [
          { lat: -44.827, lon: 168.832, atM: 0, etaMs: Date.parse('2026-07-01T11:00:00Z') },
          { lat: -44.71, lon: 168.89, atM: 13_500, etaMs: Date.parse('2026-07-01T11:30:00Z') }
        ],
        values: [null, null],
        cumulative: [0, 13_500],
        legSpeedMps: [11],
        speedMps: 11,
        startMs: Date.parse('2026-07-01T11:00:00Z'),
        groundAt: [0, 13_500],
        turnpointGround: [1200, 900],
        ground: new Float32Array([1200, 900]),
        groundMid: new Float32Array([1200, 900]),
        winds: [
          { atM: 0, heightM: 1500, fromDeg: 270, mps: 5 },
          { atM: 0, heightM: 2500, fromDeg: 270, mps: 9 }
        ]
      } as never,
      timeZone: 'Pacific/Auckland'
    };

    render(<Route3DV1View view={store.view} onClose={onClose} />, host);
    await vi.waitFor(() => {
      expect(host.querySelector('.r3d-console')).not.toBeNull();
    });

    expect(mockViewer.lastData?.mode).toBe('route');
    expect(mockViewer.lastData?.airspeedMps).toBe(10);
    const launch = mockViewer.lastData!.samples[0]!;
    expect(launch.topM).toBeNull();
    expect(launch.windAtAlt?.(2000)?.[0]).toBeCloseTo(7);
    expect(launch.windAtAlt?.(3000)).toBeNull();
    expect(host.querySelector('.v1-r3d-rail')).toBeNull();

    // Playback + speed cycle (32× -> 64× -> 128×)
    const playBtn = host.querySelector<HTMLButtonElement>('.r3d-play')!;
    expect(playBtn.title).toBe('Fly');
    act(() => playBtn.click());
    expect(playBtn.title).toBe('Pause');

    const speedBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Playback speed"]')!;
    expect(speedBtn.textContent).toBe('32×');
    act(() => speedBtn.click());
    expect(speedBtn.textContent).toBe('64×');
    act(() => speedBtn.click());
    expect(speedBtn.textContent).toBe('128×');

    // Camera buttons expose aria-pressed
    const followBtn = [...host.querySelectorAll<HTMLButtonElement>('.r3d-seg button')].find(b => b.textContent === 'Follow')!;
    expect(followBtn.getAttribute('aria-pressed')).toBe('true');

    // Turnpoints popover
    const turnpointsBtn = [...host.querySelectorAll<HTMLButtonElement>('.r3d-btn')].find(b => b.textContent === 'Turnpoints')!;
    act(() => turnpointsBtn.click());
    expect(host.querySelector('.r3d-pop[aria-label="Turnpoints"]')).not.toBeNull();

    // Display options popover toggles Top of lift rings
    const optsBtn = host.querySelector<HTMLButtonElement>('button[aria-label="3D display"]')!;
    act(() => optsBtn.click());
    const pop = host.querySelector('.r3d-pop[aria-label="3D display"]');
    expect(pop).not.toBeNull();
    const liftToggle = pop!.querySelector<HTMLButtonElement>('.r3d-btn')!;
    expect(liftToggle.textContent).toBe('On');
    act(() => liftToggle.click());
    await vi.waitFor(() => {
      expect(mockViewer.lastData?.layers.lift).toBe(false);
    });

    // Close button & cleanup
    act(() => host.querySelector<HTMLButtonElement>('.v1-r3d-close')!.click());
    expect(onClose).toHaveBeenCalledOnce();
    render(null, host);
    expect(mockViewer.disposed).toBe(true);
  });

  it('shows Offline badge and Point/Hour strip in V1 Point 3D mode', async () => {
    window.dispatchEvent(new Event('offline'));
    const store = createPreviewStore(createStartup('', null, false).initial);
    const selectFrameId = vi.fn();

    render(<Route3DV1View view={store.view} commands={{ ...controls, selectFrameId }} onClose={() => {}} />, host);
    await vi.waitFor(() => {
      expect(host.querySelector('.r3d-console')).not.toBeNull();
    });

    expect(host.querySelector('.v1-r3d-lack')?.textContent).toBe('Offline');
    const modeLabels = [...host.querySelectorAll('.r3d-seg button')].map(b => b.textContent);
    expect(modeLabels).toEqual(['Orbit', 'Launch', 'Follow']);
  });

  it('picks a tapped point or launch and credits heights in V1 Point 3D mode', async () => {
    const store = createPreviewStore(createStartup('', null, false).initial);
    const pickPoint = vi.fn();
    render(<Route3DV1View view={store.view} commands={{ ...controls, selectFrameId: vi.fn(), pickPoint }} onClose={() => {}} />, host);
    await vi.waitFor(() => {
      expect(host.querySelector('.r3d-console')).not.toBeNull();
    });

    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="3D display"]')!.click());
    expect(host.querySelector('.v1-r3d-credit')?.textContent).toContain('Mapterhorn');
    act(() => mockViewer.lastCallbacks!.onTerrainTap!(46.5, 8.1));
    expect(pickPoint).toHaveBeenLastCalledWith({ lat: 46.5, lon: 8.1 }, undefined);
    const launch = { id: 'v1-site', name: 'Fiesch', sub: '', kind: 'launch', lat: 46.41, lon: 8.12, elevM: 2200 } as const;
    act(() => mockViewer.lastCallbacks!.onLandmarkClick!(launch));
    expect(pickPoint).toHaveBeenLastCalledWith({ lat: 46.41, lon: 8.12 }, 'Fiesch');
    act(() => mockViewer.lastCallbacks!.onLandmarkClick!({ ...launch, kind: 'peak' }));
    expect(pickPoint).toHaveBeenCalledTimes(2);
  });

  it('shows a loading bar until the terrain is drawn', async () => {
    mockViewer.draws = false;
    const store = createPreviewStore(createStartup('', null, false).initial);
    render(<Route3DV1View view={store.view} commands={{ ...controls, selectFrameId: vi.fn() }} onClose={() => {}} />, host);
    await vi.waitFor(() => {
      expect(mockViewer.lastData).not.toBeNull();
    });
    expect([Boolean(host.querySelector('.v1-r3d-loading')), Boolean(host.querySelector('.r3d-console'))]).toEqual([true, false]);
    act(() => mockViewer.lastCallbacks!.onDrawn!());
    expect([Boolean(host.querySelector('.v1-r3d-loading')), Boolean(host.querySelector('.r3d-console'))]).toEqual([false, true]);
  });

  it('spends the tap that closes a popover, on the ground or on a label', () => {
    let isOpen = true;
    host.innerHTML = '<canvas class="route3d-canvas"></canvas><button class="r3d-pin"></button>';
    const stop = dismissMenuOn(host, () => isOpen, () => { isOpen = false; });
    for (const at of host.children) {
      const down = vi.fn(), click = vi.fn();
      at.addEventListener('pointerdown', down);
      at.addEventListener('click', click);
      const tap = () => ['pointerdown', 'click'].forEach(type => at.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })));
      isOpen = true;
      tap();
      expect([isOpen, down.mock.calls.length, click.mock.calls.length]).toEqual([false, 0, 0]);
      tap();
      expect([down.mock.calls.length, click.mock.calls.length]).toEqual([1, 1]);
    }
    stop();
  });

  it('closes the open popover on Escape and keeps the 3D view', async () => {
    const store = createPreviewStore(createStartup('', null, false).initial);
    const onClose = vi.fn();
    const appKeys = vi.fn();
    render(<Route3DV1View view={store.view} commands={{ ...controls, selectFrameId: vi.fn() }} onClose={onClose} />, host);
    await vi.waitFor(() => {
      expect(host.querySelector('.r3d-console')).not.toBeNull();
    });
    // Escape lands before the next paint, so nothing here waits for passive effects.
    host.querySelector<HTMLButtonElement>('button[aria-label="3D display"]')!.click();
    await Promise.resolve();
    expect(host.querySelector('.r3d-pop')).not.toBeNull();
    document.addEventListener('keydown', appKeys);
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    document.removeEventListener('keydown', appKeys);
    expect([host.querySelector('.r3d-pop'), appKeys.mock.calls.length, onClose.mock.calls.length]).toEqual([null, 0, 0]);
  });

  it('closes with a hint where WebGL fails', async () => {
    mockViewer.failNext = true;
    const store = createPreviewStore(createStartup('', null, false).initial);
    const hint = vi.fn();
    const onClose = vi.fn();
    render(<Route3DV1View view={store.view} commands={{ ...controls, hint }} onClose={onClose} />, host);
    await vi.waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce();
    });
    expect(hint).toHaveBeenCalledWith('3D unavailable', 'warn');
    expect(host.querySelector('.r3d-console')).toBeNull();
  });
});
