import { expect, it, vi } from 'vitest';
import { fixtureBuild } from '~tests/forecast-fixture';
import { previewQuery } from '../../preview/src/features/navigation/url-state.ts';
import { readLink as readV2Link } from '../../../packages/state/src/link/read.ts';
import { appLink } from '../src/runs.ts';
import { driverLink, taskInput, taskLink } from '../src/task-link.ts';
import { task } from '../src/task.ts';
import { LaunchClient } from '../src/upstream.ts';

const build = fixtureBuild(), valid = build.manifest.frames[3]!.validTime, start = Date.parse(valid), arrival = start + 5_400_000;
const appOrigin = 'https://windmark.app', options = { appOrigin, signal: new AbortController().signal, now: () => start };
const points = [{ lat: 47.15, lon: 11.31 }, { lat: 47.06, lon: 11.24 }, { lat: 47.11, lon: 11.23 }];
const pace = { speed_kmh: 28, speed_basis: 'ground' as const };
const scheduled = taskLink(options, build, valid, points, pace, start, [22.5, 37.5], 450, 'hang-glider');

it('opens a latest-forecast driver page with one schedule and no legacy timing fields', () => {
  const { driver_url: url, driver_forecast } = driverLink(scheduled, build, arrival)!;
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

it('preserves the other linked units when a pilot changes climb units', () => {
  const url = scheduled + '&units=imperial&wunit=kmh';
  const input = taskInput({ url, units: { climb: 'm/s' } }, appOrigin);
  const updated = taskLink(options, build, valid, points, input, start, input.legSpeeds, input.dwellS, input.wing);
  const expected = { system: 'imperial', wind: 'km/h', climb: 'm/s' };
  expect(taskInput({ url: updated }, appOrigin).units).toEqual(expected);
  expect(taskInput({ url: driverLink(updated, build, arrival)!.driver_url }, appOrigin).units).toEqual(expected);
  expect(taskInput({ url: scheduled }, appOrigin).units).toBeUndefined();
});

it('requires a new pace after build replacement before reading route fields', async () => {
  const api = new LaunchClient({ baseUrl: 'https://api.test', fetchImpl: async () => { throw new Error('unexpected network'); } });
  vi.spyOn(api, 'latest').mockResolvedValue(fixtureBuild({ buildId: build.manifest.buildId.slice(0, -1) + '1' }));
  const run = vi.spyOn(api, 'run');
  await expect(task(api, { url: driverLink(scheduled, build, arrival)!.driver_url }, options)).rejects.toThrow('forecast changed');
  expect(run).not.toHaveBeenCalled();
});

it('keeps short date-line driver links and omits a driver link when the v2 route would lose a leg', () => {
  const crossing = [{ lat: 0, lon: 179.9 }, { lat: 0, lon: -179.9 }];
  const crossingUrl = taskLink(options, build, valid, crossing, pace, start);
  expect(taskInput({ url: driverLink(crossingUrl, build, arrival)!.driver_url }, appOrigin).points).toEqual(crossing);
  const route = [{ lat: 70, lon: 1 }, { lat: 70, lon: 1.00001 }, { lat: 70, lon: 1.3 }];
  const url = taskLink(options, build, valid, route, pace, start);
  expect(taskInput({ url }, appOrigin).points).toEqual(route);
  expect(driverLink(url, build, arrival)).toBeUndefined();
});

it('shares a manual driver page, and omits the page for a schedule without a reproducible wing', () => {
  const url = taskLink(options, build, valid, points, pace, start);
  expect(taskInput({ url: driverLink(url, build, arrival)!.driver_url }, appOrigin)).toMatchObject({ ...pace, points });
  expect(driverLink(taskLink(options, build, valid, points, pace, start, [20, 40], 300), build, arrival)).toBeUndefined();
});

it('keeps app_url pinned to the run and schedule whichever app is in front, and reads /, /v1/ and /v2/ links', () => {
  const readAt = (href: string, front: 'v1' | 'v2') => {
    const { pathname, search } = new URL(href);
    const app = /^\/v1\/?$/.test(pathname) ? 'v1' : /^\/v2\/?$/.test(pathname) ? 'v2' : front;
    return app === 'v1' ? previewQuery(search, false) : { ...readV2Link(search), run: undefined, routeLegSpeeds: null, routeLaunchDwellS: null };
  };
  const pointUrl = appLink(appOrigin, build, points[0]!, valid).app_url!;
  for (const front of ['v1', 'v2'] as const) {
    expect(readAt(pointUrl, front).run).toBe(build.manifest.buildId);
    expect(readAt(scheduled, front)).toMatchObject({
      run: build.manifest.buildId,
      routeLegSpeeds: [22.5, 37.5],
      routeLaunchDwellS: 450
    });
  }
  const { search } = new URL(scheduled);
  for (const path of ['/', '/v1/', '/v2/']) {
    expect(taskInput({ url: `${appOrigin}${path}${search}` }, appOrigin)).toMatchObject({
      ...pace,
      model: build.manifest.model,
      run: build.manifest.buildId,
      points,
      legSpeeds: [22.5, 37.5],
      dwellS: 450,
      wing: 'hang-glider'
    });
  }
});
