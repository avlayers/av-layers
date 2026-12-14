import { expect, it, vi } from 'vitest';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { routePackSurface } from '@av/contracts/route-pack';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { RouteForecast } from './route-forecast';

it('tells a read that lost a pack from one past the run, and reads the pack again next time', async () => {
  const build = fixtureBuild(), point = prepareGridGeometry(routePackSurface(build.manifest.surfaces)!.grid).gridToGeographic(0, 0)!;
  const sample = { ...point, atM: 0, leg: 0, etaMs: 0, frame: build.manifest.frames[0]!.id }, past = { ...sample, frame: null };
  const routePack = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(null);
  const forecast = new RouteForecast({ routePack }), signal = new AbortController().signal;
  expect(await forecast.read(build, [sample], signal)).toEqual([null]);
  expect(forecast.failed(build, [sample])).toBe(true);
  expect(forecast.failed(build, [past])).toBe(false);
  await forecast.read(build, [sample], signal);
  expect(routePack).toHaveBeenCalledTimes(2);
  expect(forecast.failed(build, [sample])).toBe(false);
});
