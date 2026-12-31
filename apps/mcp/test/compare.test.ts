import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, siteDay, type PinnedBuild } from '@av/client';
import { getProduct } from '@av/contracts/models';
import { fixtureLatest } from '~tests/forecast-fixture';
import { fixturePointFetch, fixtureProfileBuild, retainedProfileBuild } from '~tests/client-point-fixture';
import { reasonCode } from '~tests/hour-fixture';
import { CompareDateError, compareForecast } from '../src/compare.ts';
import { LaunchClient } from '../src/upstream.ts';

// The fixture is a GFS run over the Alps: the only model that answers, so one family.
const place = { lat: 46.5, lon: 10 };
const build = retainedProfileBuild(), now = Date.parse(build.manifest.createdAt) + 3_600_000;

function client(calls: string[] = [], fail: (path: string) => boolean = () => false) {
  return new LaunchClient({ baseUrl: 'https://api.test', now: () => now, fetchImpl: async input => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (fail(url.pathname)) return new Response(JSON.stringify({ error: { code: 'internal', message: 'down' } }), { status: 500, headers: { 'content-type': 'application/json' } });
    if (url.pathname.endsWith('/latest') && !url.pathname.includes('/gfs/')) return new Response(JSON.stringify({ error: { code: 'not-found', message: 'none' } }), { status: 404, headers: { 'content-type': 'application/json' } });
    const body = url.pathname.endsWith('/catalog') ? { models: [{ model: 'gfs', available: true, cycle: build.manifest.cycle }] }
      : url.pathname.endsWith('/latest') ? fixtureLatest(build.manifest) : fixturePointFetch(build, url.href);
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  } });
}
const options = { appOrigin: 'https://windmark.app', now: () => now, signal: new AbortController().signal };

describe('compare', () => {
  // The site catalogue is out of reach: the place is judged as itself.
  beforeEach(() => { vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline'))); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('one model family never agrees, and models with no run are left out', async () => {
    const calls: string[] = [], answer = await compareForecast(client(calls), place, options);
    const day = answer.days[0]!;
    expect(day.kind).toBe('compared');
    if (day.kind !== 'compared') return;
    expect(day.agreement.verdict).toBe('one_core');
    expect(day.meaning).toMatch(/^GFS surface visibility down to 0 m\. Only one model family's runs reach these hours/);
    // Models with no run here are no models here, not unread ones.
    expect(day.unread_models).toBeUndefined();
    expect(answer.not_assessed).not.toContain('model-agreement');
    expect(calls.filter(path => /\/(sample|profile)$/.test(path)).length).toBeLessThan(20);
  });

  it('pairs a late failed reference with its model across four simultaneous reads', async () => {
    const api = client(), disposed = vi.fn(), order: string[] = [];
    vi.spyOn(api, 'latest').mockImplementation(async model => ({ ...build, manifest: { ...build.manifest, model } }));
    let active = 0, peak = 0;
    vi.spyOn(api, 'pointSeries').mockImplementation(({ manifest: { model } }) => ({
      dispose: disposed,
      load: async () => {
        peak = Math.max(peak, ++active);
        await new Promise<void>(resolve => setImmediate(resolve));
        if (model === 'gfs') await new Promise<void>(resolve => setImmediate(resolve));
        order.push(model); active--;
        if (model === 'gfs') throw new Error('lost reference');
        return { frames: [], layers: [] };
      }
    }));
    const day = (await compareForecast(api, place, options)).days[0]!;
    expect(peak).toBe(4);
    expect(order.at(-1)).toBe('gfs');
    expect(day.kind === 'compared' && day.unread_models?.gfs).toBe('failed');
    expect(disposed).toHaveBeenCalledTimes(order.length);
  });

  it('after dark today reads nothing and says no daylight is left', async () => {
    const night = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T21:30:00Z`), calls: string[] = [];
    const day = (await compareForecast(client(calls), place, { ...options, now: () => night })).days[0]!;
    expect(day.kind === 'compared' && day.agreement).toMatchObject({ verdict: 'not_judged', reason: 'no_daylight_left' });
    expect(calls.filter(path => /\/(sample|profile)$/.test(path))).toEqual([]);
  });

  it('a day past the run\'s hourly map is not called over', async () => {
    const later = new Date(now + 2 * 86_400_000).toISOString().slice(0, 10);
    const day = (await compareForecast(client(), { ...place, date: later }, options)).days[0]!;
    expect(day.kind === 'compared' && day.agreement.reason).toBe('reference_unread');
  });

  it('refuses a past date and more than three days ahead', async () => {
    const today = new Date(now).toISOString().slice(0, 10);
    await expect(compareForecast(client(), { ...place, date: '2000-01-01' }, options)).rejects.toThrow(CompareDateError);
    await expect(compareForecast(client(), { ...place, date: today, days: 3 }, options)).resolves.toBeTruthy();
    const later = new Date(now + 3 * 86_400_000).toISOString().slice(0, 10);
    await expect(compareForecast(client(), { ...place, date: later }, options)).rejects.toThrow(/fewer days or an earlier date/);
  });

  it('a since_run that is the newest, or not kept, is not compared', async () => {
    const newest = await compareForecast(client(), { ...place, since_run: build.manifest.buildId }, options);
    const gone = await compareForecast(client(), { ...place, since_run: 'not-a-run' }, options);
    for (const [answer, reason] of [[newest, 'since_run_is_newest'], [gone, 'since_run_gone']] as const) {
      const day = answer.days[0]!;
      expect(day.kind === 'compared' && day.trend).toMatchObject({ verdict: 'not_compared', reason });
    }
  });

  it('a failed read leaves that model unread, not the call', async () => {
    const answer = await compareForecast(client([], path => path.endsWith('/profile')), place, options);
    const day = answer.days[0]!;
    expect(day.kind === 'compared' && day.unread_models?.gfs).toBe('failed');
    expect(day.kind === 'compared' && day.agreement.verdict).toBe('not_judged');
  });

  it('a family whose model fails to load is named and stops agreement, rather than dropping out', async () => {
    const answer = await compareForecast(client([], path => path.endsWith('/icon-eu/latest')), place, options);
    const day = answer.days[0]!;
    expect(day.kind === 'compared' && day.unread_models?.['icon-eu']).toBe('failed');
    expect(day.kind === 'compared' && day.agreement).toMatchObject({ verdict: 'not_judged', reason: 'core_unread' });
  });

  it('a day whose reference cannot be picked says so, not that it is out of range', async () => {
    const answer = await compareForecast(client([], path => path.endsWith('/catalog') || path.endsWith('/latest')), place, options);
    expect(answer.days[0]).toMatchObject({ kind: 'not_read', reason: 'failed' });
  });

  it('a hung-up client stops the call', async () => {
    const controller = new AbortController();
    controller.abort(new ApiError(499, 'gone', 'client left'));
    await expect(compareForecast(client(), place, { ...options, signal: controller.signal })).rejects.toBeTruthy();
  });

  type FrameBody = { validTime: string; layers: Record<string, { value: number | null; status: string }> };
  const cloneModel = (model: 'icon-ch1' | 'icon-eu' | 'gfs', hours?: readonly number[]): PinnedBuild => {
    const base = hours ? fixtureProfileBuild({ frameHours: [...hours], mapFrameCount: hours.length }) : build;
    const copy = JSON.parse(JSON.stringify(base).replaceAll('builds/gfs/', `builds/${model}/`)) as PinnedBuild;
    (copy.manifest as { model: string }).model = model;
    copy.manifest.source = { ...copy.manifest.source, model };
    copy.manifest.mapData = { sha256: 'c'.repeat(64), bytes: 1024 };
    return copy;
  };
  const multiClient = (runs: readonly PinnedBuild[], edit: (model: string, frame: FrameBody) => void, calls: string[] = [], atNow = now) =>
    new LaunchClient({ baseUrl: 'https://api.test', now: () => atNow, fetchImpl: async input => {
      const url = new URL(String(input)), model = url.pathname.split('/')[3] ?? '';
      calls.push(url.pathname);
      if (url.pathname.endsWith('/catalog')) return new Response(JSON.stringify({ models: runs.map(run => ({ model: run.manifest.model, available: true, cycle: run.manifest.cycle })) }), { headers: { 'content-type': 'application/json' } });
      const run = runs.find(item => item.manifest.model === model);
      if (!run) return new Response(JSON.stringify({ error: { code: 'not-found', message: 'none' } }), { status: 404, headers: { 'content-type': 'application/json' } });
      const body = url.pathname.endsWith('/latest') ? fixtureLatest(run.manifest) : fixturePointFetch(run, url.href) as { frames: FrameBody[] };
      if ('frames' in body) for (const frame of body.frames) edit(model, frame);
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
  const shapeWindow = (windowUtc: readonly number[], stormUtc: readonly number[] = []) => (_model: string, frame: FrameBody) => {
    const hour = new Date(frame.validTime).getUTCHours();
    const set = (layer: string, value: number) => { const cell = frame.layers[layer]; if (cell && cell.value !== null) cell.value = value; };
    const open = windowUtc.includes(hour);
    set('star-rating', open ? 3 : 0);
    set('star-rating-reason', reasonCode(open ? 'climb' : 'no-thermals', 0));
    set('storm-level', stormUtc.includes(hour) ? 2 : 0);
    set('cape-jkg', 100); set('precip-rate', 0); set('wind-gust-10m', 6);
    set('usable-lift-msl', open ? 3500 : 1500); set('usable-lift-agl', open ? 2000 : 0);
    set('surface-lcl-msl', 4000); set('visibility', 20_000);
  };
  const through = (hour: number) => Array.from({ length: hour }, (_, i) => i + 1);
  const both = [cloneModel('icon-eu'), cloneModel('gfs')];
  const req = { ...place, date: '2026-10-30', launch_altitude_msl_m: 1500 };

  const fair = shapeWindow([10, 11, 12, 13]);

  it.each([
    [5.04, 7.8, 'agree_window'], // 9.936 km/h
    [5.06, 7.84, 'split'], // 10.008 km/h
    [4, 7, 'split'] // mean wind 5 m/s exceeds the lower gust
  ] as const)('compares raw gusts %s and %s m/s before display rounding and the wind floor', async (low, high, verdict) => {
    const day = (await compareForecast(multiClient(both, (model, frame) => {
      fair(model, frame);
      const gust = frame.layers['wind-gust-10m'];
      if (gust) gust.value = model === 'gfs' ? low : high;
    }), req, options)).days[0]!;
    expect(day.kind === 'compared' && day.agreement).toMatchObject({ verdict,
      differ: verdict === 'split' ? [{ what: 'gust' }] : [] });
  });

  it('keeps native visibility evidence separate from the vote and limited to remaining daylight', async () => {
    const calls: string[] = [], baseline: string[] = [];
    const atNow = Date.parse('2026-10-30T10:10:00Z'), clock = { ...options, now: () => atNow };
    const control = await compareForecast(multiClient(both, fair, baseline, atNow), req, clock);
    const result = await compareForecast(multiClient(both, (model, frame) => {
      fair(model, frame);
      const vis = frame.layers.visibility;
      if (!vis) return;
      const hour = new Date(frame.validTime).getUTCHours();
      vis.value = [1499, 1500, 4999, 5000][hour - 10] ?? 100;
      if (hour === 14 || hour === 15) { vis.value = null; vis.status = 'unavailable'; }
      if (hour === 16) vis.value = 20_000;
    }, calls, atNow), req, clock);
    expect(calls).toHaveLength(baseline.length);
    expect(result.requests_estimated).toBe(control.requests_estimated);
    const day = result.days[0]!;
    if (day.kind !== 'compared') throw new Error(day.kind);
    expect(day.agreement.verdict).toBe('agree_window');
    expect(day.models.find(m => m.model === 'gfs')).toMatchObject({
      low_visibility_hours: ['11:00', '12:00', '13:00'], min_visibility_m: 1490, visibility_unread_hours: ['15:00', '16:00']
    });
    expect(day.meaning).toContain('1490 m');
    expect(JSON.stringify(day.models.find(m => m.model === 'icon-eu'))).not.toContain('visibility');
  });

  it('distinguishes a missing visibility series from a day without a warning', async () => {
    const day = (await compareForecast(multiClient(both, (model, frame) => {
      fair(model, frame);
      if (frame.layers.visibility) Object.assign(frame.layers.visibility, { status: 'unavailable', value: null });
    }), req, options)).days[0]!;
    expect(day.kind === 'compared' && day.models.find(m => m.model === 'gfs')).toMatchObject({ visibility_unread: true });
  });

  it('checks wind at 300 m, skips at 301 m and retains the fine-ground fallback', async () => {
    for (const [altitude, checked] of [[1800, true], [1801, false], [undefined, false]] as const) {
      const day = (await compareForecast(multiClient(both, fair), { ...place, ...altitude !== undefined && { launch_altitude_msl_m: altitude } }, options)).days[0]!;
      if (day.kind !== 'compared') throw new Error(day.kind);
      expect(day.models.map(m => !m.wind)).toEqual([checked, checked]);
    }
    const fine = (await compareForecast(multiClient([cloneModel('icon-ch1'), ...both], fair), place, options)).days[0]!;
    expect(fine.kind === 'compared' && fine.models.every(m => !m.wind)).toBe(true);
  });

  it('keeps a fully read gust hazard hour out of windows where the wind is unchecked', async () => {
    // 57.6 km/h gusts at 13:00 local; a launch 500 m over the models' ground sets the gust hazard aside.
    const day = (await compareForecast(multiClient(both, (model, frame) => {
      fair(model, frame);
      if (new Date(frame.validTime).getUTCHours() === 12 && frame.layers['wind-gust-10m']) frame.layers['wind-gust-10m'].value = 16;
    }), { ...req, launch_altitude_msl_m: 2000 }, options)).days[0]!;
    if (day.kind !== 'compared') throw new Error(day.kind);
    expect(day.models).toMatchObject([
      { model: 'icon-eu', wind: 'unchecked', windows: [{ from: '11:00', to: '12:00' }, { from: '14:00', to: '14:00' }] },
      { model: 'gfs', wind: 'unchecked', windows: [{ from: '11:00', to: '12:00' }, { from: '14:00', to: '14:00' }] }
    ]);
  });

  it('splits on staggered storms across families without extra upstream reads, and attributes mixed-coverage late storms truthfully', async () => {
    // Staggered storm: 14:00 UTC (15:00 local) on icon-eu, 15:00 UTC (16:00 local) on gfs.
    const staggeredCalls: string[] = [];
    const staggered = await compareForecast(multiClient(both, (model, frame) => {
      shapeWindow([10, 11, 12, 13], model === 'icon-eu' ? [14] : [15])(model, frame);
    }, staggeredCalls), req, options);
    const staggeredDay = staggered.days[0]!;
    expect(staggeredDay.kind).toBe('compared');
    if (staggeredDay.kind !== 'compared') return;
    expect(staggeredDay.agreement).toMatchObject({
      verdict: 'split',
      agreed_hours: [],
      differ: [
        { what: 'hazard', low: null, high: 'storm', models_low: ['gfs'], models_high: ['icon-eu'], hours: ['15:00'] },
        { what: 'hazard', low: null, high: 'storm', models_low: ['icon-eu'], models_high: ['gfs'], hours: ['16:00'] }
      ]
    });
    expect(staggeredDay.models.find(m => m.model === 'icon-eu')?.hazard_hours).toEqual({ storm: ['15:00'] });
    expect(staggeredDay.models.find(m => m.model === 'gfs')?.hazard_hours).toEqual({ storm: ['16:00'] });
    expect(staggeredDay.meaning).toMatch(/^The models split on hazard: agreement is not established;/);

    // Same-hour storm baseline for identical request count check.
    const agreedCalls: string[] = [];
    const agreed = await compareForecast(multiClient(both, (model, frame) => {
      shapeWindow([10, 11, 12, 13], [14])(model, frame);
    }, agreedCalls), req, options);
    expect(staggeredCalls.length).toBe(agreedCalls.length);
    expect(staggered.requests_estimated).toBe(agreed.requests_estimated);
    const agreedDay = agreed.days[0]!;
    expect(agreedDay.kind === 'compared' && agreedDay.agreement).toMatchObject({
      verdict: 'agree_window',
      shared_hazards: { storm: { hours: ['15:00'], cores: ['icon', 'fv3'] } }
    });

    // Mixed coverage: both families report storm at 17:00 local (16:00 UTC, last daylight hour),
    // and only GFS holds and reports storm at 18:00 local (17:00 UTC, after sunset inside the 3 h guard).
    const mixedRuns = [cloneModel('icon-eu', through(16)), cloneModel('gfs')];
    const mixed = await compareForecast(multiClient(mixedRuns, (model, frame) => {
      shapeWindow([11, 12, 13, 14], model === 'icon-eu' ? [16] : [16, 17])(model, frame);
    }), req, options);
    const mixedDay = mixed.days[0]!;
    expect(mixedDay.kind).toBe('compared');
    if (mixedDay.kind !== 'compared') return;
    expect(mixedDay.agreement).toMatchObject({
      verdict: 'agree_window',
      agreed_hours: ['12:00', '13:00', '14:00', '15:00'],
      shared_hazards: {
        storm: {
          hours: ['17:00', '18:00'],
          cores: ['fv3', 'icon'],
          cores_by_hour: { '17:00': ['fv3', 'icon'], '18:00': ['fv3'] }
        }
      }
    });
    expect(mixedDay.models.find(m => m.model === 'icon-eu')?.hazard_hours).toEqual({ storm: ['17:00'] });
    expect(mixedDay.models.find(m => m.model === 'gfs')?.hazard_hours).toEqual({ storm: ['17:00'] });
    expect(mixedDay.meaning).toContain('FV3 and ICON show storm at 17:00, and FV3 shows storm at 18:00');

    // Multi-member family horizon step-down: icon-ch1 is reference (ordered before gfs and icon-eu)
    // and ends at 18:00 local (17:00 UTC), while icon-eu reaches 19:00 local (18:00 UTC) and gfs reaches 20:00 local.
    // 18:00 and 19:00 both keep canonical ['icon', 'fv3'] core order and group together in meaning.
    const steppedRuns = [cloneModel('icon-ch1', through(17)), cloneModel('gfs'), cloneModel('icon-eu', through(18))];
    const stepped = await compareForecast(multiClient(steppedRuns, (model, frame) => {
      const storms = model === 'icon-ch1' ? [17] : model === 'icon-eu' ? [17, 18] : [17, 18, 19];
      shapeWindow([13, 14, 15, 16], storms)(model, frame);
    }), req, options);
    const steppedDay = stepped.days[0]!;
    expect(steppedDay.kind).toBe('compared');
    if (steppedDay.kind !== 'compared') return;
    expect(steppedDay.reference.model).toBe('icon-ch1');
    expect(steppedDay.models.map(m => m.model)).toEqual(['icon-ch1', 'gfs', 'icon-eu']);
    expect(steppedDay.agreement).toMatchObject({
      verdict: 'agree_window',
      agreed_hours: ['14:00', '15:00', '16:00', '17:00'],
      shared_hazards: {
        storm: {
          hours: ['18:00', '19:00', '20:00'],
          cores: ['icon', 'fv3'],
          cores_by_hour: { '18:00': ['icon', 'fv3'], '19:00': ['icon', 'fv3'], '20:00': ['fv3'] }
        }
      }
    });
    expect(steppedDay.meaning).toContain('ICON and FV3 show storm at 18:00, 19:00, and FV3 shows storm at 20:00');
  });

  it('excludes displaced runs from trend chains and since_run without opening them, picks same-cycle alternatives, and rechecks mid-read', async () => {
    const HOUR = 3_600_000, cycle = Date.parse(build.manifest.cycle);
    const cloneRun = (buildId: string, shiftH: number): PinnedBuild => {
      const shifted = JSON.parse(JSON.stringify(build).replaceAll(build.manifest.buildId, buildId)) as PinnedBuild;
      shifted.manifest.cycle = new Date(cycle + shiftH * HOUR).toISOString();
      return shifted;
    };
    const b06New = cloneRun('20261029T180000Z-00000000-0000-0000-0000-000000000002', -6);
    const b06Old = cloneRun('20261029T180000Z-00000000-0000-0000-0000-000000000001', -6);
    const b12 = cloneRun('20261029T120000Z-00000000-0000-0000-0000-000000000000', -12);
    const entry = (run: PinnedBuild, extraH?: number) => ({ buildId: run.manifest.buildId, cycle: run.manifest.cycle, expiresAt: extraH === undefined ? run.manifest.expiresAt : new Date(cycle + extraH * HOUR).toISOString(), manifestKey: `builds/gfs/${run.manifest.buildId}/manifest.json` });
    const makeClient = (opts: { retained: ReturnType<typeof entry>[]; rolledBackFrom?: string[]; activation?: [number, number]; onRun?: (id: string, api: LaunchClient) => void; calls: string[] }) => {
      const byId = new Map([build, b06New, b06Old, b12].map(r => [r.manifest.buildId, r]));
      const api = new LaunchClient({ baseUrl: 'https://api.test', now: () => now, fetchImpl: async input => {
        const url = new URL(String(input));
        opts.calls.push(url.pathname);
        if (url.pathname.endsWith('/latest') && !url.pathname.includes('/gfs/')) return new Response(JSON.stringify({ error: { code: 'not-found', message: 'none' } }), { status: 404, headers: { 'content-type': 'application/json' } });
        if (url.pathname.endsWith('/catalog')) return new Response(JSON.stringify({ models: [{ model: 'gfs', available: true, cycle: build.manifest.cycle }] }), { headers: { 'content-type': 'application/json' } });
        if (url.pathname.endsWith('/latest')) {
          const latest = fixtureLatest(build.manifest);
          latest.pointer!.retained = opts.retained;
          if (opts.rolledBackFrom) (latest.pointer as { rolledBackFrom?: string[] }).rolledBackFrom = opts.rolledBackFrom;
          if (opts.activation) (latest.pointer as { activation?: [number, number] }).activation = opts.activation;
          return new Response(JSON.stringify(latest), { headers: { 'content-type': 'application/json' } });
        }
        const match = /\/v1\/models\/gfs\/runs\/([^/]+)$/.exec(url.pathname);
        if (match) {
          opts.onRun?.(match[1]!, api);
          return new Response(JSON.stringify(byId.get(match[1]!)!.manifest), { headers: { 'content-type': 'application/json' } });
        }
        const runMatch = /\/v1\/models\/gfs\/runs\/([^/]+)\//.exec(url.pathname);
        const target = byId.get(runMatch?.[1] ?? build.manifest.buildId)!;
        return new Response(JSON.stringify(fixturePointFetch(target, url.href)), { headers: { 'content-type': 'application/json' } });
      } });
      return api;
    };

    // Same-cycle alternative: b06New displaced -> b06Old selected, b06New never opened, 6 h spacing kept with b12.
    const sameCalls: string[] = [];
    const sameAns = await compareForecast(makeClient({ retained: [entry(build), entry(b06New, 50), entry(b06Old, 48), entry(b12, 48)], rolledBackFrom: [b06New.manifest.buildId], activation: [1, 3], calls: sameCalls }), place, options);
    const sameDay = sameAns.days[0]!;
    expect(sameDay.kind).toBe('compared');
    if (sameDay.kind !== 'compared') return;
    expect(sameDay.trend.runs.map(r => r.run)).toEqual([build.manifest.buildId, b06Old.manifest.buildId, b12.manifest.buildId]);
    expect(sameCalls.some(path => path.includes(b06New.manifest.buildId))).toBe(false);

    // Known displaced since_run is rejected BEFORE calling api.run and reports since_run_gone.
    const sinceCalls: string[] = [];
    const sinceAns = await compareForecast(makeClient({ retained: [entry(build), entry(b06New)], rolledBackFrom: [b06New.manifest.buildId], activation: [1, 3], calls: sinceCalls }), { ...place, since_run: b06New.manifest.buildId }, options);
    const sinceDay = sinceAns.days[0]!;
    expect(sinceDay.kind === 'compared' && sinceDay.trend).toMatchObject({ verdict: 'not_compared', reason: 'since_run_gone' });
    expect(sinceCalls.some(path => path.includes(b06New.manifest.buildId))).toBe(false);

    // Discovery during pending read of an earlier trend run rejects it before committing and leaves uncompared state.
    const midCalls: string[] = [];
    const midAns = await compareForecast(makeClient({
      retained: [entry(build), entry(b06Old)],
      calls: midCalls,
      onRun: (id, api) => {
        if (id === b06Old.manifest.buildId) api.rollbacks.observe({ model: 'gfs', latestBuildId: build.manifest.buildId, rolledBackFrom: [id], activation: [1, 4] }, now);
      }
    }), place, options);
    const midDay = midAns.days[0]!;
    expect(midDay.kind === 'compared' && midDay.trend).toMatchObject({ verdict: 'not_compared' });
  });

  it('cuts off live daylight at exact sunset, preserves lookahead before sunset, and avoids weather reads after sunset', async () => {
    const sunset = siteDay('2026-10-30', 'Europe/Zurich', place).sun!.sunset;
    // 1 second before sunset: 17:00 local (16:00 UTC) is still live and post-sunset lookahead (18:00 local = 17:00 UTC) splits on storm.
    const beforeCalls: string[] = [];
    const before = await compareForecast(multiClient(both, (model, frame) => {
      shapeWindow([16], model === 'icon-eu' ? [17] : [])(model, frame);
    }, beforeCalls, sunset - 1000), req, { ...options, now: () => sunset - 1000 });
    const beforeDay = before.days[0]!;
    expect(beforeDay.kind).toBe('compared');
    if (beforeDay.kind !== 'compared') return;
    expect(beforeDay.models.every(m => m.windows.length === 1 && m.windows[0]!.from === '17:00' && m.windows[0]!.to === '17:00')).toBe(true);
    expect(beforeDay.agreement).toMatchObject({ verdict: 'split', differ: [expect.objectContaining({ what: 'hazard', high: 'storm', models_high: ['icon-eu'], hours: ['18:00'] })] });
    expect(beforeCalls.some(path => /\/(sample|profile)$/.test(path))).toBe(true);

    // At sunset and 1 second after sunset: no live window remains, meaning says no daylight left, and zero weather pages are read.
    for (const clock of [sunset, sunset + 1000]) {
      const calls: string[] = [];
      const ans = await compareForecast(client(calls), { ...place, date: '2026-10-30' }, { ...options, now: () => clock });
      const day = ans.days[0]!;
      expect(day.kind).toBe('compared');
      if (day.kind !== 'compared') return;
      expect(day.agreement).toMatchObject({ verdict: 'not_judged', reason: 'no_daylight_left' });
      expect(day.meaning).toMatch(/^Agreement is not established: no daylight hours are left in the day/);
      expect(day.models.every(m => m.windows.length === 0)).toBe(true);
      expect(ans.requests_estimated).toBe(0);
      expect(calls.filter(path => /\/(sample|profile)$/.test(path))).toEqual([]);
    }

    // Shared gap inside required coverage: both models omit 12:00 UTC (13:00 local) -> unchecked_hours, never agree_no_window.
    const gapHours = through(24).filter(h => h !== 12);
    const gapRuns = [cloneModel('icon-eu', gapHours), cloneModel('gfs', gapHours)];
    const gapAns = await compareForecast(multiClient(gapRuns, shapeWindow([])), req, options);
    const gapDay = gapAns.days[0]!;
    expect(gapDay.kind).toBe('compared');
    if (gapDay.kind !== 'compared') return;
    expect(gapDay.agreement).toMatchObject({ verdict: 'not_judged', reason: 'unchecked_hours', unchecked_hours: ['13:00'] });
    expect(gapDay.models.find(row => row.model === 'gfs')).toMatchObject({ visibility_unread_hours: ['13:00'] });
    expect(gapDay.unread_models).toMatchObject({ 'icon-eu': '1_hours_missing', gfs: '1_hours_missing' });
  });

  it('handles polar day, polar night, and fractional UTC offsets consistently', async () => {
    const shiftBuild = (model: 'icon-eu' | 'gfs', cycleIso: string): PinnedBuild => {
      const copy = cloneModel(model, through(48)), cycleMs = Date.parse(cycleIso);
      copy.manifest.cycle = cycleIso;
      copy.manifest.createdAt = cycleIso;
      copy.manifest.expiresAt = new Date(cycleMs + 72 * 3_600_000).toISOString();
      copy.manifest.descriptors.bounds = [...getProduct(model)!.bounds];
      copy.manifest.frames = copy.manifest.frames.map((frame, i) => {
        const ms = cycleMs + (i + 1) * 3_600_000;
        return { ...frame, validTime: new Date(ms).toISOString(), intervalStart: new Date(ms - 3_600_000).toISOString(), intervalEnd: new Date(ms).toISOString() };
      });
      return copy;
    };
    // Polar day in Tromso (2026-06-21, Europe/Oslo UTC+2, covered by icon-eu up to 70.5 N): after 18:00 local, reads remaining daylight through 23:00 local (21:00 UTC) instead of stopping at 18:00 + 3h.
    const tromso = { lat: 69.65, lon: 18.95 };
    const polarDayNow = Date.parse('2026-06-21T17:30:00Z'); // 19:30 local
    const polarRuns = [shiftBuild('icon-eu', '2026-06-21T12:00:00Z')];
    const polarOpen = await compareForecast(multiClient(polarRuns, shapeWindow([20, 21]), [], polarDayNow), { ...tromso, date: '2026-06-21', launch_altitude_msl_m: 1500 }, { ...options, now: () => polarDayNow });
    const polarDay = polarOpen.days[0]!;
    expect(polarDay.kind).toBe('compared');
    if (polarDay.kind !== 'compared') return;
    expect(polarDay.agreement).toMatchObject({ verdict: 'one_core' });
    expect(polarDay.models).toEqual([expect.objectContaining({ model: 'icon-eu', state: 'read', windows: [{ from: '22:00', to: '23:00' }] })]);

    // Polar night in Tromso (2026-12-21): no daylight left and zero weather page reads (requests_estimated === 0, no profile reads).
    const polarNightNow = Date.parse('2026-12-21T10:00:00Z');
    const polarNightRuns = [shiftBuild('icon-eu', '2026-12-21T06:00:00Z')];
    const polarNightCalls: string[] = [];
    const polarNight = await compareForecast(multiClient(polarNightRuns, shapeWindow([]), polarNightCalls, polarNightNow), { ...tromso, date: '2026-12-21' }, { ...options, now: () => polarNightNow });
    expect(polarNight.days[0]).toMatchObject({ kind: 'compared', agreement: { verdict: 'not_judged', reason: 'no_daylight_left' } });
    expect(polarNight.requests_estimated).toBe(0);
    expect(polarNightCalls.filter(path => path.endsWith('/profile'))).toEqual([]);

    // Fractional UTC offset (Australia/Adelaide, UTC+10:30 on 2026-10-30): 1s before sunset keeps the :30 window, at sunset cuts off with zero weather reads.
    const adelaide = { lat: -34.9, lon: 138.6 };
    const adelaideSunset = siteDay('2026-10-30', 'Australia/Adelaide', adelaide).sun!.sunset;
    const adelaideRuns = [shiftBuild('gfs', '2026-10-30T00:00:00Z')];
    const lastUtc = Math.floor(adelaideSunset / 3_600_000) * 3_600_000;
    const beforeAdelaide = await compareForecast(multiClient(adelaideRuns, shapeWindow([new Date(lastUtc).getUTCHours()]), [], adelaideSunset - 1000), { ...adelaide, date: '2026-10-30', launch_altitude_msl_m: 1500 }, { ...options, now: () => adelaideSunset - 1000 });
    expect(beforeAdelaide.days[0]).toMatchObject({ kind: 'compared', agreement: { verdict: 'one_core' }, models: [expect.objectContaining({ windows: [expect.objectContaining({ from: expect.stringMatching(/:30$/) })] })] });
    const atAdelaideCalls: string[] = [];
    const atAdelaide = await compareForecast(multiClient(adelaideRuns, shapeWindow([new Date(lastUtc).getUTCHours()]), atAdelaideCalls, adelaideSunset), { ...adelaide, date: '2026-10-30', launch_altitude_msl_m: 1500 }, { ...options, now: () => adelaideSunset });
    expect(atAdelaide.days[0]).toMatchObject({ kind: 'compared', agreement: { verdict: 'not_judged', reason: 'no_daylight_left' } });
    expect(atAdelaide.requests_estimated).toBe(0);
    expect(atAdelaideCalls.filter(path => path.endsWith('/profile'))).toEqual([]);
  });
});
