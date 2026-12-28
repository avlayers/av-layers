import { expect, it, vi } from 'vitest';
import { fixtureBuild } from '~tests/forecast-fixture';
import { driverLink, taskInput, taskLink } from '../src/task-link.ts';
import { task } from '../src/task.ts';
import { LaunchClient } from '../src/upstream.ts';

const build = fixtureBuild(), valid = build.manifest.frames[3]!.validTime, start = Date.parse(valid);
const appOrigin = 'https://windmark.app', options = { appOrigin, signal: new AbortController().signal, now: () => start };
const points = [{ lat: 47.15, lon: 11.31 }, { lat: 47.06, lon: 11.24 }, { lat: 47.11, lon: 11.23 }];
const pace = { speed_kmh: 28, speed_basis: 'ground' as const };
const scheduled = taskLink(options, build, valid, points, pace, start, [22.5, 37.5], 450, 'hang-glider');

it('opens a latest-forecast driver page with one schedule and no legacy timing fields', () => {
  const { driver_url: url, driver_forecast } = driverLink(scheduled, build)!;
  const { searchParams: params, pathname } = new URL(url);
  expect([driver_forecast, pathname, params.get('driver')]).toEqual(['latest', '/v2/', '1']);
  expect(['run', 'routeLegs', 'routeDwell'].some(key => params.has(key))).toBe(false);
  const input = taskInput({ url }, appOrigin);
  expect(input).toMatchObject({ ...pace, start: valid, model: build.manifest.model, points, legSpeeds: [22.5, 37.5],
    dwellS: 450, wing: 'hang-glider', schedule: { buildId: build.manifest.buildId, cycle: Date.parse(build.manifest.cycle) } });
  expect(input.run).toBeUndefined();
  expect(() => taskInput({ url: url.replace('hang-glider', 'unknown') }, appOrigin)).toThrow('complete Windmark');
  expect(() => taskInput({ url: url + '&routeDwell=450' }, appOrigin)).toThrow('complete Windmark');
  expect(() => taskInput({ url, model: 'auto' }, appOrigin)).toThrow('fresh calculation');
  const manual = taskInput({ url, speed_kmh: 30, speed_basis: 'still_air' }, appOrigin);
  expect(manual).toMatchObject({ speed_kmh: 30, speed_basis: 'still_air', schedule: undefined, dwellS: undefined, legSpeeds: undefined });
});

it('requires a new pace after build replacement before reading route fields', async () => {
  const api = new LaunchClient({ baseUrl: 'https://api.test', fetchImpl: async () => { throw new Error('unexpected network'); } });
  vi.spyOn(api, 'latest').mockResolvedValue(fixtureBuild({ buildId: build.manifest.buildId.slice(0, -1) + '1' }));
  const run = vi.spyOn(api, 'run');
  await expect(task(api, { url: driverLink(scheduled, build)!.driver_url }, options)).rejects.toThrow('forecast changed');
  expect(run).not.toHaveBeenCalled();
});

it('shares a manual driver page, and omits the page for a schedule without a reproducible wing', () => {
  const url = taskLink(options, build, valid, points, pace, start);
  expect(taskInput({ url: driverLink(url, build)!.driver_url }, appOrigin)).toMatchObject({ ...pace, points });
  expect(driverLink(taskLink(options, build, valid, points, pace, start, [20, 40], 300), build)).toBeUndefined();
});
