import { expect, it, vi } from 'vitest';
import { outlookPointBuild, retainedPointBuild } from '~tests/client-point-fixture.ts';
import { deferred } from '~tests/client-fetch.ts';
import type { PointSeries, PointSeriesLoader } from './client-types.ts';
import { PointSeriesController } from './point-series-controller.ts';

const point = { lat: 40, lon: -100 };
const series: PointSeries = { layers: [], frames: [] };
const view = () => ({ onLoading: vi.fn(), onProgress: vi.fn(), onError: vi.fn() });

it('keeps the selected hour across horizons and drops callbacks from replaced and closed requests', async () => {
  const build = retainedPointBuild();
  const [first, second] = build.manifest.frames;
  const later = build.manifest.frames.at(-1)!;
  const day = deferred<PointSeries>(), forecast = deferred<PointSeries>();
  const load = vi.fn<PointSeriesLoader['load']>().mockReturnValueOnce(day.promise).mockReturnValueOnce(forecast.promise);
  const dispose = vi.fn();
  const controller = new PointSeriesController({ pointSeries: () => ({ load, dispose }) });
  controller.open(build, point);
  const opened = controller.current!, oldView = view(), newView = view();
  const loadingDay = controller.load('day', first.id, oldView);
  expect(controller.pending).toBe(true);
  expect(controller.selectFrame(opened, later.id)).toBe(false);
  controller.followMapFrame(second.id);

  const loadingForecast = controller.load('forecast', first.id, newView);
  const [, daySignal, dayOptions] = load.mock.calls[0];
  const [, forecastSignal, forecastOptions] = load.mock.calls[1];
  expect(daySignal?.aborted).toBe(true);
  expect(forecastOptions?.frameId).toBe(second.id);
  expect(controller.selectFrame(opened, later.id)).toBe(true);
  dayOptions?.onProgress?.(series, 24, true);
  day.reject(new Error('Old request failed'));
  await loadingDay;
  expect(oldView.onProgress).not.toHaveBeenCalled();
  expect(oldView.onError).not.toHaveBeenCalled();

  controller.close();
  expect(forecastSignal?.aborted).toBe(true);
  expect(dispose).not.toHaveBeenCalled();
  controller.open(build, point);
  expect(controller.selectFrame(opened, first.id)).toBe(false);
  forecastOptions?.onProgress?.(series, 40, false);
  forecast.resolve(series);
  await loadingForecast;
  expect(newView.onProgress).not.toHaveBeenCalled();
  expect(controller.frameId).toBeNull();
  expect(controller.pending).toBe(false);
  controller.close();
});

it('renders the latest available progress when the lazy chart is ready', async () => {
  const chart = deferred<void>(), adapter = view();
  const final: PointSeries = { layers: ['precip-rate'], frames: [] };
  const load: PointSeriesLoader['load'] = async (_horizon, _signal, options) => {
    options?.onProgress?.(series, 2, true);
    options?.onProgress?.(final, 2, false);
    return final;
  };
  const controller = new PointSeriesController({ pointSeries: () => ({ load, dispose() {} }) });
  controller.open(retainedPointBuild(), point);
  const pending = controller.load('day', null, { ...adapter, prepare: () => chart.promise });
  expect(adapter.onProgress).not.toHaveBeenCalled();
  chart.resolve();
  await pending;
  expect(adapter.onProgress).toHaveBeenCalledExactlyOnceWith(final, 2, false);
  expect(controller.pending).toBe(false);
});

it('reports a chart import failure and cancels its point reads', async () => {
  const adapter = view(), chart = deferred<void>();
  const load = vi.fn<PointSeriesLoader['load']>((_horizon, signal) => new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const controller = new PointSeriesController({ pointSeries: () => ({ load, dispose() {} }) });
  controller.open(retainedPointBuild(), point);
  const pending = controller.load('day', null, { ...adapter, prepare: () => chart.promise });
  chart.reject(new Error('Chart unavailable'));
  await pending;
  expect(load.mock.calls[0][1]?.aborted).toBe(true);
  expect(adapter.onError).toHaveBeenCalledExactlyOnceWith('Chart unavailable');
  expect(controller.pending).toBe(false);
});

it('closes a point while its chart is still preparing after the reads completed', async () => {
  const chart = deferred<void>(), adapter = view();
  const load: PointSeriesLoader['load'] = async (_horizon, _signal, options) => {
    options?.onProgress?.(series, 2, false);
    return series;
  };
  const dispose = vi.fn();
  const controller = new PointSeriesController({ pointSeries: () => ({ load, dispose }) });
  controller.open(retainedPointBuild(), point);
  const pending = controller.load('day', null, { ...adapter, prepare: () => chart.promise });
  controller.dispose();
  await pending;
  expect(dispose).toHaveBeenCalledOnce();
  chart.resolve();
  await chart.promise;
  expect(adapter.onProgress).not.toHaveBeenCalled();
  expect(adapter.onError).not.toHaveBeenCalled();
});

it('reuses a recently closed loader for the same build and point', () => {
  const build = retainedPointBuild(), other = { lat: 41, lon: -101 };
  const pointSeries = vi.fn(() => ({ load: vi.fn<PointSeriesLoader['load']>(), dispose: vi.fn() }));
  const controller = new PointSeriesController({ pointSeries });
  controller.open(build, point); controller.open(build, other);
  // A point within the key's rounding reuses the loader and reports the point that loader samples.
  controller.open(build, { lat: point.lat + 1e-7, lon: point.lon });
  expect(pointSeries).toHaveBeenCalledTimes(2);
  expect(controller.current!.point).toEqual(point);
  controller.dispose();
  for (const { value } of pointSeries.mock.results) expect(value.dispose).toHaveBeenCalledOnce();
});

it('drops retained loaders of other builds when the build changes', () => {
  const build = retainedPointBuild(), next = { ...build, manifest: { ...build.manifest, buildId: `${build.manifest.buildId}-next` } };
  const pointSeries = vi.fn(() => ({ load: vi.fn<PointSeriesLoader['load']>(), dispose: vi.fn() }));
  const controller = new PointSeriesController({ pointSeries });
  controller.open(build, point); controller.close();
  const [retained] = pointSeries.mock.results.map(result => result.value);
  controller.retainBuild(build.manifest.buildId);
  expect(retained.dispose).not.toHaveBeenCalled();
  controller.retainBuild(next.manifest.buildId);
  expect(retained.dispose).toHaveBeenCalledOnce();
  controller.open(next, point);
  expect(pointSeries).toHaveBeenCalledTimes(2);
});

it('keeps a focused outlook hour through the forecast load, and drops it when the point reopens', async () => {
  const build = outlookPointBuild(), tail = build.manifest.frames.at(-3)!, first = build.manifest.frames[0]!;
  const load = vi.fn<PointSeriesLoader['load']>().mockResolvedValue(series);
  const controller = new PointSeriesController({ pointSeries: () => ({ load, dispose: vi.fn() }) });
  controller.open(build, point);
  await controller.load('day', first.id, view());
  expect(controller.selectFrame(controller.current!, tail.id)).toBe(false);
  controller.focus(tail.id);
  await controller.load('forecast', first.id, view());
  expect(controller.frameId).toBe(tail.id);
  expect(load.mock.calls[1]![2]?.frameId).toBe(tail.id);
  // `open` resets the selection, so an outlook tap focuses only after the point has opened.
  controller.open(build, point);
  expect(controller.frameId).toBeNull();
});

it('lends the open or a retained loader for the same build and point without giving up its disposal', () => {
  const build = retainedPointBuild(), loaders: PointSeriesLoader[] = [];
  const controller = new PointSeriesController({ pointSeries: () => {
    const loader = { load: vi.fn(), dispose: vi.fn() };
    loaders.push(loader);
    return loader;
  } });
  expect(controller.held(build, point)).toBeNull();
  controller.open(build, point);
  expect(controller.held(build, point)).toBe(loaders[0]);
  controller.close();
  expect(controller.held(build, { ...point })).toBe(loaders[0]);
  expect(controller.held(build, { lat: 41, lon: -100 })).toBeNull();
  expect(loaders[0]!.dispose).not.toHaveBeenCalled();
  controller.dispose();
  expect(controller.held(build, point)).toBeNull();
});
