import { expect, it, vi } from 'vitest';
import { framePath, historyRunPath, historyRunsPath, latestManifestPath, latestPath, runPath } from '@av/contracts/paths';
import { createApp } from '../src/index';
import { ROUTES } from '../src/routes';
import { fetchApi, limiter, workerEnv } from './api-env';

const app = createApp();
const run = { model: 'icon-eu', buildId: '20261227-test' };
const root = runPath(run), history = historyRunPath(run);

it('keeps the same canonical paths in the API, client and offline cache', () => {
  const resolved = (path: string) => path.replace(':model', run.model).replace(':buildId', run.buildId).replace(':frame', 'f001');
  expect(latestPath(run.model)).toBe(resolved(ROUTES.latest.path));
  expect(latestManifestPath(run.model)).toBe('/v1/models/icon-eu/latest?expand=manifest');
  expect(root).toBe(resolved(ROUTES.build.path));
  expect(framePath(root, 'f001')).toBe(resolved(ROUTES.dataFrame.path));
  expect(historyRunsPath(run.model)).toBe(resolved(ROUTES.historyRuns.path));
  expect(history).toBe(resolved(ROUTES.historyRun.path));
});

it('encodes path segments once and rejects noncanonical paths before routing', async () => {
  const path = framePath(runPath({ model: 'a/b', buildId: 'c%d' }), 'e?f');
  expect(path).toBe('/v1/models/a%2Fb/runs/c%25d/data/e%3Ff');
  const numeric = limiter(false);
  expect((await fetchApi(app, path, workerEnv({}, { NUMERIC_RATE_LIMITER: numeric }))).status).toBe(400);
  expect(numeric.limit).not.toHaveBeenCalled();
});

const sample = ['/v1/events/lift-fallback', ...['sample', 'samples', 'profile', 'transect', 'route-pack', 'route-packs', 'route-estimate'].map(name => `${root}/${name}`)];
const numeric = [historyRunsPath(run.model), history, `${history}/launches/8/1/2`,
  ...['data-layout', 'data/f001', 'data/f001/pack', 'data/f001/wind/0', 'series', 'series/pack', 'launches/8/1/2', 'launch-hours/a5688aa65c09/f001/1/2', 'xc/0/0/0'].map(name => `${root}/${name}`)];

it('leaves the other routes unmetered', () => {
  const routes = Object.values(ROUTES);
  expect(routes.filter(r => r.limiter === 'Sample')).toHaveLength(sample.length);
  expect(routes.filter(r => r.limiter === 'Numeric')).toHaveLength(numeric.length);
  expect(routes.filter(r => r.limiter === 'ClientError')).toHaveLength(1);
});

it.each([...sample, ...numeric])('charges only the expected limiter before storage at %s', async path => {
  const get = vi.fn(), head = vi.fn(), list = vi.fn(), samples = limiter(false), tiles = limiter(false);
  const env = workerEnv({ get, head, list }, { SAMPLE_RATE_LIMITER: samples, NUMERIC_RATE_LIMITER: tiles });
  for (const [method, status] of [['OPTIONS', 204], ['GET', 429], ['HEAD', 429]] as const) {
    expect((await fetchApi(app, path, env, { init: { method } })).status).toBe(status);
  }
  expect(samples.limit).toHaveBeenCalledTimes(sample.includes(path) ? 2 : 0);
  expect(tiles.limit).toHaveBeenCalledTimes(numeric.includes(path) ? 2 : 0);
  for (const read of [get, head, list]) expect(read).not.toHaveBeenCalled();
});
