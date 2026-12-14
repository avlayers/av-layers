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
