import { describe, expect, it, vi } from 'vitest';
import { SUPPORT_CUMULUS } from '@av/contracts';
import { fixtureBuild } from '~tests/forecast-fixture';
import type { GeoPoint, PointSeriesContext } from '@av/client';
import type { PointSessionOptions } from './point-session';

const render = vi.fn((_host: HTMLElement, _payload: unknown, _build: unknown, _options: { onFrame(id: string): void }) => vi.fn());
const dispose = vi.fn();
vi.mock('@av/windgram', () => ({ renderPointWindgram: render, disposePointWindgram: dispose }));

import { importWithStyles } from '../../platform/import-with-styles';
import { createPointSession } from './point-session';

const previous = { value: null as unknown, listeners: new Set<() => void>() };
const source = { at: () => previous.value as never, subscribe: (listener: () => void) => { previous.listeners.add(listener); return () => { previous.listeners.delete(listener); }; } };

function harness(withPrevious?: PointSessionOptions['previous']) {
  const build = fixtureBuild(), point: GeoPoint = { lat: 40, lon: -100 };
  const context: PointSeriesContext = { build, point };
  const series = {
    current: context as PointSeriesContext | null, frameId: 'f024', pending: false, open: vi.fn(), close: vi.fn(), followMapFrame: vi.fn(),
    focus: vi.fn((id: string) => { series.frameId = id; }),
    selectFrame: vi.fn((_context: PointSeriesContext, id: string) => { series.frameId = id; return true; }),
    async load(_horizon: unknown, _frame: string | null, view: { prepare?: () => Promise<void>; onProgress(payload: unknown, total: number, loading: boolean): void; onError(detail: string): void }) {
      await view.prepare?.();
      view.onProgress({}, 8, false);
    }
  };
  const options: PointSessionOptions = {
    series: series as never,
    body: () => ({ replaceChildren: vi.fn(), tabIndex: 0 }) as unknown as HTMLElement,
    getBuild: () => build, getSelectedFrame: () => 'f024', getUnits: () => 'metric', getHorizon: () => 'day',
    getMapOffset: () => 0, getDisplayedFrame: () => 'f024', ensureLive: () => true,
    selectFrameById: vi.fn(), previous: withPrevious,
    publish: { open: vi.fn(), close: vi.fn(), status: vi.fn(), busy: vi.fn(), wind: vi.fn(), changed: vi.fn() }
  };
  return { session: createPointSession(options), series, updates: [] as Array<string | null>, options };
}

describe('point session selection beyond the map horizon', () => {
  it('shows an outlook frame after loading the forecast horizon, leaving the map hour alone', async () => {
    const test = harness();
    const update = vi.fn();
    render.mockReturnValue(update as never);
    await test.session.open({ lat: 40, lon: -100 });
    let loaded!: () => void;
    const onRequestFullHorizon = vi.fn(() => new Promise<void>(resolve => { loaded = resolve; }));
    const session = createPointSession({ ...test.options, onRequestFullHorizon });
    await session.open({ lat: 40, lon: -100 });
    const showing = session.showFrame('f120');
    expect(test.series.focus).toHaveBeenCalledWith('f120');
    expect(onRequestFullHorizon).toHaveBeenCalledTimes(1);
    let done = false;
    void showing.then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    loaded();
    await showing;
    expect(update).toHaveBeenLastCalledWith('f120', 'metric', 'f024', undefined, 0, 'paper');
    expect(test.options.selectFrameById).not.toHaveBeenCalled();
  });

  it('refreshes the chart when no map frame exists for the selected hour', async () => {
    const test = harness();
    const update = vi.fn((frame: string | null) => { test.updates.push(frame); });
    render.mockReturnValue(update as never);
    await test.session.open({ lat: 40, lon: -100 });
    const options = render.mock.calls.at(-1)?.[3];
    expect(options).toBeDefined();
    vi.mocked(test.options.publish.changed).mockClear();
    options!.onFrame('f027');
    expect(test.series.frameId).toBe('f027');
    expect(test.options.selectFrameById).toHaveBeenCalledWith('f027');
    expect(update).toHaveBeenLastCalledWith('f027', 'metric', 'f024', undefined, 0, 'paper');
    expect(test.options.publish.changed).toHaveBeenCalledTimes(1);
  });

  it('publishes independent site elevation, falls back to model ground instead of weather donor, honors outside-domain, and upgrades on late terrain arrival', async () => {
    const elevations: Array<[number | null, 'terrain' | 'model' | null]> = [];
    const test = harness(), { build } = test.series.current!, point: GeoPoint = { lat: 40.4186, lon: 44.4547 };
    let emitProgress!: (payload: unknown, total: number, loading: boolean) => void;
    test.series.current = { build, point };
    test.series.load = async (_h, _f, view) => { await view.prepare?.(); emitProgress = view.onProgress; };
    const session = createPointSession({ ...test.options, publish: { ...test.options.publish, elevation: (m, ref) => { elevations.push([m, ref]); } } });
    render.mockReturnValue(vi.fn() as never);
    await session.open(point);

    const { validTime, intervalStart, intervalEnd } = build.manifest.frames[0]!;
    const donorFrame = {
      id: 'f024', validTime, intervalStart, intervalEnd,
      layers: {
        'usable-lift-msl': { value: 2770.101, status: 'valid', support: 0, interpolated: false, surfaceId: 'gfs-fine' },
        'usable-lift-agl': { value: 300, status: 'valid', support: 0, interpolated: false, surfaceId: 'gfs-fine' },
      },
      profile: { modelTerrainM: 1794, surfacePressureHpa: 820, status: 'valid', levels: [] },
    };

    // 1) Weather arrives before siteTerrain: reports native model terrain ('model'), never weather donor 2,470.101 m as 'terrain'
    emitProgress({ layers: [], frames: [donorFrame] }, 1, true);
    expect(elevations.at(-1)).toEqual([1794, 'model']);

    // 2) Late siteTerrain sits on the fine grid: approximate ('model') until the map DEM confirms it
    emitProgress({
      layers: [],
      frames: [donorFrame],
      siteTerrain: { elevationM: 2297.272, status: 'valid', interpolated: true, surfaceId: 'gfs-fine', surface: 'DSM', verticalDatum: 'EGM2008' },
    }, 1, false);
    expect(elevations.at(-1)).toEqual([2297.272, 'model']);

    // 3) Explicit outside-domain clears elevation rather than falling back to donor or model terrain
    emitProgress({
      layers: [],
      frames: [donorFrame],
      siteTerrain: { elevationM: null, status: 'outside-domain', interpolated: false, surfaceId: 'gfs-fine', surface: 'DSM', verticalDatum: 'EGM2008' },
    }, 1, false);
    expect(elevations.at(-1)).toEqual([null, null]);
  });
});

describe('point card values', () => {
  it('keeps a failure on the card across hour changes until a value arrives, and renders the hidden Windgram only once the series is whole', async () => {
    const test = harness();
    const cards: Array<{ failed: boolean }> = [];
    const idle: Array<() => void> = [];
    const options = { ...test.options, getExpanded: () => false, idle: (task: () => void) => { idle.push(task); return () => {}; }, publish: { ...test.options.publish, card: (card: { failed: boolean }) => cards.push(card) } };
    test.series.load = (async (_h: unknown, _f: unknown, view: { onError?(detail: string): void }) => { view.onError?.('Network'); }) as never;
    const session = createPointSession(options as PointSessionOptions);
    await session.open({ lat: 40, lon: -100 });
    expect(cards.at(-1)).toMatchObject({ failed: true });
    session.updateSelection();
    expect(cards.at(-1)).toMatchObject({ failed: true });

    render.mockClear();
    test.series.load = async (_h, _f, view: { onProgress(payload: unknown, total: number, loading: boolean): void }) => {
      view.onProgress({ frames: [] }, 8, true);
      view.onProgress({ frames: [] }, 8, false);
    };
    await session.open({ lat: 40, lon: -100 });
    expect(cards.at(-1)).toMatchObject({ failed: false });
    // One idle render for the whole series, none per chunk.
    expect(idle).toHaveLength(1);
    idle[0]!();
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(1), { interval: 1 });
  });

  it('draws the previous run\'s stars once read for the open point, and stops listening when disposed', async () => {
    let resolve!: (found: typeof source | undefined) => void;
    const asked = vi.fn(() => new Promise<typeof source | undefined>(done => { resolve = done; }));
    const test = harness(asked);
    render.mockClear();
    render.mockReturnValue(vi.fn() as never);
    previous.value = null;
    await test.session.open({ lat: 40, lon: -100 });
    await test.session.expand();
    expect(render.mock.calls.at(-1)![3]).toMatchObject({ previous: null });
    // Loaded later by the Clock (on GFS only): the session listens from then on, asking once.
    previous.value = { stars: new Map() };
    const calls = render.mock.calls.length;
    resolve(source);
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(calls + 1), { interval: 1 });
    expect(render.mock.calls.at(-1)![3]).toMatchObject({ previous: previous.value });
    expect([asked.mock.calls.length, previous.listeners.size]).toEqual([1, 1]);
    for (const listener of previous.listeners) listener();
    expect(render).toHaveBeenCalledTimes(calls + 1);
    previous.value = { stars: new Map([['f', 1]]) };
    for (const listener of previous.listeners) listener();
    expect(render).toHaveBeenCalledTimes(calls + 2);
    test.session.dispose();
    expect(previous.listeners.size).toBe(0);
  });

  it('draws without the previous run where the Clock has none (off GFS)', async () => {
    const asked = vi.fn(() => undefined), test = harness(asked);
    render.mockClear();
    render.mockReturnValue(vi.fn() as never);
    await test.session.open({ lat: 40, lon: -100 });
    await test.session.expand();
    expect(render.mock.calls.at(-1)![3]).toMatchObject({ previous: null });
    expect(asked).toHaveBeenCalled();
    test.session.dispose();
  });

  it('falls back to profile 750 m wind while map aloft is unloaded, switches when bilinear arrives, and suppresses fallback on loaded-invalid null', async () => {
    const test = harness(), { build } = test.series.current!;
    const cards: Array<{ values: { aloft?: { mps: number; fromDeg: number } | null } | null }> = [];
    let mapAloft: { mps: number; fromDeg: number } | null | undefined = undefined;
    const { validTime, intervalStart, intervalEnd } = build.manifest.frames[0]!;
    test.series.load = async (_h, _f, view) => {
      view.onProgress({
        layers: [],
        frames: [{
          id: 'f024', validTime, intervalStart, intervalEnd, layers: {},
          profile: {
            modelTerrainM: 1000, surfacePressureHpa: 900, status: 'valid',
            levels: [
              { pressureHpa: 850, heightM: 1500, temperatureC: 10, dewPointC: 2, uWindMps: 0, vWindMps: -8, omegaPaS: null },
              { pressureHpa: 800, heightM: 2000, temperatureC: 6, dewPointC: -2, uWindMps: 0, vWindMps: -8, omegaPaS: null }
            ]
          }
        }]
      }, 1, false);
    };
    const session = createPointSession({
      ...test.options,
      getExpanded: () => false,
      idle: () => () => {},
      getAloft: () => mapAloft,
      publish: { ...test.options.publish, card: card => cards.push(card) }
    });
    await session.open({ lat: 40, lon: -100 });
    // Map 750 m not loaded yet (undefined) -> falls back to profile 750 m wind so Lee stays visible.
    expect(cards.at(-1)?.values?.aloft).toMatchObject({ mps: expect.closeTo(8, 6), fromDeg: expect.closeTo(0, 6) });
    const countBefore = cards.length;
    // Unchanged aloft -> no redundant card publish.
    session.syncAloft?.();
    expect(cards).toHaveLength(countBefore);
    // Bilinear 750 m arrives -> card switches immediately.
    mapAloft = { mps: 15 / 3.6, fromDeg: 180 };
    session.syncAloft?.();
    expect(cards.at(-1)?.values?.aloft).toEqual({ mps: 15 / 3.6, fromDeg: 180 });
    // Loaded 750 m sample is non-valid (null) -> suppresses profile fallback.
    mapAloft = null;
    session.syncAloft?.();
    expect(cards.at(-1)?.values?.aloft).toBeNull();
    session.dispose();
  });

  it('uses summit crest wind over coarse map aloft across no-lift hours, syncAloft, and progressive profile arrival', async () => {
    const test = harness(), { build } = test.series.current!;
    const cards: Array<{ values: { aloft?: { mps: number; fromDeg: number } | null } | null }> = [];
    const midday = build.manifest.frames[0]!;
    const fine = { status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-fine' };
    let demM: number | null = 775;
    let mapAloft = { mps: 35.2 / 3.6, fromDeg: 0 };
    let emit!: (payload: unknown, total: number, loading: boolean) => void;
    test.series.load = async (_h, _f, view) => { emit = view.onProgress; };
    const levels = [
      { pressureHpa: 860, heightM: 1397.2, temperatureC: 8, dewPointC: 1, uWindMps: 0, vWindMps: -(35 / 3.6), omegaPaS: null },
      { pressureHpa: 845, heightM: 1525, temperatureC: 7, dewPointC: 0, uWindMps: 0, vWindMps: -(37 / 3.6), omegaPaS: null }
    ];
    let launch: ReturnType<NonNullable<PointSessionOptions['getLaunch']>> = null;
    const session = createPointSession({
      ...test.options,
      getLaunch: () => launch,
      getExpanded: () => false,
      idle: () => () => {},
      getAloft: () => mapAloft,
      getDemElevation: async () => demM,
      publish: { ...test.options.publish, card: card => cards.push(card) }
    });

    // 1) No-lift selected hour ('f024') without siteTerrain recovers fine 647.2 m base datum from midday frame via windGround;
    //    even though smoothed modelTerrainM = 760 m is within 50 m of 775 m DEM, fine baseM = 647.2 m diverges > 50 m -> summit crestWind (37 km/h) wins.
    await session.open({ lat: 39.161, lon: -78.41 });
    const dawnFrame = {
      id: 'f024', validTime: midday.validTime, intervalStart: midday.intervalStart, intervalEnd: midday.intervalEnd,
      layers: { 'usable-lift-msl': { ...fine, value: null, status: 'no-usable-lift' as const }, 'usable-lift-agl': { ...fine, value: null, status: 'no-usable-lift' as const } },
      profile: { modelTerrainM: 760, surfacePressureHpa: 940, status: 'valid' as const, levels }
    };
    const middayLiftFrame = {
      ...midday, id: 'f030',
      layers: { 'usable-lift-msl': { ...fine, value: 1147.2 }, 'usable-lift-agl': { ...fine, value: 500 } }
    };
    emit({ layers: [], frames: [dawnFrame, middayLiftFrame] }, 2, false);
    await Promise.resolve();
    expect(cards.at(-1)?.values?.aloft?.mps).toBeCloseTo(37 / 3.6, 5);

    // syncAloft does not republish or revert back to mapAloft while summit DEM supersedes fine terrain.
    const countAfterDem = cards.length;
    mapAloft = { mps: 33 / 3.6, fromDeg: 0 };
    session.syncAloft?.();
    expect(cards).toHaveLength(countAfterDem);

    // Progressive chunk without profile levels keeps resident mapAloft rather than dropping aloft to null until levels arrive.
    emit({ layers: [], frames: [{ ...dawnFrame, profile: undefined }, middayLiftFrame] }, 2, true);
    expect(cards.at(-1)?.values?.aloft?.mps).toBeCloseTo(33 / 3.6, 5);
    emit({ layers: [], frames: [dawnFrame, middayLiftFrame] }, 2, false);
    expect(cards.at(-1)?.values?.aloft?.mps).toBeCloseTo(37 / 3.6, 5);

    // 2) Offline catalogued cliff launch (900 m) without siteTerrain or DEM yields 500 m model-ground mapAloft to 900 m crestWind.
    demM = null;
    launch = { name: 'Cliff', altitude: 900 };
    await session.open({ lat: 39.163, lon: -78.41 });
    emit({
      layers: [],
      frames: [{
        id: 'f024', validTime: midday.validTime, intervalStart: midday.intervalStart, intervalEnd: midday.intervalEnd, layers: {},
        profile: {
          modelTerrainM: 500, surfacePressureHpa: 950, status: 'valid',
          levels: [
            { pressureHpa: 880, heightM: 1250, temperatureC: 10, dewPointC: 2, uWindMps: 0, vWindMps: -5, omegaPaS: null },
            { pressureHpa: 830, heightM: 1650, temperatureC: 6, dewPointC: -2, uWindMps: 0, vWindMps: 11, omegaPaS: null }
          ]
        }
      }]
    }, 1, false);
    await Promise.resolve();
    expect(cards.at(-1)?.values?.aloft?.mps).toBeCloseTo(11, 5);

    // 3) When DEM agrees with siteTerrain within 50 m (660 m vs 647.2 m), 4-donor map aloft stands and syncAloft propagates updates.
    launch = null;
    demM = 660;
    mapAloft = { mps: 35.2 / 3.6, fromDeg: 0 };
    await session.open({ lat: 39.162, lon: -78.41 });
    emit({
      layers: [],
      siteTerrain: { ...fine, elevationM: 647.2, interpolated: true, surface: 'DSM', verticalDatum: 'EGM2008' },
      frames: [dawnFrame]
    }, 1, false);
    await Promise.resolve();
    expect(cards.at(-1)?.values?.aloft?.mps).toBeCloseTo(35.2 / 3.6, 5);
    mapAloft = { mps: 38 / 3.6, fromDeg: 0 };
    session.syncAloft?.();
    expect(cards.at(-1)?.values?.aloft?.mps).toBeCloseTo(38 / 3.6, 5);
    session.dispose();
  });

  it.each(['site terrain', 'another hour'])('uses the crest above ground from %s when map wind is unloaded', async source => {
    const test = harness(), { build } = test.series.current!;
    const cards: Array<{ values: { aloft?: { mps: number; fromDeg: number } | null } | null }> = [];
    const fine = { status: 'valid', support: 0, interpolated: false, surfaceId: 'gfs-fine' };
    test.series.load = async (_h, _f, view) => {
      view.onProgress({
        layers: [],
        siteTerrain: source === 'site terrain' ? { ...fine, elevationM: 900, surface: 'DSM', verticalDatum: 'EGM2008' } : null,
        frames: [{
          ...build.manifest.frames[0], layers: {
            'usable-lift-msl': { ...fine, value: source === 'site terrain' ? 1100 : 1400 },
            'usable-lift-agl': { ...fine, value: 500 }
          }
        }, {
          ...build.manifest.frames.at(-1), layers: {},
          profile: {
            modelTerrainM: 500, surfacePressureHpa: 950, status: 'valid',
            levels: [
              { pressureHpa: 880, heightM: 1250, temperatureC: 10, dewPointC: 2, uWindMps: 0, vWindMps: -5, omegaPaS: null },
              { pressureHpa: 830, heightM: 1650, temperatureC: 6, dewPointC: -2, uWindMps: 0, vWindMps: 11, omegaPaS: null }
            ]
          }
        }]
      }, 2, false);
    };
    const session = createPointSession({
      ...test.options,
      getLaunch: () => ({ name: 'Launch', altitude: 600 }),
      getExpanded: () => false,
      idle: () => () => {},
      getAloft: () => undefined,
      publish: { ...test.options.publish, card: card => cards.push(card) }
    });
    await session.open({ lat: 40, lon: -100 });
    expect(cards.at(-1)?.values?.aloft).toMatchObject({ mps: expect.closeTo(11, 6), fromDeg: expect.closeTo(180, 6) });
    session.dispose();
  });

  it('publishes outside: true on the card when every frame layer is outside-domain', async () => {
    const test = harness(), { build } = test.series.current!;
    const cards: Array<{ outside?: boolean }> = [];
    const { validTime, intervalStart, intervalEnd } = build.manifest.frames[0]!;
    test.series.load = async (_h, _f, view) => {
      view.onProgress({
        layers: ['usable-lift-msl', 'usable-lift-agl'],
        frames: [{
          id: 'f024', validTime, intervalStart, intervalEnd,
          layers: {
            'usable-lift-msl': { value: null, status: 'outside-domain', support: 0, interpolated: false, surfaceId: 'gfs-fine' },
            'usable-lift-agl': { value: null, status: 'outside-domain', support: 0, interpolated: false, surfaceId: 'gfs-fine' }
          }
        }]
      }, 1, false);
    };
    const session = createPointSession({
      ...test.options,
      getExpanded: () => false,
      idle: () => () => {},
      publish: { ...test.options.publish, card: card => cards.push(card) }
    });
    await session.open({ lat: 80, lon: 0 });
    expect(session.outside).toBe(true);
    expect(cards.at(-1)?.outside).toBe(true);
    session.dispose();
  });

  it('uses map DEM height for ground elevation when siteTerrain is absent, without fabricating AGL, and preserves siteTerrain priority and Step 1 fallback', async () => {
    const test = harness(), { build } = test.series.current!;
    const { validTime, intervalStart, intervalEnd } = build.manifest.frames[0]!;
    const elevations: Array<[number | null, 'terrain' | 'model' | null]> = [];
    const cards: Array<{ values: { liftMslM: number | null; liftAglM: number | null; dryTopMslM?: number; dryTopAglM?: number } | null }> = [];
    const summitFrame = {
      id: 'f024', validTime, intervalStart, intervalEnd,
      layers: {
        'usable-lift-msl': { value: 1600, status: 'valid', support: 0, interpolated: false, surfaceId: 'wrf' },
        'usable-lift-agl': { value: 387, status: 'valid', support: 0, interpolated: false, surfaceId: 'wrf' },
        'surface-lcl-msl': { value: 1432, status: 'valid', support: SUPPORT_CUMULUS, interpolated: false, surfaceId: 'wrf' },
        'thermal-velocity': { value: 1.5, status: 'valid', support: SUPPORT_CUMULUS, interpolated: false, surfaceId: 'wrf' }
      },
      profile: { modelTerrainM: 1213, surfacePressureHpa: 875, status: 'valid', levels: [] }
    };

    // 1) Async DEM upgrades model ground -> DEM ('terrain') without fabricating liftAglM/dryTopAglM from DEM
    let resolveDem!: (m: number | null) => void;
    let demSignal: AbortSignal | null = null;
    let demCalls = 0;
    let emitProgress!: (payload: unknown, total: number, loading: boolean) => void;
    test.series.load = async (_h, _f, view) => { emitProgress = view.onProgress; };
    const session = createPointSession({
      ...test.options,
      getExpanded: () => false,
      idle: () => () => {},
      getDemElevation: (_point, signal) => {
        demCalls++;
        demSignal = signal;
        return new Promise(resolve => { resolveDem = resolve; });
      },
      publish: {
        ...test.options.publish,
        elevation: (m, ref) => { elevations.push([m, ref]); },
        card: card => cards.push(card)
      }
    });

    await session.open({ lat: -45.008, lon: 168.614 });
    // Still loading: Step 1 model-ground fallback applies and DEM is not fetched yet.
    emitProgress({ layers: [], frames: [summitFrame] }, 1, true);
    expect(elevations.at(-1)).toEqual([1213, 'model']);
    expect(demCalls).toBe(0);

    // Series finished without siteTerrain: DEM read starts, model fallback stays until DEM resolves.
    emitProgress({ layers: [], frames: [summitFrame] }, 1, false);
    expect(demCalls).toBe(1);
    expect(elevations.at(-1)).toEqual([1213, 'model']);
    const cardBeforeDem = cards.at(-1)?.values;

    // DEM resolves: header switches to DEM ('terrain'), card values stay untouched (no fabricated AGL).
    resolveDem(1508);
    await Promise.resolve();
    expect(elevations.at(-1)).toEqual([1508, 'terrain']);
    expect(cards.at(-1)?.values).toEqual(cardBeforeDem);
    expect(cards.at(-1)?.values).toMatchObject({ liftMslM: 1432, liftAglM: 219, dryTopMslM: 1600, dryTopAglM: 387 });

    // 2) Late valid siteTerrain within 50 m of the DEM stands as the ground; further off, the DEM does.
    emitProgress({
      layers: [], frames: [summitFrame],
      siteTerrain: { status: 'valid', elevationM: 1500, interpolated: true, surfaceId: 'wrf', surface: 'DSM', verticalDatum: 'EGM2008' }
    }, 1, false);
    expect(elevations.at(-1)).toEqual([1500, 'terrain']);
    emitProgress({
      layers: [], frames: [summitFrame],
      siteTerrain: { status: 'valid', elevationM: 1213, interpolated: true, surfaceId: 'wrf', surface: 'DSM', verticalDatum: 'EGM2008' }
    }, 1, false);
    expect(elevations.at(-1)).toEqual([1508, 'terrain']);

    // 3) Opening another point aborts any in-flight DEM read and ignores stale resolution.
    await session.open({ lat: -45.1, lon: 168.7 });
    emitProgress({ layers: [], frames: [summitFrame] }, 1, false);
    const staleResolve = resolveDem;
    const staleSignal = demSignal!;
    expect(staleSignal.aborted).toBe(false);
    await session.open({ lat: -45.2, lon: 168.8 });
    expect(staleSignal.aborted).toBe(true);
    emitProgress({ layers: [], frames: [summitFrame] }, 1, false);
    staleResolve(2000);
    await Promise.resolve();
    // Current point's DEM resolved null -> stays on Step 1 model-ground fallback.
    resolveDem(null);
    await Promise.resolve();
    expect(elevations.at(-1)).toEqual([1213, 'model']);

    session.dispose();
  });

  it('reads DEM over coarse siteTerrain and skips it when every frame layer is outside-domain', async () => {
    const test = harness(), { build } = test.series.current!;
    const { validTime, intervalStart, intervalEnd } = build.manifest.frames[0]!;
    const elevations: Array<[number | null, 'terrain' | 'model' | null]> = [];
    const getDemElevation = vi.fn(() => Promise.resolve(1508));
    let payload: unknown;
    test.series.load = async (_h, _f, view) => { view.onProgress(payload, 1, false); };
    const session = createPointSession({
      ...test.options,
      getExpanded: () => false,
      idle: () => () => {},
      getDemElevation,
      publish: { ...test.options.publish, elevation: (m, ref) => { elevations.push([m, ref]); } }
    });

    // Ben Lomond: fine-grid siteTerrain 1,213 m on a 1,508 m DEM summit reads ≈ until the DEM height replaces it.
    payload = {
      layers: [],
      siteTerrain: { status: 'valid', elevationM: 1213, interpolated: true, surfaceId: 'wrf', surface: 'DSM', verticalDatum: 'EGM2008' },
      frames: [{ id: 'f024', validTime, intervalStart, intervalEnd, layers: {}, profile: { modelTerrainM: 1205, surfacePressureHpa: 875, status: 'valid', levels: [] } }]
    };
    await session.open({ lat: -45.009, lon: 168.615 });
    expect(getDemElevation).toHaveBeenCalledTimes(1);
    expect(elevations).toContainEqual([1213, 'model']);
    expect(elevations.at(-1)).toEqual([1508, 'terrain']);
    getDemElevation.mockClear();

    // Regional model outside-domain (no siteTerrain): DEM is never queried and elevation clears to null.
    payload = {
      layers: ['usable-lift-msl', 'usable-lift-agl'],
      frames: [{
        id: 'f024', validTime, intervalStart, intervalEnd,
        layers: {
          'usable-lift-msl': { value: null, status: 'outside-domain', support: 0, interpolated: false, surfaceId: 'wrf' },
          'usable-lift-agl': { value: null, status: 'outside-domain', support: 0, interpolated: false, surfaceId: 'wrf' }
        }
      }]
    };
    await session.open({ lat: 80, lon: 0 });
    expect(getDemElevation).not.toHaveBeenCalled();
    expect(elevations.at(-1)).toEqual([null, null]);

    session.dispose();
  });

  it('uses DEM shown ground for Windgram siteTerrain and card airspace AGL floors on summits (#1168)', async () => {
    const test = harness(), { build } = test.series.current!;
    const { validTime, intervalStart, intervalEnd } = build.manifest.frames[0]!;
    const cards: Array<{ airspace: { readonly bottom: string; readonly top: string } | null; series?: { readonly siteTerrain?: { readonly elevationM: number | null } | null } | null }> = [];
    const elevations: Array<[number | null, 'terrain' | 'model' | null]> = [];
    let resolveDem!: (m: number | null) => void;
    const originalTerrain = { status: 'valid' as const, elevationM: 1254, interpolated: true, surfaceId: 'wrf', surface: 'DSM', verticalDatum: 'EGM2008' };
    const payload = {
      layers: [],
      siteTerrain: originalTerrain,
      frames: [{ id: 'f024', validTime, intervalStart, intervalEnd, layers: {}, profile: { modelTerrainM: 1205, surfacePressureHpa: 875, status: 'valid', levels: [] } }]
    };
    test.series.load = async (_h, _f, view) => { await view.prepare?.(); view.onProgress(payload, 1, false); };
    render.mockClear();

    const aglZone = { tag: 'CTA 300 AGL', kind: 'ctl' as const, cls: 'C', floor: { m: 300, agl: true, text: '300 AGL' }, ceiling: { m: 2400, text: '2400' } };
    const mslZone = { tag: 'CTA 1800 MSL', kind: 'ctl' as const, cls: 'C', floor: { m: 1800, text: '1800' }, ceiling: { m: 2400, text: '2400' } };

    const session = createPointSession({
      ...test.options,
      getDemElevation: () => new Promise<number | null>(resolve => { resolveDem = resolve; }),
      getAirspace: () => [aglZone, mslZone],
      publish: {
        ...test.options.publish,
        elevation: (m, ref) => { elevations.push([m, ref]); },
        card: card => cards.push(card)
      }
    });

    // Ben Lomond summit: fine-grid siteTerrain 1,254 m, map DEM 1,700 m.
    await session.open({ lat: -45.0066, lon: 168.6151 });
    // Before DEM: siteTerrain (1,254 m) drives Windgram and AGL floor (1,254 + 300 = 1,554 m < 1,800 m).
    expect((render.mock.calls.at(-1)?.[1] as { siteTerrain?: { elevationM: number } }).siteTerrain?.elevationM).toBe(1254);
    expect(cards.at(-1)?.airspace?.bottom).toBe('300 AGL');

    // After DEM (1,700 m > 50 m off): Windgram gets 1,700 m, AGL floor is 1,700 + 300 = 2,000 m (> 1,800 m),
    // and the card's raw series keeps siteTerrain 1,254 m so forecast AGL stays gated to MSL.
    resolveDem(1700);
    await Promise.resolve();
    expect(elevations.at(-1)).toEqual([1700, 'terrain']);
    const demTerrainOverride = (render.mock.calls.at(-1)?.[1] as { siteTerrain?: object }).siteTerrain;
    expect(demTerrainOverride).toEqual({
      status: 'valid',
      elevationM: 1700,
      interpolated: false,
      surfaceId: 'map-dem',
      surface: null,
      verticalDatum: null,
    });
    expect(cards.at(-1)?.airspace?.bottom).toBe('1800');
    expect(cards.at(-1)?.series?.siteTerrain?.elevationM).toBe(1254);

    // Repeat render retains exact reference identity for the cached demTerrain object.
    const renderCountBeforeRepeat = render.mock.calls.length;
    session.syncViewMode?.();
    expect(render.mock.calls.length).toBe(renderCountBeforeRepeat + 1);
    expect((render.mock.calls.at(-1)?.[1] as { siteTerrain?: object }).siteTerrain).toBe(demTerrainOverride);

    // undefined siteTerrain resolves cleanly against demM.
    const noTerrainPayload = {
      layers: [],
      frames: [{ id: 'f024', validTime, intervalStart, intervalEnd, layers: {}, profile: { modelTerrainM: 1205, surfacePressureHpa: 875, status: 'valid', levels: [] } }]
    };
    test.series.load = async (_h, _f, view) => { await view.prepare?.(); view.onProgress(noTerrainPayload, 1, false); };
    await session.open({ lat: -45.0066, lon: 168.6153 });
    resolveDem(1600);
    await Promise.resolve();
    expect(elevations.at(-1)).toEqual([1600, 'terrain']);
    expect((render.mock.calls.at(-1)?.[1] as { siteTerrain?: object }).siteTerrain).toEqual({
      status: 'valid',
      elevationM: 1600,
      interpolated: false,
      surfaceId: 'map-dem',
      surface: null,
      verticalDatum: null,
    });

    // When DEM agrees within 50 m, Windgram keeps the original siteTerrain object and is not redundantly re-rendered.
    test.series.load = async (_h, _f, view) => { await view.prepare?.(); view.onProgress(payload, 1, false); };
    await session.open({ lat: -45.0066, lon: 168.6152 });
    const renderCallsBeforeAgreeDem = render.mock.calls.length;
    resolveDem(1280);
    await Promise.resolve();
    expect(elevations.at(-1)).toEqual([1254, 'terrain']);
    expect(render.mock.calls.length).toBe(renderCallsBeforeAgreeDem);
    expect((render.mock.calls.at(-1)?.[1] as { siteTerrain?: object }).siteTerrain).toBe(originalTerrain);

    session.dispose();
  });

  it('skips hidden Windgram updates while collapsed and syncs on expand', async () => {
    const test = harness();
    const update = vi.fn();
    render.mockClear();
    render.mockReturnValue(update as never);
    let isExpanded = false;
    let units: 'metric' | 'imperial' = 'metric';
    const idle: Array<() => void> = [];
    const session = createPointSession({
      ...test.options,
      getExpanded: () => isExpanded,
      getUnits: () => units,
      idle: task => { idle.push(task); return () => {}; },
    });
    await session.open({ lat: 40, lon: -100 });
    expect(idle).toHaveLength(1);
    idle[0]!();
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(1), { interval: 1 });
    expect(update).not.toHaveBeenCalled();

    // Scrubbing hours and changing units while collapsed does not touch the hidden Windgram.
    test.series.frameId = 'f027';
    units = 'imperial';
    session.updateSelection();
    expect(update).not.toHaveBeenCalled();

    // Expanding syncs the preloaded Windgram to the latest selection immediately.
    isExpanded = true;
    await session.expand();
    expect(render).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenLastCalledWith('f027', 'imperial', 'f024', undefined, 0, 'paper');

    // A view-mode change while collapsed defers re-render until expand.
    isExpanded = false;
    session.syncViewMode?.();
    expect(render).toHaveBeenCalledTimes(1);
    isExpanded = true;
    await session.expand();
    expect(render).toHaveBeenCalledTimes(2);
    session.dispose();
  });

  it('clears progress.loading on partial error while collapsed so expanding does not stick in loading', async () => {
    const test = harness();
    render.mockClear();
    let isExpanded = false;
    test.series.load = async (_h, _f, view) => {
      view.onProgress({ layers: [], frames: [] }, 4, true);
      view.onError('Network stalled');
    };
    const session = createPointSession({
      ...test.options,
      getExpanded: () => isExpanded,
      idle: () => () => {},
    });
    await session.open({ lat: 40, lon: -100 });
    expect(render).not.toHaveBeenCalled();

    isExpanded = true;
    await session.expand();
    expect(render).toHaveBeenCalledTimes(1);
    expect((render.mock.calls[0]?.[3] as { loading?: boolean }).loading).toBe(false);
    expect((render.mock.calls[0]?.[3] as { importModule?: unknown }).importModule).toBe(importWithStyles);
    session.dispose();
  });

  it('updates selection once inside followMapFrame', async () => {
    const test = harness();
    const update = vi.fn();
    render.mockReturnValue(update as never);
    const publishCard = vi.fn();
    test.series.followMapFrame = vi.fn((id: string | null) => { if (id) test.series.frameId = id; });
    test.series.load = async (_h, _f, view) => { await view.prepare?.(); view.onProgress({ frames: [] }, 8, false); };
    const session = createPointSession({
      ...test.options,
      publish: { ...test.options.publish, card: publishCard }
    });
    await session.open({ lat: 40, lon: -100 });
    update.mockClear();
    publishCard.mockClear();

    session.followMapFrame('f027');

    expect(test.series.followMapFrame).toHaveBeenCalledExactlyOnceWith('f027');
    expect(publishCard).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledExactlyOnceWith('f027', 'metric', 'f024', undefined, 0, 'paper');
    session.dispose();
  });
});
