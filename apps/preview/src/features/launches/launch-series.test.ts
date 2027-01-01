import { expect, it, vi } from 'vitest';
import type { PointHorizon, PointSeries, PointSeriesLoader } from '@av/client';
import { deferred } from '~tests/client-fetch';
import { fixtureBuild } from '~tests/forecast-fixture';
import { createLaunchSeries } from './launch-series';

function setup() {
  const build = fixtureBuild(), point = { lat: 45, lon: 6 }, frameId = build.manifest.frames[0]!.id;
  const requests: { horizon: PointHorizon; signal?: AbortSignal; send(series: PointSeries, loading: boolean): void }[] = [];
  const dispose = vi.fn();
  const load: PointSeriesLoader['load'] = (horizon, signal, options) => {
    const done = deferred<PointSeries>();
    requests.push({
      horizon, signal,
      send(series, loading) {
        options?.onProgress?.(series, build.manifest.frames.length, loading);
        if (!loading) done.resolve(series);
      }
    });
    return done.promise;
  };
  const stream = createLaunchSeries({ pointSeries: () => ({ load, dispose }) });
  const prepare = () => stream.prepare({ build, frameId }, point, new AbortController().signal);
  const stage = async (series: PointSeries, loading = false) => {
    const pending = prepare();
    requests.at(-1)!.send(series, loading);
    const prepared = await pending;
    if (typeof prepared !== 'object' || !('commit' in prepared)) throw new Error('expected a staged series');
    return prepared;
  };
  return { stream, stage, requests, dispose, frameId };
}

const day: PointSeries = { layers: ['star-rating'], frames: [] };
const full: PointSeries = { layers: ['star-rating', 'precip-rate'], frames: [] };

it('keeps the current stream private until accepted and extends the winning day once', async () => {
  const { stream, requests, stage, frameId } = setup();
  const staged = await stage(day);
  expect(stream.snapshot).toBeNull();
  expect(staged.commit()).toBe('ok');
  expect(stream.snapshot?.series).toBe(day);
  stream.extend(frameId);
  stream.extend(frameId);
  expect(requests.map(r => r.horizon)).toEqual(['day', 'forecast']);
  expect(stream.snapshot?.loading).toBe(true);
  requests[1]!.send(full, false);
  expect(stream.snapshot?.series).toBe(full);
  expect(stream.snapshot?.loading).toBe(false);
  stream.reset();
});

it('resumes the retained day and ignores a late completion after an interrupted switch', async () => {
  const { stream, requests, stage, frameId } = setup();
  (await stage(day, true)).commit();
  stream.interrupt();
  expect(requests[0]!.signal?.aborted).toBe(true);
  expect(stream.snapshot?.loading).toBe(false);
  stream.resume(frameId);
  expect(requests.map(r => r.horizon)).toEqual(['day', 'day']);
  requests[1]!.send(full, false);
  requests[0]!.send(day, false);
  expect(stream.snapshot?.series).toBe(full);
  stream.reset();
});

it('drops an expired stream and rejects a prepared replacement after teardown', async () => {
  const { stream, requests, stage, dispose, frameId } = setup();
  (await stage(day, true)).commit();
  stream.expire();
  stream.extend(frameId);
  requests[0]!.send(full, false);
  expect(stream.snapshot).toBeNull();
  expect(requests).toHaveLength(1);
  const pending = await stage(full, true);
  stream.reset();
  expect(pending.commit()).toEqual({ error: null });
  expect(stream.snapshot).toBeNull();
  expect(dispose).toHaveBeenCalledTimes(2);
});
