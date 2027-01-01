import { waitFor } from '~tests/wait-for.js';
import { AUTO_MODEL_ID, ExpiredBuildError, type PinnedBuild } from '@av/client';
import type { Decision } from '@av/client/rollback';
import { mockDiscovery } from '~tests/forecast-fixture';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createForecastController, type ForecastApi } from './forecast-controller';

const BASE_MS = Date.parse('2026-10-30T10:00:00Z');

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeBuild(
  model: ModelId,
  buildId: string,
  options: {
    cycle?: string;
    expiresAtMs?: number;
    frameHours?: readonly number[];
    bounds?: readonly [number, number, number, number];
    rolledBackFrom?: readonly string[];
  } = {}
): PinnedBuild {
  const cycle = options.cycle ?? '2026-10-30T00:00:00Z';
  const expiresAtMs = options.expiresAtMs ?? BASE_MS + 3_600_000;
  const hours = options.frameHours ?? [10, 11, 12, 13];
  const bounds = options.bounds ?? [-180, -85, 180, 85];
  const frames = hours.map(hour => {
    const iso = `2026-10-30T${String(hour).padStart(2, '0')}:00:00Z`;
    return { id: `f${String(hour).padStart(3, '0')}`, validTime: iso, intervalStart: iso, intervalEnd: iso };
  });
  return {
    expiresAtMs,
    ...(options.rolledBackFrom ? { rolledBackFrom: options.rolledBackFrom } : {}),
    templates: {},
    manifest: {
      mapData: { sha256: 'a'.repeat(64), bytes: 1 },
      schemaVersion: 5,
      model,
      buildId,
      cycle,
      publishedAt: cycle,
      expiresAt: new Date(expiresAtMs).toISOString(),
      layers: ['usable-lift-agl', 'usable-lift-msl', 'star-rating'],
      frames,
      mapFrameCount: frames.length,
      surfaces: [{
        kind: 'native',
        layers: ['usable-lift-agl', 'usable-lift-msl', 'star-rating'],
        grid: {
          kind: 'regular-latlon',
          lat0: bounds[1],
          lon0: bounds[0],
          dx: (bounds[2] - bounds[0]) / 10,
          dy: (bounds[3] - bounds[1]) / 10,
          width: 11,
          height: 11
        }
      }],
      descriptors: {
        bounds: [...bounds] as [number, number, number, number],
        layers: {
          'usable-lift-agl': { label: 'Lift AGL' },
          'usable-lift-msl': { label: 'Lift MSL' },
          'star-rating': { label: 'Stars' }
        }
      }
    }
  } as unknown as PinnedBuild;
}

function createMockApi() {
  const catalog = vi.fn<ForecastApi['catalog']>();
  const latest = vi.fn<ForecastApi['latest']>();
  const run = vi.fn<ForecastApi['run']>();
  const sample = vi.fn<ForecastApi['sample']>().mockResolvedValue({
    frames: [{ id: 'f012', validTime: '2026-10-30T12:00:00Z', layers: { 'usable-lift-agl': { status: 'valid', value: 2 }, 'star-rating': { status: 'valid', value: 3 } } }]
  } as never);
  return { api: { ...mockDiscovery(catalog, latest), run, sample } satisfies ForecastApi, catalog, latest, run, sample };
}

describe('createForecastController (headless, zero DOM/Preact)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_MS);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves Auto, explicit model, and pinned run with gone-run fallback to latest', async () => {
    const clock = BASE_MS;
    const { api, catalog, latest, run } = createMockApi();
    const gfsBuild = makeBuild('gfs', '20261030T000000Z-gfs-1');
    const iconBuild = makeBuild('icon-eu', '20261030T000000Z-icon-1', { bounds: [-20, 30, 45, 70] });
    catalog.mockResolvedValue([
      { model: 'icon-eu', available: true, bounds: [-20, 30, 45, 70], cycle: '2026-10-30T00:00:00Z', latestBuildId: iconBuild.manifest.buildId },
      { model: 'gfs', available: true, bounds: [-180, -85, 180, 85], cycle: '2026-10-30T00:00:00Z', latestBuildId: gfsBuild.manifest.buildId }
    ]);
    latest.mockImplementation(async model => (model === 'icon-eu' ? iconBuild : gfsBuild));

    const ctrl = createForecastController({
      api,
      now: () => clock,
      point: () => ({ lat: 46.5, lon: 7.9 })
    });

    expect(await ctrl.load({ model: AUTO_MODEL_ID, run: null })).toBe(true);
    let st = ctrl.getState();
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.model).toBe(AUTO_MODEL_ID);
      expect(st.build.manifest.model).toBe('icon-eu');
      expect(st.frameId).toBe('f010');
      expect(st.requestedTime).toBe('2026-10-30T10:00:00Z');
    }

    // Pinned run that expired falls back to latest and records runFallbackNotice
    run.mockRejectedValueOnce(new ExpiredBuildError('2026-10-29T00:00:00Z'));
    expect(await ctrl.load({ model: 'gfs', run: '20261029T000000Z-gone', reset: true })).toBe(true);
    st = ctrl.getState();
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.model).toBe('gfs');
      expect(st.run).toBeNull();
      expect(st.build).toBe(gfsBuild);
      expect(st.runFallbackNotice).toBe('Linked GFS run expired — showing latest');
    }

    ctrl.dismissRunFallback();
    st = ctrl.getState();
    expect(st.kind === 'ready' && st.runFallbackNotice).toBeNull();

    // Outside coverage transitions cleanly to 'outside' and returns false
    catalog.mockResolvedValue([
      { model: 'icon-eu', available: true, bounds: [100, 10, 120, 20], cycle: '2026-10-30T00:00:00Z', latestBuildId: iconBuild.manifest.buildId }
    ]);
    await ctrl.checkNewRun(true);
    ctrl.reset({ model: AUTO_MODEL_ID, run: null });
    expect(await ctrl.load({ model: AUTO_MODEL_ID, run: null })).toBe(false);
    expect(ctrl.getState().kind).toBe('outside');

    ctrl.dispose();
  });

  it('owns build + frameId + requestedTime atomically across selectFrame, model switch, and offer acceptance', async () => {
    const { api, latest } = createMockApi();
    const gfsBuild = makeBuild('gfs', '20261030T000000Z-gfs-1', { frameHours: [10, 12, 14] });
    const iconBuild = makeBuild('icon-eu', '20261030T000000Z-icon-1', { frameHours: [10, 11, 12, 13] });
    latest.mockImplementation(async model => (model === 'icon-eu' ? iconBuild : gfsBuild));

    const ctrl = createForecastController({
      api,
      now: () => BASE_MS,
      point: () => ({ lat: 46.5, lon: 7.9 })
    });

    await ctrl.load({ model: 'icon-eu', run: null });
    ctrl.selectFrame('f013');
    let st = ctrl.getState();
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.frameId).toBe('f013');
      expect(st.requestedTime).toBe('2026-10-30T13:00:00Z');
    }

    // Switching to GFS (no 13:00Z) commits build with nearest offer (12:00Z) and keeps requestedTime
    await ctrl.load({ model: 'gfs', run: null });
    st = ctrl.getState();
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.build).toBe(gfsBuild);
      expect(st.frameId).toBeNull();
      expect(st.requestedTime).toBe('2026-10-30T13:00:00Z');
      expect(st.offer).toBe('2026-10-30T12:00:00Z');
    }

    const latestCallsBeforeAccept = latest.mock.calls.length;
    expect(await ctrl.load({ model: 'gfs', run: null, requestedTime: '2026-10-30T12:00:00Z' })).toBe(true);
    expect(latest.mock.calls.length).toBe(latestCallsBeforeAccept);
    st = ctrl.getState();
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.frameId).toBe('f012');
      expect(st.requestedTime).toBe('2026-10-30T12:00:00Z');
      expect(st.offer).toBeUndefined();
    }

    ctrl.dispose();
  });

  it('preserves active build and requestedTime on staged model switch failure and retries the failed target', async () => {
    const { api, latest } = createMockApi();
    const gfsBuild = makeBuild('gfs', '20261030T000000Z-gfs-1');
    const iconBuild = makeBuild('icon-eu', '20261030T000000Z-icon-1');
    latest.mockResolvedValueOnce(gfsBuild);

    const ctrl = createForecastController({ api, now: () => BASE_MS });

    await ctrl.load({ model: 'gfs', run: null });
    ctrl.selectFrame('f011');
    latest.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await ctrl.load({ model: 'icon-eu', run: null, requestedTime: '2026-10-30T13:00:00Z' })).toBe(false);

    let st = ctrl.getState();
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.model).toBe('gfs');
      expect(st.build).toBe(gfsBuild);
      expect(st.requestedTime).toBe('2026-10-30T11:00:00Z');
      expect(st.switchError?.model).toBe('icon-eu');
      expect(st.switchError?.unreachable).toBe(true);
    }

    latest.mockResolvedValueOnce(iconBuild);
    expect(await ctrl.retry()).toBe(true);
    st = ctrl.getState();
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.model).toBe('icon-eu');
      expect(st.build).toBe(iconBuild);
      expect(st.requestedTime).toBe('2026-10-30T11:00:00Z');
      expect(st.switchError).toBeNull();
    }

    ctrl.dispose();
  });

  it('aborts overlapping load() requests and ignores late-resolving or late-rejecting stale responses', async () => {
    const { api, latest } = createMockApi();
    const buildA = makeBuild('gfs', '20261030T000000Z-gfs-1');
    const buildB = makeBuild('icon-eu', '20261030T000000Z-icon-1');
    const buildC = makeBuild('rrfs', '20261030T000000Z-rrfs-1');
    const pendingB = deferred<PinnedBuild>();
    const pendingC = deferred<PinnedBuild>();
    const signals: AbortSignal[] = [];

    latest.mockImplementation((model, opts) => {
      if (opts?.signal) signals.push(opts.signal);
      if (model === 'gfs') return Promise.resolve(buildA);
      if (model === 'icon-eu') return pendingB.promise;
      return pendingC.promise;
    });

    const ctrl = createForecastController({ api, now: () => BASE_MS });
    await ctrl.load({ model: 'gfs', run: null });

    const loadB = ctrl.load({ model: 'icon-eu', run: null });
    const loadC = ctrl.load({ model: 'rrfs', run: null });

    // B's AbortSignal must be aborted when C starts
    expect(signals[1]?.aborted).toBe(true);
    expect(signals[2]?.aborted).toBe(false);

    pendingC.resolve(buildC);
    expect(await loadC).toBe(true);
    // Late resolution of stale B cannot overwrite committed C
    pendingB.resolve(buildB);
    expect(await loadB).toBe(false);

    let st = ctrl.getState();
    expect(st.kind === 'ready' && st.build).toBe(buildC);

    // Late rejection of a superseded request cannot overwrite committed C either
    const pendingD = deferred<PinnedBuild>();
    const pendingE = deferred<PinnedBuild>();
    latest.mockImplementationOnce(() => pendingD.promise).mockImplementationOnce(() => pendingE.promise);
    const loadD = ctrl.load({ model: 'icon-eu', run: null });
    const loadE = ctrl.load({ model: 'gfs', run: null });
    pendingE.resolve(buildA);
    expect(await loadE).toBe(true);
    pendingD.reject(new TypeError('stale network error'));
    expect(await loadD).toBe(false);

    st = ctrl.getState();
    expect(st.kind === 'ready' && st.build).toBe(buildA);
    expect(st.kind === 'ready' && st.switchError).toBeNull();

    ctrl.dispose();
  });

  it('re-checks expiry and withdrawal after async prepareBuild before emitting ready', async () => {
    let clock = BASE_MS;
    const { api, latest } = createMockApi();
    const expiring = makeBuild('gfs', '20261030T000000Z-gfs-exp', { expiresAtMs: BASE_MS + 30_000 });
    latest.mockResolvedValueOnce(expiring);

    const prepGate = deferred<'ok'>();
    const states: string[] = [];
    const ctrl = createForecastController({
      api,
      now: () => clock,
      prepareBuild: () => prepGate.promise
    });
    ctrl.subscribe(() => states.push(ctrl.getState().kind));

    const loading = ctrl.load({ model: 'gfs', run: null });
    await waitFor(() => expect(latest).toHaveBeenCalledTimes(1));

    // Build expires while prepareBuild is in flight
    clock = BASE_MS + 35_000;
    prepGate.resolve('ok');
    expect(await loading).toBe(false);
    expect(ctrl.getState().kind).toBe('expired');
    expect(states).not.toContain('ready');

    ctrl.dispose();
  });

  it('expires live builds via timer and auto-reloads latest, while keeping pinned runs expired', async () => {
    let clock = BASE_MS;
    const { api, latest, run } = createMockApi();
    const initial = makeBuild('gfs', '20261030T000000Z-gfs-1', { expiresAtMs: BASE_MS + 60_000 });
    const fresh = makeBuild('gfs', '20261030T060000Z-gfs-2', { cycle: '2026-10-30T06:00:00Z', expiresAtMs: BASE_MS + 3_600_000 });
    latest.mockResolvedValueOnce(initial).mockResolvedValueOnce(fresh);

    const ctrl = createForecastController({ api, now: () => clock });
    await ctrl.load({ model: 'gfs', run: null });
    const initialSnap = ctrl.getState();
    expect(initialSnap.kind === 'ready' && initialSnap.build).toBe(initial);

    clock = BASE_MS + 61_000;
    await vi.advanceTimersByTimeAsync(61_000);
    const reloaded = ctrl.getState();
    expect(reloaded.kind === 'ready' && reloaded.build).toBe(fresh);

    // Pinned run expires without auto-reloading
    const pinned = makeBuild('gfs', '20261030T000000Z-pinned', { expiresAtMs: clock + 30_000 });
    run.mockResolvedValueOnce(pinned);
    await ctrl.load({ model: 'gfs', run: pinned.manifest.buildId, reset: true });

    clock += 31_000;
    await vi.advanceTimersByTimeAsync(31_000);
    const st = ctrl.getState();
    expect(st.kind).toBe('expired');
    if (st.kind === 'expired') {
      expect(st.reason).toBe('expired');
      expect(st.refreshing).toBe(false);
    }
    expect(latest).toHaveBeenCalledTimes(2);

    ctrl.dispose();
  });

  it.each(['error', 'rejection'])('keeps a displaced launch withdrawn after a replacement preparation %s', async failure => {
    const { api, latest } = createMockApi();
    const b = { ...makeBuild('gfs', 'b'), rolledBackFrom: ['a'], activation: [1, 3] as [number, number] };
    const a = { ...makeBuild('gfs', 'a'), rolledBackFrom: ['b'], activation: [1, 4] as [number, number] };
    latest.mockResolvedValueOnce(b).mockResolvedValue(a);
    const prepareBuild = vi.fn<() => Promise<'ok' | { error: string }>>().mockResolvedValue('ok').mockResolvedValueOnce('ok');
    if (failure === 'error') prepareBuild.mockResolvedValueOnce({ error: 'network' });
    else prepareBuild.mockRejectedValueOnce(new TypeError('network'));
    const ctrl = createForecastController({ api, prepareBuild });
    expect(await ctrl.load({ model: 'gfs' })).toBe(true);
    expect(await ctrl.load({ model: 'gfs', replacing: 'b' })).toBe(false);
    expect(ctrl.getState()).toMatchObject({ kind: 'expired', reason: 'withdrawn', pending: null, refreshing: false, switchError: { replacing: 'b' } });
    expect(await ctrl.retry()).toBe(true);
    expect(ctrl.getState()).toMatchObject({ kind: 'ready', build: a });
    ctrl.dispose();
  });

  it('checks the device after preparing a launch and after a delayed poll', async () => {
    const { api, catalog, latest } = createMockApi();
    const expiry = BASE_MS + 3_600_000, a = makeBuild('gfs', 'a');
    const b = { ...makeBuild('gfs', 'b'), activation: [1, 3] as [number, number], rolledBackFrom: ['a'] };
    let disk: Decision[] = [['a', expiry, 'gfs', [1, 3], 'b'], ['b', expiry, 'gfs', [1, 3], 'b']];
    const readWithdrawals = vi.fn(async () => disk);
    const preparing = deferred<void>(), finish = deferred<'ok'>();
    const ctrl = createForecastController({
      api, readWithdrawals, prepareBuild: () => { preparing.resolve(); return finish.promise; }
    });
    catalog.mockResolvedValueOnce([]);
    await ctrl.checkNewRun();
    latest.mockResolvedValueOnce(b).mockResolvedValueOnce(a);
    const loading = ctrl.load({ model: 'gfs' });
    await preparing.promise;
    disk = [['b', expiry, 'gfs', [1, 4], 'a'], ['a', expiry, 'gfs', [1, 4], 'a']];
    finish.resolve('ok');
    expect(await loading).toBe(false);
    expect(readWithdrawals).toHaveBeenCalledTimes(2);
    expect(ctrl.getState()).toMatchObject({ kind: 'expired', reason: 'withdrawn' });
    expect(await ctrl.retry()).toBe(true);
    const answer = deferred<CatalogModelEntry[]>();
    catalog.mockReturnValueOnce(answer.promise);
    const poll = ctrl.checkNewRun();
    disk = [['a', expiry, 'gfs', [1, 5], 'b'], ['b', expiry, 'gfs', [1, 5], 'b']];
    answer.resolve([{ model: 'gfs', available: true, latestBuildId: 'a', rolledBackFrom: ['b'], activation: [1, 4] }]);
    await poll;
    expect(ctrl.getState()).toMatchObject({ kind: 'expired', reason: 'withdrawn', build: a });
    ctrl.dispose();
  });

  it.each(['network', 'device'])('accepts Latest when the same launch build returns via %s', async source => {
    const { api, catalog, latest } = createMockApi();
    const disk: Decision[] = [];
    const ctrl = createForecastController({ api, readWithdrawals: async () => disk });
    const b = makeBuild('gfs', 'b');
    latest.mockResolvedValueOnce(b).mockResolvedValueOnce(b)
      .mockResolvedValueOnce(source === 'network' ? { ...b, rolledBackFrom: ['a'], activation: [1, 3] } : { ...b, fromDevice: true });
    expect(await ctrl.load({ model: 'gfs' })).toBe(true);
    catalog.mockResolvedValueOnce([{ model: 'gfs', available: true, latestBuildId: 'a', rolledBackFrom: ['b'], activation: [1, 2] }]);
    await ctrl.checkNewRun();
    expect(ctrl.getState()).toMatchObject({ kind: 'expired', reason: 'withdrawn' });
    const request = { model: 'gfs', run: null, replacing: 'b' };
    expect(await ctrl.load(request)).toBe(false);
    if (source === 'device') disk.push(['b', BASE_MS + 3_600_000, 'gfs', [1, 3], 'b']);
    expect(await ctrl.load(request)).toBe(true);
    expect(ctrl.getState()).toMatchObject({ kind: 'ready', build: b });
    ctrl.dispose();
  });

  it('keeps a restored launch over a late device snapshot, then rejects a stale latest after a newer withdrawal', async () => {
    const { api, catalog, latest } = createMockApi();
    const stored = deferred<Decision[]>(), expiry = BASE_MS + 3_600_000;
    const readWithdrawals = vi.fn<() => Promise<Decision[]>>().mockReturnValueOnce(stored.promise).mockResolvedValue([]);
    const ctrl = createForecastController({ api, readWithdrawals });
    const a = makeBuild('gfs', 'a'), b = { ...makeBuild('gfs', 'b'), activation: [1, 3] as [number, number], rolledBackFrom: ['a'] };
    const row = { model: 'gfs', available: true, latestBuildId: 'a', rolledBackFrom: ['b'] };
    catalog.mockResolvedValueOnce([{ ...row, activation: [1, 2] }]).mockResolvedValueOnce([{ ...row, activation: [1, 4] }]);
    latest.mockResolvedValueOnce(b).mockResolvedValueOnce(b).mockResolvedValueOnce(a);
    const poll = ctrl.checkNewRun();
    await vi.advanceTimersByTimeAsync(0);
    expect(await ctrl.load({ model: 'gfs' })).toBe(true);
    stored.resolve([['b', expiry, 'gfs', [1, 2], 'a'], ['a', expiry, 'gfs', [1, 2], 'a']]);
    await poll;
    expect(ctrl.getState()).toMatchObject({ kind: 'ready', build: b });
    expect(ctrl.withdrawn.get('a')).toBe('b');
    await ctrl.checkNewRun();
    expect(ctrl.getState()).toMatchObject({ kind: 'expired', reason: 'withdrawn' });
    expect(await ctrl.retry()).toBe(false);
    expect(await ctrl.retry()).toBe(true);
    expect(ctrl.getState()).toMatchObject({ kind: 'ready', build: a });
    ctrl.dispose();
  });

  it('suppresses background polls while hidden, refreshes on online/visibilitychange, and applies readWithdrawals', async () => {
    const clock = BASE_MS;
    let hidden = true;
    let isOnline = false;
    const target = new EventTarget();
    const { api, catalog, latest } = createMockApi();
    const build1 = makeBuild('gfs', '20261030T000000Z-gfs-1', { expiresAtMs: BASE_MS + 3_600_000 });
    const readWithdrawals = vi.fn<() => Promise<Decision[] | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([[build1.manifest.buildId, build1.expiresAtMs, 'gfs', undefined, '20261029T180000Z-gfs-0']]);

    catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: '2026-10-30T00:00:00Z', latestBuildId: build1.manifest.buildId }]);
    latest.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const ctrl = createForecastController({
      api,
      now: () => clock,
      readWithdrawals,
      lifecycle: {
        targets: [target],
        isHidden: () => hidden,
        isOnline: () => isOnline
      }
    });
    ctrl.setPolling(true);
    await waitFor(() => expect(catalog).toHaveBeenCalledTimes(1));

    // Hidden suppresses non-forced checkNewRun and visibilitychange
    expect(await ctrl.checkNewRun(false)).toBe(false);
    target.dispatchEvent(new Event('visibilitychange'));
    expect(catalog).toHaveBeenCalledTimes(1);

    // Initial load fails offline -> unreachable error
    expect(await ctrl.load({ model: 'gfs', run: null })).toBe(false);
    const errState = ctrl.getState();
    expect(errState.kind === 'error' && errState.unreachable).toBe(true);

    // Coming online retries automatically
    isOnline = true;
    hidden = false;
    latest.mockResolvedValueOnce(build1);
    target.dispatchEvent(new Event('online'));
    await waitFor(() => expect(ctrl.getState().kind === 'expired' || ctrl.getState().kind === 'ready').toBe(true));

    // Device withdrawal from readWithdrawals marks build1 withdrawn even when catalog didn't list rolledBackFrom
    await waitFor(() => expect(ctrl.getState().kind).toBe('expired'));
    const withdrawnState = ctrl.getState();
    expect(withdrawnState.kind === 'expired' && withdrawnState.reason).toBe('withdrawn');
    expect(ctrl.withdrawn.get(build1.manifest.buildId)).toBe('20261029T180000Z-gfs-0');

    ctrl.dispose();
  });

  it('offers newer runs on checkNewRun and guards replacing loads against lagging latest', async () => {
    const clock = BASE_MS;
    const { api, catalog, latest } = createMockApi();
    const older = makeBuild('gfs', '20261030T000000Z-gfs-1', { cycle: '2026-10-30T00:00:00Z' });
    const newer = makeBuild('gfs', '20261030T060000Z-gfs-2', { cycle: '2026-10-30T06:00:00Z' });

    latest.mockResolvedValueOnce(older);
    const ctrl = createForecastController({ api, now: () => clock });

    await ctrl.load({ model: 'gfs', run: null });
    const newerCatalog: CatalogModelEntry = { model: 'gfs', available: true, cycle: newer.manifest.cycle, latestBuildId: newer.manifest.buildId };
    catalog.mockResolvedValueOnce([newerCatalog]);

    expect(await ctrl.checkNewRun(true)).toBe(true);
    let st = ctrl.getState();
    expect(st.kind === 'ready' && st.newRun).toBe('New');

    // Lagging latest fails replacing load with 'Run not ready' and keeps older build
    latest.mockResolvedValueOnce(older);
    expect(await ctrl.load({ model: 'gfs', run: null, replacing: older.manifest.buildId })).toBe(false);
    st = ctrl.getState();
    expect(st.kind === 'ready' && st.build).toBe(older);
    expect(st.kind === 'ready' && st.switchError?.message).toBe('Run not ready');

    // Once latest catches up, retry adopts the newer build and clears the offer
    latest.mockResolvedValueOnce(newer);
    expect(await ctrl.retry()).toBe(true);
    st = ctrl.getState();
    expect(st.kind === 'ready' && st.build).toBe(newer);
    expect(st.kind === 'ready' && st.newRun).toBeNull();

    ctrl.dispose();
  });

  it('tracks timeRequested separately from requestedTime: keeps shown hour if present, falls back to defaultTime overnight, and offers consent only when asked (#1951)', async () => {
    let clock = BASE_MS;
    const { api, latest } = createMockApi();
    const day1Build = makeBuild('gfs', '20261030T000000Z-gfs-1', {
      cycle: '2026-10-30T00:00:00Z',
      expiresAtMs: BASE_MS + 12 * 3_600_000,
      frameHours: [10, 11, 12, 13]
    });
    const sameDayRun = makeBuild('gfs', '20261030T060000Z-gfs-2', {
      cycle: '2026-10-30T06:00:00Z',
      expiresAtMs: BASE_MS + 18 * 3_600_000,
      frameHours: [11, 12, 13, 14]
    });
    const day2Base = makeBuild('gfs', '20261031T000000Z-gfs-3', {
      cycle: '2026-10-31T00:00:00Z',
      expiresAtMs: BASE_MS + 48 * 3_600_000
    });
    const day2Frames = [2, 11, 12, 13].map(h => {
      const iso = `2026-10-31T${String(h).padStart(2, '0')}:00:00Z`;
      return { id: `f${String(h).padStart(3, '0')}`, validTime: iso, intervalStart: iso, intervalEnd: iso };
    });
    const day2Build = { ...day2Base, manifest: { ...day2Base.manifest, frames: day2Frames, mapFrameCount: day2Frames.length } } as PinnedBuild;

    latest.mockResolvedValueOnce(day1Build);
    const ctrl = createForecastController({
      api,
      now: () => clock,
      defaultTime: ms => (ms < Date.parse('2026-10-31T00:00:00Z') ? '2026-10-30T12:00:00Z' : '2026-10-31T12:00:00Z')
    });

    // Initial load without requestedTime picks default hour and leaves timeRequested false
    expect(await ctrl.load({ model: 'gfs', run: null })).toBe(true);
    let st = ctrl.getState();
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.frameId).toBe('f012');
      expect(st.requestedTime).toBe('2026-10-30T12:00:00Z');
      expect(st.timeRequested).toBe(false);
      expect(st.offer).toBeUndefined();
    }

    // Same-day Update keeps the shown hour when present in the new run and keeps timeRequested false
    latest.mockResolvedValueOnce(sameDayRun);
    expect(await ctrl.load({ model: 'gfs', run: null, replacing: day1Build.manifest.buildId })).toBe(true);
    st = ctrl.getState();
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.frameId).toBe('f012');
      expect(st.requestedTime).toBe('2026-10-30T12:00:00Z');
      expect(st.timeRequested).toBe(false);
      expect(st.offer).toBeUndefined();
    }

    // Overnight Update when shown hour is gone opens Day 2's default hour without an unavailable offer
    clock = Date.parse('2026-10-31T07:00:00Z');
    latest.mockResolvedValueOnce(day2Build);
    expect(await ctrl.load({ model: 'gfs', run: null, replacing: sameDayRun.manifest.buildId })).toBe(true);
    st = ctrl.getState();
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.frameId).toBe('f012');
      expect(st.requestedTime).toBe('2026-10-31T12:00:00Z');
      expect(st.timeRequested).toBe(false);
      expect(st.offer).toBeUndefined();
    }

    // Picking an hour marks timeRequested true; switching to a run lacking it produces an offer
    ctrl.selectFrame('f013');
    st = ctrl.getState();
    expect(st.kind === 'ready' && st.timeRequested).toBe(true);
    latest.mockResolvedValueOnce(day1Build);
    clock = BASE_MS;
    expect(await ctrl.load({ model: 'icon-eu', run: null })).toBe(true);
    st = ctrl.getState();
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.frameId).toBeNull();
      expect(st.requestedTime).toBe('2026-10-31T13:00:00Z');
      expect(st.timeRequested).toBe(true);
      expect(st.offer).toBe('2026-10-30T13:00:00Z');
    }

    ctrl.dispose();
  });

  it.each(['online', 'visibilitychange'] as const)('reloads an expired live run by itself on %s after an offline expiry', async event => {
    let clock = BASE_MS;
    let hidden = false;
    const target = new EventTarget();
    const { api, catalog, latest } = createMockApi();
    const initial = makeBuild('gfs', '20261030T000000Z-gfs-1', { expiresAtMs: BASE_MS + 60_000 });
    const fresh = makeBuild('gfs', '20261030T060000Z-gfs-2', { cycle: '2026-10-30T06:00:00Z', expiresAtMs: BASE_MS + 3_600_000 });
    catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: fresh.manifest.cycle, latestBuildId: fresh.manifest.buildId }]);
    latest
      .mockResolvedValueOnce(initial)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(fresh);

    const ctrl = createForecastController({
      api,
      now: () => clock,
      lifecycle: { targets: [target], isHidden: () => hidden }
    });
    ctrl.setPolling(true);

    expect(await ctrl.load({ model: 'gfs', run: null })).toBe(true);
    clock = BASE_MS + 61_000;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(ctrl.getState()).toMatchObject({ kind: 'expired', reason: 'expired', refreshing: false });
    expect(latest).toHaveBeenCalledTimes(2);

    // Hidden page sends nothing
    hidden = true;
    target.dispatchEvent(new Event(event));
    await vi.advanceTimersByTimeAsync(0);
    expect(latest).toHaveBeenCalledTimes(2);
    expect(ctrl.getState().kind).toBe('expired');

    // Visible page reloads automatically when the link or tab returns
    hidden = false;
    target.dispatchEvent(new Event(event));
    await waitFor(() => expect(ctrl.getState()).toMatchObject({ kind: 'ready', build: fresh }));
    expect(latest).toHaveBeenCalledTimes(3);

    ctrl.dispose();
  });

  it('drops a prior switchError on expiry and reloads the model on screen', async () => {
    let clock = BASE_MS;
    const { api, latest } = createMockApi();
    const initial = makeBuild('gfs', '20261030T000000Z-gfs-1', { expiresAtMs: BASE_MS + 60_000 });
    const fresh = makeBuild('gfs', '20261030T060000Z-gfs-2', { cycle: '2026-10-30T06:00:00Z', expiresAtMs: BASE_MS + 3_600_000 });
    latest
      .mockResolvedValueOnce(initial)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(fresh);

    const ctrl = createForecastController({ api, now: () => clock });
    expect(await ctrl.load({ model: 'gfs', run: null })).toBe(true);
    expect(await ctrl.load({ model: 'icon-eu', run: null })).toBe(false);
    expect(ctrl.getState()).toMatchObject({ kind: 'ready', model: 'gfs', switchError: { model: 'icon-eu' } });

    clock = BASE_MS + 61_000;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(ctrl.getState()).toMatchObject({ kind: 'ready', model: 'gfs', build: fresh, switchError: null });
    expect(latest.mock.calls.map(([m]) => m)).toEqual(['gfs', 'icon-eu', 'gfs']);

    ctrl.dispose();
  });

  it('leaves an expired pinned run expired when the link returns', async () => {
    let clock = BASE_MS;
    const target = new EventTarget();
    const { api, latest, run } = createMockApi();
    const pinned = makeBuild('gfs', '20261030T000000Z-pinned', { expiresAtMs: BASE_MS + 30_000 });
    run.mockResolvedValue(pinned);
    const ctrl = createForecastController({ api, now: () => clock, lifecycle: { targets: [target], isHidden: () => false } });
    ctrl.setPolling(true);
    expect(await ctrl.load({ model: 'gfs', run: pinned.manifest.buildId })).toBe(true);
    clock = BASE_MS + 31_000;
    await vi.advanceTimersByTimeAsync(31_000);

    for (const event of ['online', 'visibilitychange', 'pageshow']) target.dispatchEvent(new Event(event));
    await vi.advanceTimersByTimeAsync(0);
    expect(ctrl.getState()).toMatchObject({ kind: 'expired', reason: 'expired', run: pinned.manifest.buildId });
    expect(run).toHaveBeenCalledTimes(1);
    expect(latest).not.toHaveBeenCalled();

    ctrl.dispose();
  });

  it('repeats a switch that failed after the expiry when the link returns', async () => {
    let clock = BASE_MS;
    const target = new EventTarget();
    const { api, latest } = createMockApi();
    const initial = makeBuild('gfs', '20261030T000000Z-gfs-1', { expiresAtMs: BASE_MS + 60_000 });
    const icon = makeBuild('icon-eu', '20261030T060000Z-icon-eu-1', { cycle: '2026-10-30T06:00:00Z', expiresAtMs: BASE_MS + 3_600_000 });
    latest
      .mockResolvedValueOnce(initial)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(icon);

    const ctrl = createForecastController({ api, now: () => clock, lifecycle: { targets: [target], isHidden: () => false } });
    ctrl.setPolling(true);
    expect(await ctrl.load({ model: 'gfs', run: null })).toBe(true);
    clock = BASE_MS + 61_000;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(await ctrl.load({ model: 'icon-eu', run: null })).toBe(false);
    expect(ctrl.getState()).toMatchObject({ kind: 'expired', model: 'gfs', switchError: { model: 'icon-eu' } });

    target.dispatchEvent(new Event('online'));
    await waitFor(() => expect(ctrl.getState()).toMatchObject({ kind: 'ready', model: 'icon-eu', build: icon }));
    expect(latest.mock.calls.map(([m]) => m)).toEqual(['gfs', 'gfs', 'icon-eu', 'icon-eu']);

    ctrl.dispose();
  });
});
