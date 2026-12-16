import { expect, it, vi } from 'vitest';
import { routePackHazardValues } from '@av/client';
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
