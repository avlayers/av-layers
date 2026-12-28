import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@av/client';
import { fixtureLatest } from '~tests/forecast-fixture';
import { fixturePointFetch, retainedProfileBuild } from '~tests/client-point-fixture';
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
    expect(day.meaning).toMatch(/^Only one model family's runs reach these hours/);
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
});
