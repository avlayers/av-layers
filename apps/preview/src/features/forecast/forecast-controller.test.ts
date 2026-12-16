import { AUTO_MODEL_ID, ExpiredBuildError, type PinnedBuild } from '@av/client';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createForecastController, type ForecastApi } from './forecast-controller';

const BASE_MS = Date.parse('2026-10-30T10:00:00Z');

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
    return {
      id: `f${String(hour).padStart(3, '0')}`,
      validTime: iso,
      intervalStart: iso,
      intervalEnd: iso
    };
  });
  return {
    expiresAtMs,
    ...(options.rolledBackFrom ? { rolledBackFrom: options.rolledBackFrom } : {}),
    templates: {
      'usable-lift-agl': 'https://api.test/tiles/{z}/{x}/{y}.png',
      'usable-lift-msl': 'https://api.test/tiles/{z}/{x}/{y}.png'
    },
    manifest: {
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
  return { api: { catalog, latest, run, sample } satisfies ForecastApi, catalog, latest, run, sample };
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

    // Auto picks finest covering model (icon-eu)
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

    // Dismiss clears fallback notice
    ctrl.dismissRunFallback();
    st = ctrl.getState();
    expect(st.kind === 'ready' && st.runFallbackNotice).toBeNull();

    // Outside coverage transitions cleanly to 'outside'
    catalog.mockResolvedValue([
      { model: 'icon-eu', available: true, bounds: [100, 10, 120, 20], cycle: '2026-10-30T00:00:00Z', latestBuildId: iconBuild.manifest.buildId }
    ]);
    await ctrl.checkNewRun(true);
    ctrl.reset({ model: AUTO_MODEL_ID, run: null });
    expect(await ctrl.load({ model: AUTO_MODEL_ID, run: null })).toBe(true);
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
    // User scrubs to 13:00Z
    ctrl.selectFrame('f013');
    let st = ctrl.getState();
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.frameId).toBe('f013');
      expect(st.requestedTime).toBe('2026-10-30T13:00:00Z');
    }

    // Switching to GFS (which has 10, 12, 14 — no 13:00Z) commits build with nearest offer (12:00Z) and keeps requestedTime
    await ctrl.load({ model: 'gfs', run: null });
    st = ctrl.getState();
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.build).toBe(gfsBuild);
      expect(st.frameId).toBeNull();
      expect(st.requestedTime).toBe('2026-10-30T13:00:00Z');
      expect(st.offer).toBe('2026-10-30T12:00:00Z');
    }

    // Accepting the offer reuses the live GFS build without re-fetching latest
    const latestCallsBeforeAccept = latest.mock.calls.length;
    expect(await ctrl.acceptOffer()).toBe(true);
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

  it('preserves active build on staged model switch failure and retries the failed target', async () => {
    const { api, latest } = createMockApi();
    const gfsBuild = makeBuild('gfs', '20261030T000000Z-gfs-1');
    const iconBuild = makeBuild('icon-eu', '20261030T000000Z-icon-1');
    latest.mockResolvedValueOnce(gfsBuild);

    const ctrl = createForecastController({
      api,
      now: () => BASE_MS
    });

    await ctrl.load({ model: 'gfs', run: null });
    latest.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await ctrl.load({ model: 'icon-eu', run: null })).toBe(false);

    let st = ctrl.getState();
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.model).toBe('gfs');
      expect(st.build).toBe(gfsBuild);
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
      expect(st.switchError).toBeNull();
    }

    ctrl.dispose();
  });

  it('expires live builds via timer and auto-reloads latest, while keeping pinned runs expired', async () => {
    let clock = BASE_MS;
    const { api, latest, run } = createMockApi();
    const initial = makeBuild('gfs', '20261030T000000Z-gfs-1', { expiresAtMs: BASE_MS + 60_000 });
    const fresh = makeBuild('gfs', '20261030T060000Z-gfs-2', { cycle: '2026-10-30T06:00:00Z', expiresAtMs: BASE_MS + 3_600_000 });
    latest.mockResolvedValueOnce(initial).mockResolvedValueOnce(fresh);

    const ctrl = createForecastController({
      api,
      now: () => clock
    });

    await ctrl.load({ model: 'gfs', run: null });
    expect(ctrl.build).toBe(initial);

    // Advance past expiry -> timer fires, transitions through expired, and auto-reloads fresh build
    clock = BASE_MS + 61_000;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(ctrl.getState().kind).toBe('ready');
    expect(ctrl.build).toBe(fresh);

    // Pinned run expires without auto-reloading
    const pinned = makeBuild('gfs', '20261030T000000Z-pinned', { expiresAtMs: clock + 30_000 });
    run.mockResolvedValueOnce(pinned);
    await ctrl.load({ model: 'gfs', run: pinned.manifest.buildId, reset: true });
    expect(ctrl.build).toBe(pinned);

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

  it('refreshes on visibilitychange/online events and marks withdrawn builds expired', async () => {
    const clock = BASE_MS;
    let hidden = false;
    let isOnline = false;
    const target = new EventTarget();
    const { api, catalog, latest } = createMockApi();
    const build1 = makeBuild('gfs', '20261030T000000Z-gfs-1', { expiresAtMs: BASE_MS + 3_600_000 });

    catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: '2026-10-30T00:00:00Z', latestBuildId: build1.manifest.buildId }]);
    latest.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const ctrl = createForecastController({
      api,
      now: () => clock,
      autoPoll: true,
      lifecycle: {
        targets: [target],
        isHidden: () => hidden,
        isOnline: () => isOnline
      }
    });

    // Initial load fails offline -> unreachable error
    expect(await ctrl.load({ model: 'gfs', run: null })).toBe(false);
    const errState = ctrl.getState();
    expect(errState.kind).toBe('error');
    expect(errState.kind === 'error' && errState.unreachable).toBe(true);

    // Coming online retries automatically
    isOnline = true;
    latest.mockResolvedValueOnce(build1);
    target.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(ctrl.getState().kind).toBe('ready'));
    expect(ctrl.build).toBe(build1);

    // Visibility resume reads catalog with rollback withdrawing build1 -> transitions to expired/withdrawn
    const restored: CatalogModelEntry = {
      model: 'gfs',
      available: true,
      cycle: '2026-10-29T18:00:00Z',
      latestBuildId: '20261029T180000Z-gfs-0',
      rolledBackFrom: [build1.manifest.buildId]
    };
    catalog.mockResolvedValueOnce([restored]);
    hidden = false;
    target.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(ctrl.getState().kind).toBe('expired'));
    const withdrawnState = ctrl.getState();
    expect(withdrawnState.kind === 'expired' && withdrawnState.reason).toBe('withdrawn');

    ctrl.dispose();
  });

  it('offers newer runs on checkNewRun and guards replacing loads against lagging latest', async () => {
    const clock = BASE_MS;
    const { api, catalog, latest } = createMockApi();
    const older = makeBuild('gfs', '20261030T000000Z-gfs-1', { cycle: '2026-10-30T00:00:00Z' });
    const newer = makeBuild('gfs', '20261030T060000Z-gfs-2', { cycle: '2026-10-30T06:00:00Z' });

    latest.mockResolvedValueOnce(older);
    const ctrl = createForecastController({
      api,
      now: () => clock
    });

    await ctrl.load({ model: 'gfs', run: null });
    catalog.mockResolvedValueOnce([{ model: 'gfs', available: true, cycle: newer.manifest.cycle, latestBuildId: newer.manifest.buildId }]);

    expect(await ctrl.checkNewRun(true)).toBe(true);
    let st = ctrl.getState();
    expect(st.kind).toBe('ready');
    if (st.kind === 'ready') {
      expect(st.newRun?.kind).toBe('New');
      expect(st.newRun?.label).toBe('New GFS run');
      expect(st.newRun?.state).toBe('offered');
    }

    // If latest still lags behind catalog, replacing load rejects with 'Run not ready' and keeps older build
    latest.mockResolvedValueOnce(older);
    expect(await ctrl.load({ model: 'gfs', run: null, replacing: older.manifest.buildId })).toBe(false);
    expect(ctrl.build).toBe(older);
    st = ctrl.getState();
    expect(st.kind === 'ready' && st.switchError?.message).toBe('Run not ready');

    // Once latest catches up, retry adopts the newer build and clears the offer
    latest.mockResolvedValueOnce(newer);
    expect(await ctrl.retry()).toBe(true);
    expect(ctrl.build).toBe(newer);
    st = ctrl.getState();
    expect(st.kind === 'ready' && st.newRun).toBeNull();

    ctrl.dispose();
  });
});
