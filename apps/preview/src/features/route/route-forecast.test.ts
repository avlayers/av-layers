import { expect, it, vi } from 'vitest';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { routePackSurface } from '@av/contracts/route-pack';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { RouteForecast } from './route-forecast';
import type { RouteSample } from './route-model';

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
  // readLoaded never triggers network requests, returning null for unloaded packs.
  expect(forecast.readLoaded(build, [sample])).toEqual([null]);
  expect(routePack).toHaveBeenCalledTimes(2);
});

it('reads each pack once across a row larger than the settled cache, then releases it', async () => {
  const build = fixtureBuild({ model: 'gfs' });
  const grid = prepareGridGeometry(routePackSurface(build.manifest.surfaces)!.grid);
  const samples = Array.from({ length: 60 }, (_, i) => ({
    ...grid.gridToGeographic(16 * i + 3, 20)!, atM: i * 1000, leg: 0, etaMs: 0, frame: build.manifest.frames[0]!.id
  }));
  const routePack = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(null);
  const forecast = new RouteForecast({ routePack }), signal = new AbortController().signal;
  const held = new Set<string>(), lost = new Set<string>();
  const read = () => forecast.read(build, samples, signal, 'background', undefined, lost, held);
  await read();
  const requests = routePack.mock.calls.length;
  expect(requests).toBeGreaterThan(48);
  expect(lost.size).toBe(1);
  await read();
  expect(routePack).toHaveBeenCalledTimes(requests);
  forecast.release(held);
  await forecast.read(build, samples, signal);
  expect(routePack.mock.calls.length).toBeGreaterThan(requests + 1);
});
