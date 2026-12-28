import { expect, it, vi } from 'vitest';
import { deferred, fakeFetch, untilAbort } from '~tests/client-fetch';
import { ApiClient } from '../client-api.ts';
import { createForecastRequestScheduler, ForecastCapacityError } from '../client-request-scheduler.ts';
import { routePackHazardValues, routePackReads } from '../client-route.ts';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { routePackSurface } from '@av/contracts/route-pack';
import { fixtureBuild } from '~tests/forecast-fixture';
import { RouteForecast } from './forecast.ts';
import type { RouteSample } from './model.ts';

it('tells a read that lost a pack from one past the run, and reads the pack again next time', async () => {
  const build = fixtureBuild(), point = prepareGridGeometry(routePackSurface(build.manifest.surfaces)!.grid).gridToGeographic(0, 0)!;
  const sample = { ...point, atM: 0, leg: 0, etaMs: 0, frame: build.manifest.frames[0]!.id }, past = { ...sample, frame: null };
  const routePack = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(null);
  const forecast = new RouteForecast({ routePack }), signal = new AbortController().signal, read = async (samples: RouteSample[]) => {
    const lost = new Set<string>();
    await forecast.read(build, samples, signal, 'foreground', undefined, lost);
    return lost.size;
  };
  expect(await read([sample])).toBe(1);
  expect(await read([past])).toBe(0);
  expect(await read([sample])).toBe(0);
  expect(routePack).toHaveBeenCalledTimes(2);
  expect(forecast.readIfLoaded(build, sample)).toEqual({ hit: true, value: null });
  expect(routePack).toHaveBeenCalledTimes(2);
});

function longRoute() {
  const build = fixtureBuild({ model: 'gfs' });
  const grid = prepareGridGeometry(routePackSurface(build.manifest.surfaces)!.grid);
  const samples = Array.from({ length: 60 }, (_, i) => ({
    ...grid.gridToGeographic(16 * i + 3, 20)!, atM: i * 1000, leg: 0, etaMs: 0, frame: build.manifest.frames[0]!.id
  }));
  return { build, samples };
}

it('reads each pack once across a row larger than the settled cache, then releases it', async () => {
  const { build, samples } = longRoute();
  const routePack = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(null);
  const forecast = new RouteForecast({ routePack }), signal = new AbortController().signal;
  const held = new Set<string>(), lost = new Set<string>();
  const read = () => forecast.read(build, samples, signal, 'background', undefined, lost, held);
  await read();
  const requests = routePack.mock.calls.length;
  expect(requests).toBeGreaterThan(48);
  expect(lost.size).toBe(1);
  await forecast.read(build, samples, signal, 'background', undefined, lost, held, routePackHazardValues);
  expect(routePack).toHaveBeenCalledTimes(requests);
  forecast.release(held);
  await forecast.read(build, samples, signal);
  expect(routePack.mock.calls.length).toBeGreaterThan(requests + 1);
});

it('evicts excess packs that arrive after a row closes', async () => {
  const { build, samples } = longRoute();
  const controller = new AbortController(), held = new Set<string>();
  let resolve!: (value: null) => void;
  const promise = new Promise<null>(done => { resolve = done; });
  const routePack = vi.fn().mockReturnValue(promise), forecast = new RouteForecast({ routePack });
  const pending = forecast.read(build, samples, controller.signal, 'background', undefined, new Set(), held);
  controller.abort();
  forecast.release(held);
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  const requested = routePack.mock.calls.length;
  resolve(null);
  await promise;
  await forecast.read(build, samples, new AbortController().signal);
  expect(routePack.mock.calls.length).toBeGreaterThan(requested);
});

it('reduces each column exactly once and publishes independent snapshots only after its last donor settles', async () => {
  const { build, samples } = longRoute();
  const grid = prepareGridGeometry(routePackSurface(build.manifest.surfaces)!.grid);
  const seam = { ...samples[0]!, ...grid.gridToGeographic(15.5, 20)! };
  const columns = [samples[0]!, seam, samples[1]!];
  expect(routePackReads(build, columns).packs).toHaveLength(2);
  const second = deferred<null>(), first = deferred();
  const routePack = vi.fn().mockResolvedValueOnce(null).mockReturnValueOnce(second.promise);
  const forecast = new RouteForecast({ routePack }), signal = new AbortController().signal;
  const reduce = vi.fn(() => null);
  const progress = vi.fn(() => first.resolve());
  const pending = forecast.read(build, columns, signal, 'foreground', progress, undefined, undefined, reduce);
  await first.promise;
  expect(reduce).toHaveBeenCalledTimes(1);
  expect(forecast.version).toBe(1);
  second.resolve(null);
  await pending;
  expect(reduce).toHaveBeenCalledTimes(3);
  expect(progress).toHaveBeenNthCalledWith(1, [null, null, null], new Set([0]));
  expect(progress).toHaveBeenNthCalledWith(2, [null, null, null], new Set([0, 1, 2]));
  const version = forecast.version;
  await forecast.read(build, columns, signal);
  expect(forecast.version).toBe(version);
  forecast.dispose();
  expect(forecast.version).toBeGreaterThan(version);
});

it.each([true, false])('promotes a shared departure pack and keeps its priority on retry, queued %s', async queued => {
  const { build, samples } = longRoute(), selected = samples.slice(0, 1);
  const gate = deferred<Response>(), fetchImpl = fakeFetch(() => gate.promise);
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 2 });
  scheduler.setForegroundPending(1, queued);
  const forecast = new RouteForecast(new ApiClient({ baseUrl: 'https://api.test', fetchImpl: scheduler.fetch, now: () => 0, retryDelayMs: 0 }));
  const older = new AbortController(), held = new Set<string>();
  const row = forecast.read(build, selected, older.signal, 'background', undefined, new Set(), held);
  expect(scheduler.detail().backgroundActive).toBe(queued ? 0 : 1);
  expect(scheduler.stats().queued).toBe(queued ? 1 : 0);
  older.abort();
  forecast.release(held);
  const now = forecast.read(build, selected, new AbortController().signal);
  await expect(row).rejects.toMatchObject({ name: 'AbortError' });
  expect(scheduler.detail().backgroundActive).toBe(0);
  expect(fetchImpl).toHaveBeenCalledOnce();
  if (queued) expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ priority: 'high' });
  expect(fetchImpl.mock.calls[0]![1]!.signal!.aborted).toBe(false);
  fetchImpl.mockResolvedValueOnce(Response.json({}, { status: 404 }));
  gate.resolve(Response.json({}, { status: 503 }));
  expect(await now).toEqual([null]);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(fetchImpl.mock.calls[1]![1]).toMatchObject({ priority: 'high' });
  expect(scheduler.stats()).toEqual({ active: 0, queued: 0 });
  scheduler.dispose();
});

it('cancels the abandoned body and queue while retaining a second reader', async () => {
  const { build, samples } = longRoute();
  const fetchImpl = fakeFetch((_, init) => untilAbort(init));
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 1 });
  const forecast = new RouteForecast(new ApiClient({ baseUrl: 'https://api.test', fetchImpl: scheduler.fetch, now: () => 0 }));
  const a = new AbortController(), b = new AbortController();
  const one = forecast.read(build, samples.slice(0, 3), a.signal);
  const two = forecast.read(build, samples.slice(0, 1), b.signal);
  expect(scheduler.stats()).toEqual({ active: 1, queued: 2 });
  a.abort();
  await expect(one).rejects.toMatchObject({ name: 'AbortError' });
  expect(scheduler.stats()).toEqual({ active: 1, queued: 0 });
  b.abort();
  await expect(two).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(fetchImpl.mock.calls[0]![1]!.signal!.aborted).toBe(true);
  expect(scheduler.stats()).toEqual({ active: 0, queued: 0 });
  scheduler.dispose();
});

it.each(['resolve', 'reject'] as const)('a late %s cannot settle or evict the replacement for the same key', async action => {
  const { build, samples } = longRoute(), selected = samples.slice(0, 1);
  const abandoned = deferred<null>(), current = deferred<null>();
  const routePack = vi.fn().mockReturnValueOnce(abandoned.promise).mockReturnValue(current.promise);
  const forecast = new RouteForecast({ routePack }), one = new AbortController(), signal = new AbortController().signal;
  const first = forecast.read(build, selected, one.signal);
  one.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  expect(routePack.mock.calls[0]![3].aborted).toBe(true);
  const next = forecast.read(build, selected, signal);
  abandoned[action](null);
  await abandoned.promise.catch(() => {});
  expect(forecast.readIfLoaded(build, selected[0]!)).toEqual({ hit: false });
  const joined = forecast.read(build, selected, signal);
  current.resolve(null);
  await Promise.all([next, joined]);
  expect(routePack).toHaveBeenCalledTimes(2);
  expect(forecast.version).toBe(1);
});

it('requests a speculative Ground block again when the scheduler could not admit it', async () => {
  const { build, samples } = longRoute(), gate = deferred<null>();
  const routePack = vi.fn().mockReturnValueOnce(gate.promise)
    .mockRejectedValueOnce(new ForecastCapacityError('capacity', 'queue full')).mockResolvedValue(null);
  const forecast = new RouteForecast({ routePack }), signal = new AbortController().signal;
  const chart = samples.slice(0, 1), extra = samples.slice(1, 2), held = new Set<string>(), lost = new Set<string>();
  const first = forecast.read(build, chart, signal, 'foreground', undefined, lost, held, undefined, () => extra);
  expect(routePack).toHaveBeenCalledTimes(2);
  gate.resolve(null);
  await first;
  await forecast.read(build, extra, signal, 'foreground', undefined, lost, held, routePackHazardValues);
  expect(routePack).toHaveBeenCalledTimes(3);
  expect(lost.size).toBe(0);
  forecast.release(held);
});

it('drops an abandoned speculative failure before an immediate edit requests the same block', async () => {
  const { build, samples } = longRoute(), gate = deferred<null>();
  const routePack = vi.fn().mockReturnValueOnce(gate.promise).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(null);
  const forecast = new RouteForecast({ routePack }), older = new AbortController(), held = new Set<string>();
  const extra = samples.slice(1, 2), lost = new Set<string>();
  const initial = forecast.read(build, samples.slice(0, 1), older.signal, 'foreground', undefined, undefined, held, undefined, () => extra);
  await Promise.resolve();
  older.abort();
  forecast.release(held);
  const replacement = forecast.read(build, extra, new AbortController().signal, 'foreground', undefined, lost);
  await expect(initial).rejects.toMatchObject({ name: 'AbortError' });
  await replacement;
  expect(routePack).toHaveBeenCalledTimes(3);
  expect(lost.size).toBe(0);
  expect(forecast.readIfLoaded(build, extra[0]!)).toEqual({ hit: true, value: null });
});
