import { waitFor } from '~tests/wait-for.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient, PinnedBuild } from '@av/client';
import type { Decision } from '@av/client/rollback';
import { renderedFrames } from '@av/contracts/publication';
import { deferred } from '~tests/client-fetch';
import { fixtureBuild, mockDiscovery } from '~tests/forecast-fixture';
import type { PreviewIntent } from '../../stores/app-store';
import type { ForecastSelection } from './forecast-model';
import { createForecastSession } from './forecast-session';

const mocks = vi.hoisted(() => ({ resolveAutoBuild: vi.fn(), deviceWithdrawals: vi.fn<() => Promise<Decision[]> | undefined>() }));
vi.mock('../packs/pack-flag', () => ({ deviceWithdrawals: mocks.deviceWithdrawals }));
vi.mock('@av/client', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/client')>();
  return { ...actual, resolveAutoBuild: mocks.resolveAutoBuild };
});

function build(buildId?: string) {
  return fixtureBuild({ expiresAt: new Date(Date.now() + 86_400_000).toISOString(), createdAt: new Date().toISOString(), ...buildId ? { buildId } : {} });
}

function harness(handoff?: Parameters<typeof createForecastSession>[0]['handoff'] & { model: string }, bounds?: Parameters<typeof createForecastSession>[0]['bounds']) {
  const builds = [build(), build()];
  const calls: string[] = [];
  const intent: PreviewIntent = {
    model: 'gfs', reference: 'agl', customLayer: null, requestedLayer: null, opacity: 0.5, opacityChoices: {}, units: { system: 'metric' },
    theme: 'stone',
    liftVisible: true, ridge: false, ridgeHatches: false, cloudsVisible: true, rainVisible: true, isobarsVisible: false, convergenceLinesVisible: false, ascentOnly: false, airspaceVisible: false, sitesVisible: true, satelliteVisible: false, satelliteActive: false, satelliteSeason: 'base', terrainWave: true, peeking: false,
    windStyle: 'trails', windVisible: true, windPaused: false,
    windHeight: 'surface', fixedWindHeight: 0, pointHorizon: 'day', pointViewMode: '1d', windgramTheme: 'paper', requestedTime: null
  };
  let current = { ...intent };
  let center = { lat: 40, lon: -100 };
  let globe = false;
  const latest = vi.fn(async (model: string) => { calls.push(model); return builds[0]!; });
  const run = vi.fn(async (_model: string, _buildId: string) => builds[0]!);
  const catalog = vi.fn(async () => [] as { model: string; available: boolean; cycle?: string; latestBuildId?: string; rolledBackFrom?: string[]; activation?: [number, number]; outlookFrames?: number }[]);
  const sample = vi.fn(async (_build: unknown, req: { layers: readonly string[] }) => ({
    frames: [{ layers: Object.fromEntries(req.layers.map(id => [id, { status: 'valid' }])) }]
  }));
  const discovery = mockDiscovery(catalog, latest);
  if (handoff) {
    const observe = (result: PinnedBuild | Awaited<ReturnType<typeof catalog>>) => {
      if (Array.isArray(result)) {
        for (const row of result) if (row.available) discovery.rollbacks.observe(row, Date.now());
      } else if (!result.fromDevice) discovery.rollbacks.observe({ model: result.manifest.model, latestBuildId: result.manifest.buildId, rolledBackFrom: result.rolledBackFrom, activation: result.activation }, Date.now());
    };
    handoff.result.then(observe, () => undefined);
    for (const result of handoff.latest?.values() ?? []) result.then(observe, () => undefined);
  }
  let forecast: ForecastSelection = { build: null, expired: false, selectedFrame: null, pendingModel: null };
  const session = createForecastSession({
    forecast: () => forecast,
    api: { ...discovery, run, sample } as unknown as ApiClient, handoff,
    writer: {
      forecast: update => { forecast = { ...forecast, ...update }; calls.push(`forecast:${JSON.stringify(update)}`); },
      intent: update => { current = { ...current, ...update, units: update.units ? (typeof update.units === 'string' ? { system: update.units } : update.units) : current.units }; calls.push(`intent:${JSON.stringify(update)}`); },
      notices: update => { calls.push(`notices:${JSON.stringify(update)}`); }
    },
    intent: () => current,
    center: () => center, bounds,
    globe: () => globe,
    mapFailed: () => false,
    aborted: () => false,
    now: () => Date.now(),
    hooks: {
      onLoading: model => calls.push(`loading:${model}`),
      onBuild: (next, frame, resolved) => calls.push(`build:${next.manifest.buildId}:${frame}:${resolved}`),
      onSameBuild: frame => calls.push(`same:${frame}`),
      onCleared: message => calls.push(`cleared:${message}`),
      onExpired: () => calls.push('expired'),
      onUrl: mode => calls.push(`url:${mode}`),
      watchExpiry: () => () => undefined,
      startTimer: () => calls.push('timer:start'),
      stopTimer: () => calls.push('timer:stop')
    }
  });
  return {
    session, calls, latest, run, catalog, sample, builds, setRun: (requestedRun: string | null) => { current = { ...current, requestedRun }; }, setLayer: (requestedLayer: PreviewIntent['requestedLayer']) => { current = { ...current, requestedLayer }; }, current: () => current,
    setCenter(next: typeof center) { center = next; },
    setGlobe(next: boolean) { globe = next; }
  };
}

describe('forecast session', () => {
  it('loads a manual model and commits its selected frame and time', async () => {
    const test = harness();
    await test.session.load('gfs');
    const frame = renderedFrames(test.builds[0]!.manifest).at(-1)!;
    expect([test.session.build, test.session.selectedFrame, test.current().requestedTime, test.session.pendingModel])
      .toEqual([test.builds[0], frame.id, frame.validTime, null]);
    expect(test.calls.some(call => call.startsWith('build:'))).toBe(true);
    expect(test.calls).toContain('url:replace');
  });

  it('keeps a requested hour a model does not reach, so switching back returns to it', async () => {
    const test = harness(), hour = 3_600_000, cycle = Math.floor(Date.now() / hour) * hour, iso = (ms: number) => new Date(ms).toISOString();
    const reaching = (hours: number) => fixtureBuild({ cycle: iso(cycle), createdAt: iso(Date.now()), expiresAt: iso(Date.now() + 86_400_000),
      frames: Array.from({ length: hours / 3 }, (_, index) => { const at = cycle + (index + 1) * 3 * hour; return { id: `f${String((index + 1) * 3).padStart(3, '0')}`, validTime: iso(at), intervalStart: iso(at - 3 * hour), intervalEnd: iso(at) }; }) });
    const long = reaching(120), short = reaching(48), requested = iso(cycle + 90 * hour);
    test.latest.mockResolvedValueOnce(long).mockResolvedValueOnce(short).mockResolvedValueOnce(long);
    await test.session.load('icon-eu'); test.session.commitFrame('f090', requested);
    await test.session.load('rrfs');
    expect([test.session.selectedFrame, test.current().requestedTime]).toEqual(['f048', requested]);
    await test.session.load('icon-eu');
    expect([test.session.selectedFrame, test.current().requestedTime]).toEqual(['f090', requested]);
    // A past request survives while the new model shows its nearest frame.
    test.latest.mockResolvedValueOnce(long);
    test.session.commitFrame('f090', iso(cycle - 30 * hour));
    await test.session.load('gfs');
    expect(test.current().requestedTime).toBe(iso(cycle - 30 * hour));
    expect(test.session.selectedFrame).toBe(long.manifest.frames[0]!.id);
  });

  it('ignores a stale completion after a newer load starts', async () => {
    const test = harness();
    let resolveFirst!: (value: unknown) => void;
    const first = new Promise(resolve => { resolveFirst = resolve; });
    test.latest.mockImplementationOnce(async () => first as never);
    const stale = test.session.load('gfs');
    const fresh = test.session.load('icon-eu');
    resolveFirst(test.builds[0]);
    await stale; await fresh;
    expect(test.session.build).toBe(test.builds[0]);
    expect(test.session.pendingModel).toBeNull();
  });

  it('expires an overdue build and stops its timer', async () => {
    const test = harness();
    await test.session.load('gfs');
    test.calls.length = 0;
    const overdue = fixtureBuild({ expiresAt: new Date(Date.now() - 1_000).toISOString(), createdAt: new Date(Date.now() - 2_000).toISOString() });
    test.session.expire();
    expect(test.calls).toContain('expired');
    expect(test.session.expired).toBe(true);
    expect(overdue).toBeDefined();
  });

  it('loads the latest run when the build shown expires, and keeps a pinned run expired', async () => {
    const test = harness();
    await test.session.load('gfs');
    test.latest.mockClear();
    test.session.expire();
    await waitFor(() => expect(test.session.build).toBe(test.builds[0]));
    expect(test.latest).toHaveBeenCalledWith('gfs', expect.anything());
    expect(test.session.expired).toBe(false);

    const pinned = harness();
    pinned.setRun(pinned.builds[0]!.manifest.buildId);
    await pinned.session.load('gfs');
    pinned.run.mockClear(); pinned.latest.mockClear();
    pinned.session.expire();
    await Promise.resolve();
    expect([pinned.run.mock.calls.length, pinned.latest.mock.calls.length, pinned.session.expired]).toEqual([0, 0, true]);
  });

  it.each(['auto', 'gfs'] as const)('reports a failed first %s load as offline when disconnected', async model => {
    const test = harness();
    test.latest.mockRejectedValue(new TypeError('Failed to fetch'));
    mocks.resolveAutoBuild.mockReset().mockImplementation(async (api: Pick<ApiClient, 'latest'>) => api.latest('gfs').then(() => null, () => null));
    vi.stubGlobal('navigator', { onLine: false });
    try {
      await test.session.load(model);
      expect(test.calls).toContain('cleared:Offline');
    } finally { vi.unstubAllGlobals(); }
  });

  it('names an unreachable server plainly and loads again on retry, only after such a failure', async () => {
    const test = harness();
    test.latest.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await test.session.load('gfs');
    expect(test.calls).toContain("cleared:Can't reach the forecast server");
    test.session.retry();
    await waitFor(() => expect(test.session.build).toBe(test.builds[0]));
    test.latest.mockClear();
    test.session.retry();
    expect(test.latest).not.toHaveBeenCalled();

    const broken = harness();
    broken.latest.mockRejectedValueOnce(new Error('bad payload'));
    await broken.session.load('gfs');
    expect(broken.calls).toContain('cleared:bad payload');
    broken.latest.mockClear();
    broken.session.retry();
    expect(broken.latest).not.toHaveBeenCalled();
  });

  it('keeps the message of a fault in the app after the server answered, and does not retry it', async () => {
    const test = harness();
    test.latest.mockImplementationOnce(async () => { const fetched = test.builds[0]!; Object.defineProperty(fetched, 'expiresAtMs', { get() { throw new TypeError('bug'); }, configurable: true }); return fetched; });
    await test.session.load('gfs');
    expect(test.calls).toContain('cleared:bug');
    test.latest.mockClear();
    test.session.retry();
    expect(test.latest).not.toHaveBeenCalled();
  });

  it('tells Auto with no answer from any run apart from no coverage, and retries it', async () => {
    const test = harness();
    test.latest.mockRejectedValue(new TypeError('Failed to fetch'));
    mocks.resolveAutoBuild.mockReset().mockImplementation(async (api: Pick<ApiClient, 'latest'>) => api.latest('gfs').then(() => null, () => null));
    await test.session.load('auto');
    expect(test.calls).toContain("cleared:Can't reach the forecast server");
    expect(test.session.retryable).toBe(true);

    test.latest.mockResolvedValue(test.builds[0]!);
    test.calls.length = 0;
    await test.session.retry();
    expect(test.calls).toContain('cleared:No forecast available');
    expect(test.session.retryable).toBe(false);
    // Quiet retry never flashed resolving or cleared the error before settling.
    expect(test.calls).not.toContain('forecast:{"resolving":true}');
    test.calls.length = 0;
    expect(test.session.retry()).toBeNull();
    await Promise.resolve();
    expect(test.calls).toEqual([]);
  });

  it('keeps the error message and settled state stable during a quiet fixed-model retry', async () => {
    const test = harness();
    test.latest.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await test.session.load('gfs');
    expect(test.session.retryable).toBe(true);
    test.calls.length = 0;

    test.latest.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await test.session.retry();
    expect(test.session.retryable).toBe(true);
    expect(test.calls.some(c => c.startsWith('loading:'))).toBe(false);
    expect(test.calls.some(c => c.includes('"pendingModel":"gfs"'))).toBe(false);

    test.calls.length = 0;
    test.latest.mockResolvedValueOnce(test.builds[0]!);
    await test.session.retry();
    expect(test.session.retryable).toBe(false);
    expect(test.session.build).toBe(test.builds[0]);
  });

  it('passes a globe view through and omits a non-finite center', async () => {
    const test = harness();
    mocks.resolveAutoBuild.mockReset().mockResolvedValue(null);
    test.setGlobe(true);
    await test.session.load('auto');
    expect(mocks.resolveAutoBuild).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ lat: 40, lon: -100, globe: true }));
    test.setCenter({ lat: Number.NaN, lon: -100 });
    await test.session.loadAuto();
    const { lat, lon, globe } = mocks.resolveAutoBuild.mock.calls.at(-1)?.[1] as { lat?: number; lon?: number; globe?: boolean };
    expect([lat, lon, globe]).toEqual([undefined, undefined, true]);
    test.setCenter({ lat: 40, lon: -100 });
    test.setGlobe(false);
    await test.session.loadAuto();
    expect(mocks.resolveAutoBuild).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ lat: 40, lon: -100, globe: false }));
  });

  it('retains an active build when auto resolution returns null and commits resolved auto switches without clearing build', async () => {
    const test = harness();
    const first = test.builds[0]!;
    const second = build('20261030T000000Z-00000000-0000-4000-8000-000000000001');
    mocks.resolveAutoBuild.mockReset().mockResolvedValueOnce({ build: first, frame: first.manifest.frames[0]! });
    await test.session.load('auto');
    expect(test.session.build).toBe(first);

    test.calls.length = 0;
    mocks.resolveAutoBuild.mockResolvedValueOnce(null);
    await test.session.loadAuto();
    expect(test.session.build).toBe(first);
    expect(test.calls.some(call => call.startsWith('cleared:'))).toBe(false);

    test.calls.length = 0;
    mocks.resolveAutoBuild.mockResolvedValueOnce({ build: second, frame: second.manifest.frames[0]! });
    await test.session.loadAuto();
    expect(test.session.build).toBe(second);
    expect(test.calls).not.toContain('forecast:{"build":null,"selectedFrame":null}');
  });

  it('updates Auto to a later run but never back to an older run of the model shown', async () => {
    const test = harness();
    const shown = test.builds[0]!, older = build('20261029T000000Z-00000000-0000-4000-8000-000000000001'), later = build('20261030T060000Z-00000000-0000-4000-8000-000000000002');
    (older.manifest as { cycle: string }).cycle = '2026-10-29T18:00:00.000Z';
    (later.manifest as { cycle: string }).cycle = '2026-10-30T06:00:00.000Z';
    mocks.resolveAutoBuild.mockReset().mockResolvedValueOnce({ build: shown, frame: shown.manifest.frames[0]! });
    await test.session.load('auto');
    mocks.resolveAutoBuild.mockResolvedValueOnce({ build: older, frame: older.manifest.frames[0]! });
    test.calls.length = 0;
    await test.session.updateRun();
    expect(test.session.build).toBe(shown);
    expect(test.calls.at(-1)).toBe('notices:{"newRun":"","newRunState":"offered"}');
    mocks.resolveAutoBuild.mockResolvedValueOnce({ build: later, frame: later.manifest.frames[0]! });
    await test.session.updateRun();
    expect(test.session.build).toBe(later);
  });

  it('suspends a pending discovery and resumes it', async () => {
    const test = harness();
    test.latest.mockImplementationOnce(() => new Promise(() => undefined));
    void test.session.load('gfs');
    test.session.suspend();
    expect(test.session.resume()).toBe(false);
    expect(test.latest).toHaveBeenCalledTimes(2);
  });

  it('resumes a staged model choice without applying the previous model’s URL pin', async () => {
    const test = harness(), pin = test.builds[0]!.manifest.buildId;
    test.setRun(pin);
    await test.session.load('gfs');
    const committed = test.session.build;
    test.latest.mockImplementationOnce(() => new Promise(() => undefined)).mockRejectedValueOnce(new TypeError('offline'));
    void test.session.load('icon-eu', undefined, true);
    test.session.suspend();
    test.session.resume();
    await waitFor(() => expect(test.session.pendingModel).toBeNull());
    expect(test.run).toHaveBeenCalledTimes(1);
    expect(test.latest).toHaveBeenCalledTimes(2);
    expect(test.session.build).toBe(committed);
    expect(test.current().requestedRun).toBe(pin);
    expect(test.current().model).toBe('gfs');
    test.session.dispose();
  });

  it('drops a pre-suspend poll that resolves after the resumed replacement check', async () => {
    const test = harness();
    await test.session.load('gfs');
    let finish!: (entries: []) => void;
    test.catalog.mockImplementationOnce(() => new Promise<[]>(resolve => { finish = resolve; }));
    const pending = test.session.checkNewRun();
    expect(await test.session.checkNewRun()).toBe(false);
    expect(test.catalog).toHaveBeenCalledTimes(1);
    test.session.suspend();
    test.session.resume();
    test.catalog.mockResolvedValueOnce([{ model: 'gfs', available: true, cycle: '2026-10-30T06:00:00Z', outlookFrames: 32 }]);
    expect(await test.session.checkNewRun()).toBe(true);
    expect(test.calls.at(-1)).toContain('New GFS run');
    finish([]);
    expect(await pending).toBe(false);
    expect(test.session.outlook('gfs')).toBe(true);
    expect(test.calls.at(-1)).toContain('New GFS run');
  });

  it('names the model Auto ranks first at an hour from the last catalog read, unless it is the one shown', async () => {
    const test = harness();
    await test.session.load('gfs');
    const row = (model: string, latest: string) => ({ model, available: true, cycle: '2026-10-30T00:00:00Z',
      freshness: { earliestValidTime: '2026-10-30T00:00:00Z', latestValidTime: latest } });
    test.catalog.mockResolvedValue([row('icon-ch1', '2026-10-31T09:00:00Z'), row('icon-ch2', '2026-11-02T00:00:00Z'), row('gfs', '2026-11-02T00:00:00Z')] as never);
    test.setCenter({ lat: 46.9, lon: 8.2 });
    expect(test.session.autoNext(Date.parse('2026-10-31T12:00:00Z'))).toBeNull();
    await test.session.checkNewRun();
    expect(test.session.autoNext(Date.parse('2026-10-31T06:00:00Z'))).toBe('icon-ch1');
    expect(test.session.autoNext(Date.parse('2026-10-31T12:00:00Z'))).toBe('icon-ch2');
    expect(test.session.autoNext(Date.parse('2026-11-02T00:00:00Z'))).toBe('icon-ch2');
    // Past every map, none.
    expect(test.session.autoNext(Date.parse('2026-11-02T01:00:00Z'))).toBeNull();
    // A refused model gives way to the next, here GFS, the one shown.
    const shown = test.session.build!.manifest.buildId;
    test.session.refuseNext('icon-ch2', 'another-build');
    expect(test.session.autoNext(Date.parse('2026-10-31T12:00:00Z'))).toBe('icon-ch2');
    test.session.refuseNext('icon-ch2', shown);
    expect(test.session.autoNext(Date.parse('2026-10-31T12:00:00Z'))).toBeNull();
    test.session.refuseNext('icon-ch1', shown);
    expect(test.session.autoNext(Date.parse('2026-10-31T06:00:00Z'))).toBeNull();
  });

  it('passes active map field to autoNext so Visibility advertises GFS instead of HRDPS past RRFS horizon', async () => {
    const test = harness();
    const rrfsBuild = build('20261030T000000Z-00000000-0000-4000-8000-000000000001');
    (rrfsBuild.manifest as { model: string }).model = 'rrfs';
    test.latest.mockResolvedValueOnce(rrfsBuild);
    await test.session.load('rrfs');
    const row = (model: string, latest: string) => ({ model, available: true, cycle: '2026-10-30T00:00:00Z',
      freshness: { earliestValidTime: '2026-10-30T00:00:00Z', latestValidTime: latest } });
    test.catalog.mockResolvedValue([
      row('rrfs', '2026-11-01T00:00:00Z'),
      row('hrdps', '2026-11-01T06:00:00Z'),
      row('gfs', '2026-11-04T00:00:00Z')
    ] as never);
    test.setCenter({ lat: 47.5, lon: -121.0 });
    await test.session.checkNewRun();
    const pastRrfs = Date.parse('2026-11-01T03:00:00Z');
    // Lift (requestedLayer: null) advances from RRFS to finer HRDPS.
    expect(test.session.autoNext(pastRrfs)).toBe('hrdps');
    // Visibility advances from RRFS to GFS, skipping HRDPS which lacks visibility.
    test.setLayer('visibility');
    expect(test.session.autoNext(pastRrfs)).toBe('gfs');
    // Switching back to Lift restores HRDPS.
    test.setLayer(null);
    expect(test.session.autoNext(pastRrfs)).toBe('hrdps');
  });

  it('notices a newer cycle of the pinned model without reloading, throttles the check and adopts it on update', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const test = harness(), later = () => vi.setSystemTime(Date.now() + 5 * 60_000);
      await test.session.load('gfs');
      const pinned = test.builds[0]!, newer = build('20261030T060000Z-00000000-0000-4000-8000-000000000009');
      (newer.manifest as { cycle: string }).cycle = '2026-10-30T06:00:00.000Z';
      test.catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: newer.manifest.cycle, latestBuildId: newer.manifest.buildId }]);
      // With no catalog read yet, the first check reads it at once (it also says whether GFS publishes its outlook).
      expect(await test.session.checkNewRun()).toBe(true);
      expect(test.catalog).toHaveBeenCalledTimes(1);
      expect(test.session.outlook('gfs')).toBe(false);
      expect(await test.session.checkNewRun()).toBe(false);
      expect(test.catalog).toHaveBeenCalledTimes(1);
      test.catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: newer.manifest.cycle, latestBuildId: newer.manifest.buildId, outlookFrames: 32 }]);
      later();
      await test.session.checkNewRun();
      expect(test.calls).toContain('notices:{"newRun":"New GFS run","newRunState":"offered"}');
      expect(test.session.outlook('gfs')).toBe(true);
      expect(test.session.outlook('icon-eu')).toBe(false);
      expect(test.session.build).toBe(pinned);
      await test.session.checkNewRun();
      expect(test.catalog).toHaveBeenCalledTimes(2);

      // A latest pointer that still lags keeps the pinned build and says so, offering Update again.
      test.calls.length = 0;
      await test.session.updateRun();
      expect(test.session.build).toBe(pinned);
      expect(test.calls).toEqual(expect.arrayContaining(['notices:{"newRunState":"loading"}', 'notices:{"newRun":"New GFS run not ready","newRunState":"retry"}']));

      test.latest.mockResolvedValueOnce(newer);
      test.calls.length = 0;
      await test.session.updateRun();
      expect(test.session.build).toBe(newer);
      expect(test.calls).not.toContain('forecast:{"build":null,"selectedFrame":null}');
      expect(test.calls.at(-1)).not.toMatch(/"newRun":"[^"]/);
      later();
      test.calls.length = 0;
      await test.session.checkNewRun();
      expect(test.catalog).toHaveBeenCalledTimes(3);
      expect(test.calls).toContain('notices:{"newRun":"","newRunState":"offered"}');
    } finally { vi.useRealTimers(); }
  });

  it('reads the outlook from Auto\'s catalog, and retries a failed first read once after 30 s', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const test = harness();
      mocks.resolveAutoBuild.mockReset().mockImplementation(async (api: { catalog(): Promise<unknown> }) => { await api.catalog(); return null; });
      test.catalog.mockResolvedValue([{ model: 'gfs', available: true, outlookFrames: 32 }]);
      await test.session.load('auto');
      expect(test.session.outlook('gfs')).toBe(true);
      const failing = harness();
      await failing.session.load('gfs');
      failing.catalog.mockRejectedValue(new Error('offline'));
      expect(await failing.session.checkNewRun()).toBe(false);
      expect(await failing.session.checkNewRun()).toBe(false);
      expect(failing.catalog).toHaveBeenCalledTimes(1);
      expect(failing.session.outlook('gfs')).toBe(false);
      vi.setSystemTime(Date.now() + 29_000);
      await failing.session.checkNewRun();
      expect(failing.catalog).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 1_000);
      expect(await failing.session.checkNewRun()).toBe(false);
      expect(failing.catalog).toHaveBeenCalledTimes(2);
      // The retry failed too: the next read waits the usual 5 min.
      vi.setSystemTime(Date.now() + 60_000);
      await failing.session.checkNewRun();
      expect(failing.catalog).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('never steps back: an older run from the catalog or latest (such as one held on the device) is neither offered nor loaded', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const test = harness(), later = () => vi.setSystemTime(Date.now() + 5 * 60_000);
      const shown = build('20261030T120000Z-00000000-0000-4000-8000-000000000012'), older = build('20261030T060000Z-00000000-0000-4000-8000-000000000006');
      (shown.manifest as { cycle: string }).cycle = '2026-10-30T12:00:00.000Z';
      (older.manifest as { cycle: string }).cycle = '2026-10-30T06:00:00.000Z';
      test.latest.mockResolvedValueOnce(shown);
      await test.session.load('gfs');
      test.catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: older.manifest.cycle, latestBuildId: older.manifest.buildId }]);
      later(); await test.session.checkNewRun();
      expect(test.calls).not.toContainEqual(expect.stringMatching(/"newRun":"[^"]/));
      test.latest.mockResolvedValueOnce(older);
      await test.session.updateRun();
      expect(test.session.build).toBe(shown);
    } finally { vi.useRealTimers(); }
  });

  it('offers a later build of the same cycle as an updated run, and nothing for the build it holds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const test = harness(), later = () => vi.setSystemTime(Date.now() + 5 * 60_000);
      await test.session.load('gfs');
      const pinned = test.builds[0]!.manifest;
      test.catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: pinned.cycle, latestBuildId: pinned.buildId }]);
      later(); await test.session.checkNewRun();
      expect(test.calls).not.toContainEqual(expect.stringMatching(/"newRun":"[^"]/));
      test.catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: pinned.cycle, latestBuildId: '99991231T000000Z-00000000-0000-4000-8000-000000000010' }]);
      later(); await test.session.checkNewRun();
      expect(test.calls).toContain('notices:{"newRun":"Updated GFS run","newRunState":"offered"}');
    } finally { vi.useRealTimers(); }
  });

  it('offers and adopts a rolled-back build for fixed-model and Auto sessions while ignoring older builds without matching rolledBackFrom', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const hour = 3_600_000, iso = (ms: number) => new Date(ms).toISOString();
      const baseMs = Date.parse('2026-10-30T06:00:00.000Z');
      vi.setSystemTime(baseMs + 7 * hour);
      const makeFrames = (cycleMs: number, count: number) => Array.from({ length: count }, (_, index) => {
        const at = cycleMs + (index + 1) * 3 * hour;
        return { id: `f${String((index + 1) * 3).padStart(3, '0')}`, validTime: iso(at), intervalStart: iso(at - 3 * hour), intervalEnd: iso(at) };
      });
      const buildC = fixtureBuild({
        buildId: '20261030T120000Z-00000000-0000-4000-8000-00000000000c',
        cycle: iso(baseMs + 6 * hour),
        createdAt: iso(baseMs + 6 * hour),
        expiresAt: iso(baseMs + 48 * hour),
        frames: makeFrames(baseMs + 6 * hour, 6)
      });
      const buildB = fixtureBuild({
        buildId: '20261030T060000Z-00000000-0000-4000-8000-00000000000b',
        cycle: iso(baseMs),
        createdAt: iso(baseMs),
        expiresAt: iso(baseMs + 48 * hour),
        frames: makeFrames(baseMs, 8)
      });
      const buildBRolledBack = { ...buildB, rolledBackFrom: [buildC.manifest.buildId] };
      const otherId = '20261030T180000Z-00000000-0000-4000-8000-00000000000e';
      const sharedTime = iso(baseMs + 12 * hour);
      const later = () => vi.setSystemTime(Date.now() + 5 * 60_000);

      // Fixed-model session on C: ignores B when rolledBackFrom is absent or excludes C.
      const fixed = harness();
      fixed.latest.mockResolvedValueOnce(buildC);
      await fixed.session.load('gfs');
      fixed.session.commitFrame('f006', sharedTime);
      fixed.catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: buildB.manifest.cycle, latestBuildId: buildB.manifest.buildId, rolledBackFrom: [otherId] }]);
      later(); await fixed.session.checkNewRun();
      expect(fixed.calls).not.toContainEqual(expect.stringMatching(/"newRun":"[^"]/));
      fixed.latest.mockResolvedValueOnce({ ...buildB, rolledBackFrom: [otherId] });
      await fixed.session.updateRun();
      expect(fixed.session.build).toBe(buildC);

      // When catalog and /latest list C in rolledBackFrom, checkNewRun offers Update and updateRun loads B while preserving requestedTime.
      fixed.catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: buildB.manifest.cycle, latestBuildId: buildB.manifest.buildId, rolledBackFrom: [buildC.manifest.buildId] }]);
      later(); await fixed.session.checkNewRun();
      expect(fixed.calls).toContain('notices:{"newRun":"Updated GFS run","newRunState":"offered"}');
      fixed.latest.mockResolvedValueOnce(buildBRolledBack);
      await fixed.session.updateRun();
      expect(fixed.session.build).toBe(buildBRolledBack);
      expect(fixed.session.selectedFrame).toBe('f012');
      expect(fixed.current().requestedTime).toBe(sharedTime);

      // Auto session on C: ignores B when rolledBackFrom excludes C, then adopts B when rolledBackFrom includes C.
      const auto = harness();
      const frameC = buildC.manifest.frames.find(frame => frame.validTime === sharedTime)!;
      const frameB = buildB.manifest.frames.find(frame => frame.validTime === sharedTime)!;
      mocks.resolveAutoBuild.mockReset().mockResolvedValueOnce({ build: buildC, frame: frameC });
      await auto.session.load('auto');
      auto.session.commitFrame(frameC.id, sharedTime);
      auto.catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: buildB.manifest.cycle, latestBuildId: buildB.manifest.buildId, rolledBackFrom: [otherId] }]);
      later(); await auto.session.checkNewRun();
      expect(auto.calls).not.toContainEqual(expect.stringMatching(/"newRun":"[^"]/));
      mocks.resolveAutoBuild.mockResolvedValueOnce({ build: { ...buildB, rolledBackFrom: [otherId] }, frame: frameB });
      await auto.session.updateRun();
      expect(auto.session.build).toBe(buildC);

      auto.catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: buildB.manifest.cycle, latestBuildId: buildB.manifest.buildId, rolledBackFrom: [buildC.manifest.buildId] }]);
      later(); await auto.session.checkNewRun();
      expect(auto.calls).toContain('notices:{"newRun":"Updated GFS run","newRunState":"offered"}');
      mocks.resolveAutoBuild.mockResolvedValueOnce({ build: buildBRolledBack, frame: frameB });
      await auto.session.updateRun();
      expect(auto.session.build).toBe(buildBRolledBack);
      expect(auto.session.selectedFrame).toBe(frameB.id);
      expect(auto.current().requestedTime).toBe(sharedTime);
    } finally { vi.useRealTimers(); }
  });
});

describe('discovery handoff', () => {
  it('uses a matching handed-off latest request instead of a second call', async () => {
    const handed = build(), controller = new AbortController();
    const test = harness({ model: 'gfs', result: Promise.resolve(handed), controller });
    await test.session.load('gfs');
    expect(test.latest).not.toHaveBeenCalled();
    expect(test.session.build).toBe(handed);
    await test.session.updateRun();
    expect(test.latest).toHaveBeenCalledTimes(1);
  });

  it('aborts a handoff for another model and fetches normally', async () => {
    const controller = new AbortController();
    const test = harness({ model: 'icon-eu', result: new Promise(() => undefined), controller });
    await test.session.load('gfs');
    expect(controller.signal.aborted).toBe(true);
    expect(test.latest).toHaveBeenCalledWith('gfs', expect.anything());
    expect(test.session.build).toBe(test.builds[0]);
  });

  it('reports a rejected handoff through the normal failure path', async () => {
    const result = Promise.reject(new Error('latest unavailable')); result.catch(() => undefined);
    const test = harness({ model: 'gfs', result, controller: new AbortController() });
    await test.session.load('gfs');
    expect(test.calls).toContain('cleared:latest unavailable');
    expect(test.latest).not.toHaveBeenCalled();
  });
});

describe('discovery handoff cancellation', () => {
  it('cancels a handed latest request when its load is replaced', async () => {
    const controller = new AbortController();
    const test = harness({ model: 'gfs', result: new Promise(() => undefined), controller });
    const first = test.session.load('gfs');
    await Promise.resolve();
    await test.session.load('icon-eu');
    await first;
    expect(controller.signal.aborted).toBe(true);
    expect(test.latest).toHaveBeenCalledWith('icon-eu', expect.anything());
  });

  it('shares and caches a handed catalog across Auto attempts, whoever is waiting', async () => {
    let resolve!: (models: never[]) => void;
    const result = new Promise<never[]>(done => { resolve = done; });
    const test = harness({ model: 'auto', result, controller: new AbortController() });
    type AutoApi = { catalog(options?: { signal?: AbortSignal }): Promise<unknown> };
    const apis: AutoApi[] = [];
    mocks.resolveAutoBuild.mockReset().mockImplementation(async (api: AutoApi) => { apis.push(api); return null; });
    await test.session.load('auto');
    const aborted = new AbortController();
    const first = apis[0]!.catalog({ signal: aborted.signal }).catch(error => error);
    aborted.abort(new Error('moved'));
    expect(await first).toEqual(new Error('moved'));
    const second = apis[0]!.catalog({});
    resolve([]);
    expect(await second).toEqual([]);
    expect(await apis[0]!.catalog({})).toEqual([]);
    expect(test.catalog).not.toHaveBeenCalled();
  });

  it('shares one fetched catalog across Auto attempts that abort while it is in flight', async () => {
    let resolve!: (models: never[]) => void;
    const test = harness();
    test.catalog.mockImplementation(() => new Promise<never[]>(done => { resolve = done; }));
    type AutoApi = { catalog(options?: { signal?: AbortSignal }): Promise<unknown> };
    const apis: AutoApi[] = [];
    mocks.resolveAutoBuild.mockReset().mockImplementation(async (api: AutoApi) => { apis.push(api); return null; });
    await test.session.load('auto');
    const attempts = Array.from({ length: 3 }, () => new AbortController());
    const waiting = attempts.map(controller => apis[0]!.catalog({ signal: controller.signal }).catch(error => error));
    attempts.forEach(controller => controller.abort(new Error('moved')));
    expect(await Promise.all(waiting)).toEqual(attempts.map(() => new Error('moved')));
    const last = apis[0]!.catalog({});
    resolve([]);
    expect(await last).toEqual([]);
    expect(await apis[0]!.catalog({})).toEqual([]);
    expect(test.catalog).toHaveBeenCalledTimes(1);
  });

  it('drops a shared catalog request on suspend and refetches after a failure', async () => {
    const test = harness();
    const resolvers: ((models: never[]) => void)[] = [];
    test.catalog.mockImplementation((options?: { signal?: AbortSignal }) => new Promise<never[]>((done, fail) => {
      resolvers.push(done);
      options?.signal?.addEventListener('abort', () => fail(options.signal!.reason));
    }));
    type AutoApi = { catalog(options?: { signal?: AbortSignal }): Promise<unknown> };
    const apis: AutoApi[] = [];
    mocks.resolveAutoBuild.mockReset().mockImplementation(async (api: AutoApi) => { apis.push(api); return null; });
    await test.session.load('auto');
    const before = apis[0]!.catalog({}).catch(error => error);
    test.session.suspend();
    expect(await before).toBeInstanceOf(Error);
    const after = apis[0]!.catalog({});
    expect(test.catalog).toHaveBeenCalledTimes(2);
    resolvers[1]!([]);
    expect(await after).toEqual([]);


    const failing = harness();
    failing.catalog.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
    await failing.session.load('auto');
    await expect(apis[1]!.catalog({})).rejects.toThrow('offline');
    expect(await apis[1]!.catalog({})).toEqual([]);
    expect(failing.catalog).toHaveBeenCalledTimes(2);
  });

  it('caches the catalog read after an expiry, and nothing from a request expiry dropped', async () => {
    const test = harness();
    const resolvers: ((models: never[]) => void)[] = [];
    test.catalog.mockImplementation(() => new Promise<never[]>(done => { resolvers.push(done); }));
    type AutoApi = { catalog(options?: { signal?: AbortSignal }): Promise<unknown> };
    const apis: AutoApi[] = [];
    mocks.resolveAutoBuild.mockReset().mockImplementation(async (api: AutoApi) => { apis.push(api); return null; });
    await test.session.load('auto');
    const dropped = apis[0]!.catalog({});
    test.session.expire();
    const reloaded = apis[0]!.catalog({});
    resolvers[1]!([]);
    expect(await reloaded).toEqual([]);
    (resolvers[0] as (models: unknown) => void)([{ model: 'gfs', available: true }]);
    await dropped;
    expect(await apis[0]!.catalog({})).toEqual([]);
    expect(test.catalog).toHaveBeenCalledTimes(2);
  });

  it('shares a handed latest build with every Auto attempt and keeps it once it lands', async () => {
    let resolve!: (fetched: ReturnType<typeof build>) => void;
    const handed = build();
    const latest = new Map([[handed.manifest.model, new Promise<ReturnType<typeof build>>(done => { resolve = done; })]]);
    const test = harness({ model: 'auto', result: Promise.resolve([]), latest, controller: new AbortController() });
    type AutoApi = { latest(model: string, options?: { signal?: AbortSignal }): Promise<unknown> };
    const apis: AutoApi[] = [];
    mocks.resolveAutoBuild.mockReset().mockImplementation(async (api: AutoApi) => { apis.push(api); return null; });
    await test.session.load('auto');
    const moved = new AbortController();
    const first = apis[0]!.latest(handed.manifest.model, { signal: moved.signal }).catch(error => error);
    moved.abort(new Error('moved'));
    expect(await first).toEqual(new Error('moved'));
    const second = apis[0]!.latest(handed.manifest.model, {});
    resolve(handed);
    expect(await second).toBe(handed);
    expect(await apis[0]!.latest(handed.manifest.model, {})).toBe(handed);
    expect(test.latest).not.toHaveBeenCalled();
  });

  it.each(['winner', 'loser', 'device'])('prepares a single descriptor during the initial Auto probe (%s)', async outcome => {
    const controller = new AbortController();
    const prepare = vi.fn((_build: PinnedBuild, _frame: string, _signal: AbortSignal) => new Promise<void>(() => {}));
    const latest = new Map([['gfs', new Promise<PinnedBuild>(() => {})]]);
    const test = harness({ model: 'auto', result: Promise.resolve([]), latest, controller, prepare });
    const candidate = { ...test.builds[0]!, fromDevice: outcome === 'device' };
    const frame = renderedFrames(candidate.manifest)[0]!;
    mocks.resolveAutoBuild.mockImplementationOnce(async (api: ApiClient) => {
      await api.catalog();
      for (const layer of ['precip-rate', 'usable-lift-agl'] as const) {
        const loading = api.sample(candidate, { lat: 40, lon: -100, frames: [frame.id], layers: [layer] });
        if (outcome !== 'device') expect(prepare).toHaveBeenCalledExactlyOnceWith(candidate, frame.id, expect.any(AbortSignal));
        await loading;
      }
      return { build: outcome === 'loser' ? test.builds[1]! : candidate, frame };
    });
    await test.session.load('auto');
    expect(test.session.build).toBeTruthy();
    expect(prepare).toHaveBeenCalledTimes(outcome === 'device' ? 0 : 1);
    expect(controller.signal.aborted).toBe(false);
    if (outcome !== 'device') {
      const descriptor = prepare.mock.calls[0]![2];
      expect(descriptor.aborted).toBe(outcome === 'loser');
      test.session.suspend();
      expect(descriptor.aborted).toBe(true);
    }
  });

  it('fetches normally when the handed latest build fails', async () => {
    const result = Promise.reject(new Error('offline')); result.catch(() => undefined);
    const test = harness({ model: 'auto', result: Promise.resolve([]), latest: new Map([['gfs', result]]), controller: new AbortController() });
    type AutoApi = { latest(model: string, options?: { signal?: AbortSignal }): Promise<unknown> };
    const apis: AutoApi[] = [];
    mocks.resolveAutoBuild.mockReset().mockImplementation(async (api: AutoApi) => { apis.push(api); return null; });
    await test.session.load('auto');
    expect(await apis[0]!.latest('gfs', {})).toBe(test.builds[0]);
    expect(test.latest).toHaveBeenCalledTimes(1);
  });
});

it('restores an exact run and keeps an unavailable run empty until the pilot chooses a model', async () => {
  const test = harness(), id = test.builds[0]!.manifest.buildId;
  test.setRun(id);
  await test.session.load('gfs');
  expect(test.run).toHaveBeenCalledWith('gfs', id, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(test.latest).not.toHaveBeenCalled();
  expect(test.session.build).toBe(test.builds[0]);
  test.run.mockRejectedValueOnce(new Error('Run unavailable'));
  await test.session.load('gfs');
  expect(test.session.build).toBeNull();
  expect(test.current().requestedRun).toBe(id);
  expect(test.latest).not.toHaveBeenCalled();
  await test.session.load('gfs', undefined, true);
  expect(test.current().requestedRun).toBeNull();
  expect(test.latest).toHaveBeenCalledTimes(1);
});

it('opens the latest run in place of a linked run that has gone, directly or through discovery, with a subtle notice', async () => {
  const { ExpiredBuildError } = await import('@av/client');
  const test = harness(), id = test.builds[0]!.manifest.buildId;
  test.setRun(id);
  test.run.mockRejectedValueOnce(new ExpiredBuildError('2026-12-01T00:00:00Z'));
  await test.session.load('gfs');
  await waitFor(() => expect(test.session.build).toBe(test.builds[0]));
  expect(test.current().requestedRun).toBeNull();
  expect(test.latest).toHaveBeenCalledTimes(1);
  expect(test.calls.some(call => call.startsWith('cleared:'))).toBe(false);
  expect(test.calls).toContain('notices:{"hint":"Linked GFS run expired — showing latest"}');
  const handed = harness({ model: 'gfs', run: 'gone', result: Promise.reject(new ExpiredBuildError('2026-12-01T00:00:00Z')), controller: new AbortController() });
  handed.setRun('gone');
  await handed.session.load('gfs');
  await waitFor(() => expect(handed.session.build).toBe(handed.builds[0]));
  expect(handed.current().requestedRun).toBeNull();
  expect(handed.calls).toContain('notices:{"hint":"Linked GFS run expired — showing latest"}');
  test.session.dispose();
  handed.session.dispose();
});

it('shows a superseded notice when a shared pinned run is older than the catalog latest', async () => {
  const test = harness();
  const pinned = test.builds[0]!, newer = build('20261030T060000Z-00000000-0000-4000-8000-000000000009');
  (newer.manifest as { cycle: string }).cycle = '2026-10-30T06:00:00.000Z';
  test.catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: newer.manifest.cycle, latestBuildId: newer.manifest.buildId }]);
  test.setRun(pinned.manifest.buildId);
  await test.session.load('gfs');
  await test.session.checkNewRun();
  expect(test.calls).toContain('notices:{"newRun":"Linked GFS run superseded","newRunState":"offered"}');
});

it('keeps the linked run when Update fails or the latest pointer still names it', async () => {
  const test = harness(), current = test.builds[0]!;
  test.setRun(current.manifest.buildId);
  await test.session.load('gfs');
  test.latest.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(current);
  test.calls.length = 0;
  for (let i = 0; i < 2; i++) {
    const update = test.session.updateRun();
    expect(test.current().requestedRun).toBe(current.manifest.buildId);
    await update;
    expect(test.session.build).toBe(current);
    expect(test.current().requestedRun).toBe(current.manifest.buildId);
    expect(test.calls).not.toContain('url:replace');
  }
});

it('surfaces Linked superseded for a pinned ?run=C URL across rollback without rewriting until Update', async () => {
  const test = harness();
  const pinnedC = build('20261030T120000Z-00000000-0000-4000-8000-00000000000c');
  const restoredB = { ...build('20261030T060000Z-00000000-0000-4000-8000-00000000000b'), rolledBackFrom: [pinnedC.manifest.buildId] };
  (pinnedC.manifest as { cycle: string }).cycle = '2026-10-30T12:00:00.000Z';
  (restoredB.manifest as { cycle: string }).cycle = '2026-10-30T06:00:00.000Z';
  test.run.mockResolvedValueOnce(pinnedC);
  test.catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: restoredB.manifest.cycle, latestBuildId: restoredB.manifest.buildId, rolledBackFrom: [pinnedC.manifest.buildId] }]);
  test.setRun(pinnedC.manifest.buildId);
  await test.session.load('gfs');
  await test.session.checkNewRun();
  expect(test.calls).toContain('notices:{"newRun":"Linked GFS run superseded","newRunState":"offered"}');
  expect(test.session.build).toBe(pinnedC);
  expect(test.current().requestedRun).toBe(pinnedC.manifest.buildId);

  test.latest.mockResolvedValueOnce(restoredB);
  await test.session.updateRun();
  expect(test.session.build).toBe(restoredB);
  expect(test.current().requestedRun).toBeNull();
});

it('consumes discovery only when its exact run matches the briefing', async () => {
  const pinned = build(), controller = new AbortController();
  const same = harness({ model: 'gfs', run: pinned.manifest.buildId, result: Promise.resolve(pinned), controller });
  same.setRun(pinned.manifest.buildId);
  await same.session.load('gfs');
  expect(same.session.build).toBe(pinned);
  expect(same.latest).not.toHaveBeenCalled();
  expect(same.run).not.toHaveBeenCalled();
  const stale = harness({ model: 'gfs', result: Promise.resolve(pinned), controller });
  stale.setRun(pinned.manifest.buildId);
  await stale.session.load('gfs');
  expect(controller.signal.aborted).toBe(true);
  expect(stale.run).toHaveBeenCalledTimes(1);
});

describe('staged model switches', () => {
  it.each(['success', 'failure', 'back'])('keeps the staged choice while panning and changing the Field (%s)', async outcome => {
    const test = harness(), build = test.builds[0]!, frame = build.manifest.frames[0]!;
    await test.session.load('gfs');
    const stale = deferred<unknown>(), current = deferred<unknown>();
    mocks.resolveAutoBuild.mockReset().mockReturnValueOnce(stale.promise).mockReturnValueOnce(current.promise);
    const chosen = test.session.load('auto', undefined, true);
    await waitFor(() => expect(mocks.resolveAutoBuild).toHaveBeenCalledOnce());
    test.session.cancelAuto('camera');
    stale.resolve({ build, frame });
    await new Promise(resolve => setTimeout(resolve, 0));
    test.setCenter({ lat: 41, lon: -99 });
    test.setLayer('precip-rate');
    const refreshed = test.session.loadAuto();
    await waitFor(() => expect(mocks.resolveAutoBuild).toHaveBeenCalledTimes(2));
    expect(mocks.resolveAutoBuild).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ lat: 41, lon: -99, field: 'precip-rate' }));
    if (outcome === 'back') await test.session.load('gfs', undefined, true);
    current.resolve(outcome === 'failure' ? null : { build, frame });
    await refreshed;
    expect(await chosen).toBe(outcome === 'success');
    expect(test.current().model).toBe(outcome === 'success' ? 'auto' : 'gfs');
    expect(test.session.build).toBe(build);
    expect(test.latest).toHaveBeenCalledOnce();
    test.session.dispose();
  });

  it('cancels Auto between pan probes without refetching the manual build on screen', async () => {
    const test = harness(), stale = deferred<unknown>();
    await test.session.load('gfs');
    mocks.resolveAutoBuild.mockReset().mockReturnValueOnce(stale.promise);
    const chosen = test.session.load('auto', undefined, true);
    await waitFor(() => expect(mocks.resolveAutoBuild).toHaveBeenCalledOnce());
    test.session.cancelAuto('camera');
    stale.resolve(null);
    await new Promise(resolve => setTimeout(resolve, 0));
    await test.session.load('gfs', undefined, true);
    expect(await chosen).toBe(false);
    expect(test.latest).toHaveBeenCalledOnce();
    test.session.dispose();
  });

  it('keeps a switch to Auto when the pinned run expires during discovery', async () => {
    const test = harness(), next = test.builds[1]!;
    test.setRun(test.builds[0]!.manifest.buildId);
    await test.session.load('gfs');
    mocks.resolveAutoBuild.mockReset().mockResolvedValueOnce({ build: next, frame: next.manifest.frames[0]! });
    const switching = test.session.load('auto', undefined, true);
    test.session.expire();
    expect(await switching).toBe(true);
    expect(test.session.build).toBe(next);
    expect(test.current().requestedRun).toBeNull();
    test.session.dispose();
  });

  it('preserves the committed build, label, and frame when switching to an unavailable model fails offline or on a weak link', async () => {
    const { ApiError } = await import('@av/client');
    const test = harness();
    await test.session.load('gfs');
    const committed = test.session.build, frame = test.session.selectedFrame;
    test.calls.length = 0;

    // Network/weak-link failure while online or offline leaves the committed build intact and surfaces a brief reason.
    test.latest.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await test.session.load('icon-eu', undefined, true)).toBe(false);
    expect(test.session.build).toBe(committed);
    expect(test.session.selectedFrame).toBe(frame);
    expect(test.current().model).toBe('gfs');
    expect(test.session.pendingModel).toBeNull();
    expect(test.calls).not.toContain('forecast:{"build":null,"selectedFrame":null}');
    expect(test.calls).not.toContain('timer:stop');
    expect(test.calls).not.toContain('loading:icon-eu');
    expect(test.calls.some(call => call.startsWith('cleared:'))).toBe(false);
    expect(test.calls).toContain('notices:{"hint":"ICON-EU unavailable — server unreachable"}');

    // Missing model (404) also preserves the committed build and surfaces a brief reason.
    test.calls.length = 0;
    test.latest.mockRejectedValueOnce(new ApiError(404, 'not_found', 'Not found'));
    expect(await test.session.load('rrfs', undefined, true)).toBe(false);
    expect(test.session.build).toBe(committed);
    expect(test.current().model).toBe('gfs');
    expect(test.calls).toContain('notices:{"hint":"RRFS unavailable"}');

    // A later reachable switch commits normally and clears the previous hint.
    const next = build('20261030T060000Z-00000000-0000-4000-8000-000000000005');
    test.latest.mockResolvedValueOnce(next);
    test.calls.length = 0;
    expect(await test.session.load('icon-eu', undefined, true)).toBe(true);
    expect(test.session.build).toBe(next);
    expect(test.current().model).toBe('icon-eu');
    expect(test.calls).toContain('loading:icon-eu');
    expect(test.calls).toContain('url:push');
    expect(test.calls).toContain('notices:{"hint":""}');
    test.session.dispose();
  });

  it('preserves a manual committed build when switching to Auto fails offline, then commits when Auto resolves', async () => {
    const test = harness();
    await test.session.load('gfs');
    const committed = test.session.build, frame = test.session.selectedFrame;
    test.calls.length = 0;

    test.latest.mockRejectedValue(new TypeError('Failed to fetch'));
    mocks.resolveAutoBuild.mockReset().mockImplementation(async (api: Pick<ApiClient, 'latest'>) => api.latest('icon-eu').then(() => null, () => null));
    expect(await test.session.load('auto', undefined, true)).toBe(false);
    expect(test.session.build).toBe(committed);
    expect(test.session.selectedFrame).toBe(frame);
    expect(test.current().model).toBe('gfs');
    expect(test.calls).not.toContain('forecast:{"build":null,"selectedFrame":null}');
    expect(test.calls.some(call => call.startsWith('cleared:'))).toBe(false);
    expect(test.calls).toContain('notices:{"hint":"Auto unavailable — server unreachable"}');

    const next = build('20261030T060000Z-00000000-0000-4000-8000-000000000006');
    mocks.resolveAutoBuild.mockReset().mockResolvedValueOnce({ build: next, frame: next.manifest.frames[0]! });
    test.calls.length = 0;
    expect(await test.session.load('auto', undefined, true)).toBe(true);
    expect(test.session.build).toBe(next);
    expect(test.current().model).toBe('auto');
    expect(test.calls).toContain('url:push');
    test.session.dispose();
  });
});

describe('Auto discovery and rollback', () => {
  const now = Date.parse('2026-10-30T10:00:00Z');
  const stale = fixtureBuild({ buildId: '20261030T000000Z-00000000-0000-4000-8000-000000000002' }), replacement = fixtureBuild();
  const row = { model: 'gfs', available: true, cycle: replacement.manifest.cycle, latestBuildId: replacement.manifest.buildId };
  const rollback = { ...row, rolledBackFrom: [stale.manifest.buildId] };
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    const { resolveAutoBuild } = await vi.importActual<typeof import('@av/client')>('@av/client');
    mocks.resolveAutoBuild.mockReset().mockImplementation(resolveAutoBuild);
  });
  afterEach(() => { vi.useRealTimers(); mocks.deviceWithdrawals.mockReset(); });

  it('checks real coverage and probes the same frame with and without early metadata', async () => {
    const first = fixtureBuild({ model: 'hrdps' }), second = fixtureBuild({ model: 'rrfs' });
    const rows = [first, second].map(({ manifest }, i) => ({ ...row, model: manifest.model, nominalDxMeters: (i + 1) * 2500 }));
    for (const early of [false, true]) {
      const latest = new Map([['hrdps', Promise.resolve(first)], ['rrfs', Promise.resolve(second)]]);
      const test = harness({ model: 'auto', result: Promise.resolve(rows), ...(early ? { latest } : {}), controller: new AbortController() });
      test.setCenter({ lat: 39.75, lon: -105.25 });
      test.latest.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
      await test.session.load('auto');
      expect(test.session.build).toBe(second);
      expect(test.session.selectedFrame).toBe('f009');
      expect(test.sample).toHaveBeenCalledExactlyOnceWith(second, expect.objectContaining({ frames: ['f009'] }));
      expect(test.latest).toHaveBeenCalledTimes(early ? 0 : 2);
      test.session.dispose();
    }
  });

  const a = replacement.manifest.buildId, b = stale.manifest.buildId;
  const b3 = { ...stale, rolledBackFrom: [a], activation: [1, 3] as [number, number] };
  const stored = (id: string, previous: string, seq: number): Decision[] => [
    [id, stale.expiresAtMs, 'gfs', [1, seq], id], [previous, stale.expiresAtMs, 'gfs', [1, seq], id]
  ];

  it.each(['latest', 'update', 'auto'])('rejects a delayed %s after another tab withdraws it', async mode => {
    const test = harness(), ready = deferred(), resume = deferred();
    let disk = stored(b, a, 3);
    if (mode === 'update') {
      test.latest.mockResolvedValueOnce(replacement);
      await test.session.load('gfs');
    }
    mocks.deviceWithdrawals.mockClear().mockImplementation(async () => disk);
    if (mode === 'auto') {
      test.catalog.mockResolvedValueOnce([{ ...row, latestBuildId: b }]);
      test.latest.mockResolvedValueOnce(b3);
      const sample = test.sample.getMockImplementation()!;
      test.sample.mockImplementationOnce(async (...args) => { ready.resolve(); await resume.promise; return sample(...args); });
    } else test.latest.mockImplementationOnce(async () => { ready.resolve(); await resume.promise; return b3; });
    const load = mode === 'update' ? test.session.updateRun() : test.session.load(mode === 'auto' ? 'auto' : 'gfs');
    await ready.promise;
    disk = stored(a, b, 4);
    resume.resolve();
    await load;
    expect(test.session.build).toBe(mode === 'update' ? replacement : null);
    expect(mocks.deviceWithdrawals).toHaveBeenCalledTimes(mode === 'auto' ? 2 : 1);
    if (mode === 'latest') {
      test.setRun(b);
      test.run.mockResolvedValueOnce({ ...stale, fromDevice: true }).mockResolvedValueOnce(stale);
      expect(await test.session.load('gfs')).toBe(false);
      expect(await test.session.load('gfs')).toBe(true);
      expect(test.session.build).toBe(stale);
    }
    test.session.dispose();
  });

  it('keeps the newest rollback across Auto handoff, fixed selection and Update', async () => {
    const a2 = { ...rollback, activation: [1, 2] as [number, number] };
    const latest = new Map([['gfs', Promise.resolve(b3)]]);
    const test = harness({ model: 'auto', result: Promise.resolve([a2]), latest, controller: new AbortController() });
    await test.session.load('auto');
    expect(test.session.build).toBe(b3);
    test.latest.mockResolvedValueOnce(b3).mockResolvedValueOnce(b3).mockResolvedValueOnce(b3);
    await test.session.load('gfs', undefined, true);
    test.catalog.mockResolvedValueOnce([a2]).mockResolvedValueOnce([{ ...rollback, activation: [1, 4] }]);
    vi.setSystemTime(now + 300_000);
    await test.session.checkNewRun();
    expect(test.calls).not.toContain('notices:{"newRun":"Updated GFS run","newRunState":"offered"}');
    vi.setSystemTime(now + 600_000);
    await test.session.checkNewRun();
    expect(test.calls).toContain('notices:{"newRun":"Updated GFS run","newRunState":"offered"}');
    expect(await test.session.load('gfs', undefined, true)).toBe(false);
    await test.session.updateRun();
    expect(test.calls).toContain('notices:{"newRun":"Updated GFS run not ready","newRunState":"retry"}');
    test.latest.mockResolvedValue({ ...replacement, rolledBackFrom: [stale.manifest.buildId], activation: [1, 4] });
    await test.session.updateRun();
    expect(test.session.build?.manifest.buildId).toBe(replacement.manifest.buildId);
    test.session.dispose();
  });

  it.each([false, true])('rechecks a delayed device hint (latest still withdrawn: %s)', async stillWithdrawn => {
    // Let the catalog settle and Auto join the in-flight hint before it answers.
    const latest = new Map([['gfs', new Promise<PinnedBuild>(resolve => setTimeout(() => resolve({ ...stale, fromDevice: true }), 0))]]);
    const test = harness({ model: 'auto', result: Promise.resolve([rollback]), latest, controller: new AbortController() });
    test.latest.mockResolvedValue(replacement);
    if (stillWithdrawn) test.latest.mockResolvedValueOnce(stale);
    await test.session.load('auto');
    expect(test.session.build).toBe(stillWithdrawn ? null : replacement);
    expect(test.latest).toHaveBeenCalledTimes(1);
    test.setCenter({ lat: 39, lon: -99 });
    await test.session.loadAuto();
    expect(test.session.build).toBe(replacement);
    expect(test.latest).toHaveBeenCalledTimes(stillWithdrawn ? 2 : 1);
    expect(test.sample.mock.calls[0]?.[0]).toBe(replacement);
    test.session.dispose();
  });

  it('drops a warm lagging alias only when its own model rolls back', async () => {
    const test = harness();
    test.catalog.mockResolvedValueOnce([row, { ...rollback, model: 'icon-eu' }]).mockResolvedValue([rollback]);
    test.latest.mockImplementationOnce(async () => { vi.setSystemTime(now + 1000); return stale; }).mockResolvedValue(replacement);
    test.sample.mockResolvedValueOnce({ frames: [{ layers: {} }] });
    await test.session.load('auto');
    expect(test.sample.mock.calls[0]?.[0]).toBe(stale);
    expect(test.session.build).toBeNull();
    // The catalog expires one second before the build cached under its advertised ID.
    vi.setSystemTime(now + 15_000);
    await test.session.loadAuto();
    expect(test.session.build).toBe(replacement);
    expect(test.latest).toHaveBeenCalledTimes(2);
    test.session.dispose();
  });

  it('keeps the pin until a deliberate switch to Auto finds a replacement', async () => {
    const test = harness();
    test.setRun(stale.manifest.buildId);
    test.run.mockResolvedValue(stale);
    await test.session.load('gfs');
    test.catalog.mockResolvedValue([rollback]);
    test.latest.mockResolvedValueOnce(stale).mockResolvedValue(replacement);
    expect(await test.session.load('auto', undefined, true)).toBe(false);
    expect(test.session.build).toBe(stale);
    expect(test.current()).toMatchObject({ model: 'gfs', requestedRun: stale.manifest.buildId });
    expect(await test.session.load('auto', undefined, true)).toBe(true);
    expect(test.session.build).toBe(replacement);
    expect(test.current()).toMatchObject({ model: 'auto', requestedRun: null });
    expect(test.catalog).toHaveBeenCalledTimes(1);
    test.session.dispose();
  });

  it('keeps a cached withdrawal when the next poll omits rollback history', async () => {
    const test = harness();
    test.setRun(stale.manifest.buildId);
    test.run.mockResolvedValue(stale);
    await test.session.load('gfs');
    test.catalog.mockResolvedValueOnce([{ ...row, latestBuildId: stale.manifest.buildId }])
      .mockResolvedValueOnce([rollback]).mockResolvedValueOnce([row]);
    expect(await test.session.checkNewRun()).toBe(true);
    vi.setSystemTime(now + 299_000);
    test.latest.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(replacement);
    expect(await test.session.load('auto', undefined, true)).toBe(false);
    expect(test.current().requestedRun).toBe(stale.manifest.buildId);
    vi.setSystemTime(now + 300_000);
    expect(await test.session.checkNewRun()).toBe(true);
    expect(await test.session.load('auto', undefined, true)).toBe(true);
    expect(test.session.build).toBe(replacement);
    expect(test.current()).toMatchObject({ model: 'auto', requestedRun: null });
    expect(test.latest).toHaveBeenCalledTimes(2);
    test.session.dispose();
  });

  it('skips a withdrawn latest on the second pass for a requested hour', async () => {
    const test = harness({ model: 'auto', result: Promise.resolve([rollback]), controller: new AbortController() }, () => [-101, 39, -99, 41]);
    const frame = stale.manifest.frames[0]!;
    test.session.commitFrame(frame.id, frame.validTime);
    test.latest.mockResolvedValue(stale);
    await test.session.load('auto');
    expect(test.latest).toHaveBeenCalledTimes(1);
    expect(test.sample).not.toHaveBeenCalled();
    expect(test.session.build).toBeNull();
    test.session.dispose();
  });

  it('honours a poll that withdraws a candidate during its probe and before the Auto cache expires', async () => {
    const test = harness(), active = fixtureBuild({ model: 'icon-eu' }), probing = deferred(), resume = deferred();
    test.latest.mockResolvedValueOnce(active).mockResolvedValueOnce(stale).mockResolvedValue(replacement);
    await test.session.load('icon-eu');
    vi.setSystemTime(now + 5 * 60_000);
    test.catalog.mockResolvedValueOnce([{ ...row, latestBuildId: stale.manifest.buildId }]).mockResolvedValue([rollback]);
    test.sample.mockImplementationOnce(async () => { probing.resolve(); await resume.promise; throw new TypeError('Failed to fetch'); });
    const pending = test.session.load('auto', undefined, true);
    await probing.promise;
    expect(await test.session.checkNewRun()).toBe(true);
    resume.resolve();
    expect(await pending).toBe(false);
    expect(test.session.build).toBe(active);
    expect(await test.session.load('auto', undefined, true)).toBe(true);
    expect(test.session.build).toBe(replacement);
    test.session.dispose();
  });
});

describe('Auto candidate build cache keying', () => {
  const HOUR_MS = 3_600_000;
  const makeFrames = (cycleIso: string, hours: readonly number[]) => {
    const start = Date.parse(cycleIso);
    return hours.map(hour => {
      const at = start + hour * HOUR_MS;
      return {
        id: `f${String(hour).padStart(3, '0')}`,
        validTime: new Date(at).toISOString(),
        intervalStart: new Date(at - 3 * HOUR_MS).toISOString(),
        intervalEnd: new Date(at).toISOString()
      };
    });
  };
  const makeBuild = (model: 'icon-eu' | 'gfs', buildId: string, cycle: string, hours: readonly number[]) => fixtureBuild({
    model,
    buildId,
    cycle,
    createdAt: cycle,
    expiresAt: '2026-11-01T00:00:00.000Z',
    frames: makeFrames(cycle, hours)
  });

  it('selects an advertised fresher ICON-EU build immediately at 0 s, coalesces at 14.9 s, and stays stable at 16 s without catalog change', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { resolveAutoBuild: realResolveAutoBuild } = await vi.importActual<typeof import('@av/client')>('@av/client');
      mocks.resolveAutoBuild.mockReset().mockImplementation(realResolveAutoBuild);
      const t0 = Date.parse('2026-10-30T19:00:00.000Z');
      vi.setSystemTime(t0);

      const iconEu00z = makeBuild('icon-eu', '20261030T000000Z-00000000-0000-4000-8000-000000000001', '2026-10-30T00:00:00.000Z', [3, 6, 9, 12, 15, 18, 21, 24]);
      const iconEu12z = makeBuild('icon-eu', '20261030T120000Z-00000000-0000-4000-8000-000000000002', '2026-10-30T12:00:00.000Z', [3, 6, 9, 12, 15, 18]);
      const gfs12z = makeBuild('gfs', '20261030T120000Z-00000000-0000-4000-8000-000000000003', '2026-10-30T12:00:00.000Z', [3, 6, 9, 12, 15, 18]);

      const test = harness();
      test.setCenter({ lat: 47, lon: 11 });
      test.latest.mockResolvedValueOnce(iconEu00z);
      await test.session.load('icon-eu');
      expect(test.session.build).toBe(iconEu00z);

      test.latest.mockReset().mockImplementation(async (model: string) => (model === 'icon-eu' ? iconEu12z : gfs12z));
      test.catalog.mockResolvedValue([
        { model: 'icon-eu', available: true, cycle: iconEu12z.manifest.cycle, latestBuildId: iconEu12z.manifest.buildId },
        { model: 'gfs', available: true, cycle: gfs12z.manifest.cycle, latestBuildId: gfs12z.manifest.buildId }
      ]);

      // 0 s: held 00Z ICON-EU must not shadow the catalog's advertised 12Z ICON-EU.
      await test.session.load('auto');
      expect(test.session.build).toBe(iconEu12z);
      expect(test.catalog).toHaveBeenCalledTimes(1);
      expect(test.latest).toHaveBeenCalledTimes(1);
      expect(test.latest).toHaveBeenCalledWith('icon-eu', expect.anything());

      // 14.9 s (no catalog change): coalesced within the 15 s TTL with zero extra fetches.
      vi.setSystemTime(t0 + 14_900);
      await test.session.loadAuto();
      expect(test.session.build).toBe(iconEu12z);
      expect(test.catalog).toHaveBeenCalledTimes(1);
      expect(test.latest).toHaveBeenCalledTimes(1);

      // 16 s (no catalog change): catalog refreshes, active build already matches latestBuildId.
      vi.setSystemTime(t0 + 16_000);
      await test.session.loadAuto();
      expect(test.session.build).toBe(iconEu12z);
      expect(test.catalog).toHaveBeenCalledTimes(2);
      expect(test.latest).toHaveBeenCalledTimes(1);
      test.session.dispose();
    } finally { vi.useRealTimers(); }
  });

  it('coalesces matching build IDs at 14.9 s and adopts a newly advertised ICON-EU build on catalog change at 16 s', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { resolveAutoBuild: realResolveAutoBuild } = await vi.importActual<typeof import('@av/client')>('@av/client');
      mocks.resolveAutoBuild.mockReset().mockImplementation(realResolveAutoBuild);
      const t0 = Date.parse('2026-10-30T19:00:00.000Z');
      vi.setSystemTime(t0);

      const iconEu00z = makeBuild('icon-eu', '20261030T000000Z-00000000-0000-4000-8000-000000000011', '2026-10-30T00:00:00.000Z', [3, 6, 9, 12, 15, 18, 21, 24]);
      const iconEu12z = makeBuild('icon-eu', '20261030T120000Z-00000000-0000-4000-8000-000000000012', '2026-10-30T12:00:00.000Z', [3, 6, 9, 12, 15, 18]);
      const gfs12z = makeBuild('gfs', '20261030T120000Z-00000000-0000-4000-8000-000000000013', '2026-10-30T12:00:00.000Z', [3, 6, 9, 12, 15, 18]);

      const test = harness();
      test.setCenter({ lat: 47, lon: 11 });
      test.latest.mockResolvedValueOnce(iconEu00z);
      await test.session.load('icon-eu');

      let currentIconEu = iconEu00z;
      test.latest.mockReset().mockImplementation(async (model: string) => (model === 'icon-eu' ? currentIconEu : gfs12z));
      test.catalog.mockResolvedValue([
        { model: 'icon-eu', available: true, cycle: iconEu00z.manifest.cycle, latestBuildId: iconEu00z.manifest.buildId },
        { model: 'gfs', available: true, cycle: gfs12z.manifest.cycle, latestBuildId: gfs12z.manifest.buildId }
      ]);

      // 0 s: catalog matches held late 00Z ICON-EU, so fresh 12Z GFS wins without refetching ICON-EU.
      await test.session.load('auto');
      expect(test.session.build).toBe(gfs12z);
      expect(test.catalog).toHaveBeenCalledTimes(1);
      expect(test.latest).toHaveBeenCalledTimes(1);
      expect(test.latest).toHaveBeenCalledWith('gfs', expect.anything());

      // 14.9 s (no catalog change): both catalog and cached 00Z ICON-EU hit cache; zero extra fetches.
      vi.setSystemTime(t0 + 14_900);
      await test.session.loadAuto();
      expect(test.session.build).toBe(gfs12z);
      expect(test.catalog).toHaveBeenCalledTimes(1);
      expect(test.latest).toHaveBeenCalledTimes(1);

      // 16 s (catalog changes to advertise 12Z ICON-EU): fetches 12Z ICON-EU and adopts it immediately.
      currentIconEu = iconEu12z;
      test.catalog.mockResolvedValue([
        { model: 'icon-eu', available: true, cycle: iconEu12z.manifest.cycle, latestBuildId: iconEu12z.manifest.buildId },
        { model: 'gfs', available: true, cycle: gfs12z.manifest.cycle, latestBuildId: gfs12z.manifest.buildId }
      ]);
      vi.setSystemTime(t0 + 16_000);
      await test.session.loadAuto();
      expect(test.session.build).toBe(iconEu12z);
      expect(test.catalog).toHaveBeenCalledTimes(2);
      expect(test.latest).toHaveBeenCalledTimes(2);
      expect(test.latest).toHaveBeenLastCalledWith('icon-eu', expect.anything());

      // 16 s + 14.9 s: coalescing holds for the newly adopted 12Z ICON-EU build.
      vi.setSystemTime(t0 + 30_900);
      await test.session.loadAuto();
      expect(test.session.build).toBe(iconEu12z);
      expect(test.catalog).toHaveBeenCalledTimes(2);
      expect(test.latest).toHaveBeenCalledTimes(2);
      test.session.dispose();
    } finally { vi.useRealTimers(); }
  });

  it('coalesces a lagging /latest pointer within 15 s and adopts the advertised build once TTL expires', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { resolveAutoBuild: realResolveAutoBuild } = await vi.importActual<typeof import('@av/client')>('@av/client');
      mocks.resolveAutoBuild.mockReset().mockImplementation(realResolveAutoBuild);
      const t0 = Date.parse('2026-10-30T19:00:00.000Z');
      vi.setSystemTime(t0);

      const iconEu00z = makeBuild('icon-eu', '20261030T000000Z-00000000-0000-4000-8000-000000000031', '2026-10-30T00:00:00.000Z', [3, 6, 9, 12, 15, 18, 21, 24]);
      const iconEu12z = makeBuild('icon-eu', '20261030T120000Z-00000000-0000-4000-8000-000000000032', '2026-10-30T12:00:00.000Z', [3, 6, 9, 12, 15, 18]);
      const gfs12z = makeBuild('gfs', '20261030T120000Z-00000000-0000-4000-8000-000000000033', '2026-10-30T12:00:00.000Z', [3, 6, 9, 12, 15, 18]);

      const test = harness();
      test.setCenter({ lat: 47, lon: 11 });
      test.latest.mockResolvedValueOnce(iconEu00z);
      await test.session.load('icon-eu');

      let currentIconEu = iconEu00z;
      test.latest.mockReset().mockImplementation(async (model: string) => (model === 'icon-eu' ? currentIconEu : gfs12z));
      test.catalog.mockResolvedValue([
        { model: 'icon-eu', available: true, cycle: iconEu12z.manifest.cycle, latestBuildId: iconEu12z.manifest.buildId },
        { model: 'gfs', available: true, cycle: gfs12z.manifest.cycle, latestBuildId: gfs12z.manifest.buildId }
      ]);

      // 0 s: /catalog advertises 12Z ICON-EU, but /latest lags and returns 00Z; Auto falls back to fresh GFS.
      await test.session.load('auto');
      expect(test.session.build).toBe(gfs12z);
      expect(test.catalog).toHaveBeenCalledTimes(1);
      expect(test.latest).toHaveBeenCalledTimes(2);

      // 14.9 s: aliased (icon-eu, 12Z) entry coalesces scrubs without re-fetching /latest.
      vi.setSystemTime(t0 + 14_900);
      await test.session.loadAuto();
      expect(test.session.build).toBe(gfs12z);
      expect(test.catalog).toHaveBeenCalledTimes(1);
      expect(test.latest).toHaveBeenCalledTimes(2);

      // 16 s: TTL expires and /latest has caught up to 12Z ICON-EU.
      currentIconEu = iconEu12z;
      vi.setSystemTime(t0 + 16_000);
      await test.session.loadAuto();
      expect(test.session.build).toBe(iconEu12z);
      expect(test.catalog).toHaveBeenCalledTimes(2);
      expect(test.latest).toHaveBeenCalledTimes(3);
      test.session.dispose();
    } finally { vi.useRealTimers(); }
  });

  it('preserves offline Auto selection from cached builds when the catalog is unreachable', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { resolveAutoBuild: realResolveAutoBuild } = await vi.importActual<typeof import('@av/client')>('@av/client');
      mocks.resolveAutoBuild.mockReset().mockImplementation(realResolveAutoBuild);
      const t0 = Date.parse('2026-10-30T19:00:00.000Z');
      vi.setSystemTime(t0);

      const iconEu12z = makeBuild('icon-eu', '20261030T120000Z-00000000-0000-4000-8000-000000000022', '2026-10-30T12:00:00.000Z', [3, 6, 9, 12, 15, 18]);
      const gfs12z = makeBuild('gfs', '20261030T120000Z-00000000-0000-4000-8000-000000000023', '2026-10-30T12:00:00.000Z', [3, 6, 9, 12, 15, 18]);
      const test = harness();
      test.setCenter({ lat: 47, lon: 11 });
      test.latest.mockResolvedValueOnce(iconEu12z).mockResolvedValueOnce(gfs12z);
      await test.session.load('icon-eu');
      await test.session.load('gfs');
      expect(test.session.build).toBe(gfs12z);

      test.catalog.mockRejectedValue(new TypeError('Failed to fetch'));
      test.latest.mockReset().mockRejectedValue(new TypeError('Failed to fetch'));
      expect(await test.session.load('auto')).toBe(true);
      expect(test.current().model).toBe('auto');
      expect(test.session.build).toBe(iconEu12z);
      test.session.dispose();
    } finally { vi.useRealTimers(); }
  });
});
