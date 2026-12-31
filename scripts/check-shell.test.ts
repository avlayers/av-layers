import { afterEach, expect, it, vi } from 'vitest';
import { ApiClient } from '@av/client';
import { FIXTURE_BUILD_ID as A, fixtureBuild } from '~tests/forecast-fixture';
import { checkLiveSite, checkShell, readLivePage } from './check-shell.js';

afterEach(() => vi.restoreAllMocks());

it.each([
  { ids: ['B', A], rolledBackFrom: ['B'], expected: A },
  { ids: ['B', 'C', A], rolledBackFrom: ['B'], expected: 'C' },
  { ids: ['B', 'C', A], rolledBackFrom: ['B', 'C'], expected: A },
  { ids: ['B', 'C', A], catalog: ['B'], rolledBackFrom: ['C'], expected: A },
  { ids: [A, 'expiring'], catalog: [A], latestBuildId: 'expiring', expected: 'expiring' },
  { ids: [A, 'B', 'C'], catalog: [A], latestBuildId: 'B', expected: 'C' },
  { ids: [A, 'B'], catalog: [A], latestBuildId: 'B', rolledBackFrom: ['B'], expected: undefined },
  { ids: [A, 'B'], expected: 'B' },
  { ids: ['expiring', A], expected: A },
  { ids: [], expected: A }
])('pins $expected for the launch smoke with retained $ids and withdrawals $rolledBackFrom', async ({ ids, catalog, latestBuildId, rolledBackFrom, expected }) => {
  const now = Date.parse('2026-10-30T06:00Z');
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const build = fixtureBuild(), { model, cycle } = build.manifest;
  const retained = ids.map(buildId => ({
    buildId, cycle, manifestKey: `builds/${model}/${buildId}/manifest.json`,
    expiresAt: new Date(now + (buildId === 'expiring' ? 120_000 : 120_001)).toISOString()
  }));
  vi.spyOn(ApiClient.prototype, 'catalog').mockResolvedValue([{ model, available: true, latestBuildId, rolledBackFrom: catalog }]);
  vi.spyOn(ApiClient.prototype, 'latest').mockResolvedValue({ ...build, retained, rolledBackFrom });
  const stop = new Error('stop before browser');
  const run = vi.spyOn(ApiClient.prototype, 'run').mockRejectedValue(stop);
  const checked = checkShell('https://app.test', 'https://api.test', 'revision', false);
  if (!expected) {
    await expect(checked).rejects.toThrow('Catalog and latest disagree');
    expect(run).not.toHaveBeenCalled();
    return;
  }
  await expect(checked).rejects.toBe(stop);
  expect(run).toHaveBeenCalledWith(model, expected);
});

it('reads the live build-deployment marker and rejects missing or error pages', async () => {
  const ok: typeof fetch = async () => new Response('<head><meta name="build-deployment" content="rev-42" /></head>');
  expect(await readLivePage('https://app.test', ok)).toEqual({ marker: 'rev-42', apiOrigin: null });
  const missing: typeof fetch = async () => new Response('<html><body>blank</body></html>');
  await expect(readLivePage('https://app.test', missing)).rejects.toThrow('build-deployment');
  const down: typeof fetch = async () => new Response('bad gateway', { status: 502 });
  await expect(readLivePage('https://app.test', down)).rejects.toThrow('status 502');
});

it('checks the live site with v2 and retries once before failing', async () => {
  let fetches = 0;
  const fetchImpl: typeof fetch = async () => {
    fetches++;
    return new Response(`<meta name="build-deployment" content="rev-${fetches}" />`);
  };
  const runShell = vi.fn<typeof checkShell>()
    .mockRejectedValueOnce(new Error('transient'))
    .mockResolvedValueOnce(undefined);
  expect(await checkLiveSite('https://app.test/', 'https://api.test/', { fetchImpl, runShell, minTimeoutMs: 1 })).toBe('rev-2');
  expect(runShell).toHaveBeenCalledTimes(2);
  expect(runShell).toHaveBeenLastCalledWith('https://app.test', 'https://api.test', 'rev-2', false, { v2: true });

  const alwaysFail = vi.fn<typeof checkShell>().mockRejectedValue(new Error('still blank'));
  await expect(checkLiveSite('https://app.test', 'https://api.test', { fetchImpl, runShell: alwaysFail, minTimeoutMs: 1 }))
    .rejects.toThrow('still blank');
  expect(alwaysFail).toHaveBeenCalledTimes(2);
});

it('checks a live page against the API origin in its CSP when API_BASE_URL moves to a new host', async () => {
  const oldApi = 'https://windy-av-api-production.jdorrance.workers.dev';
  const fetchImpl: typeof fetch = async () => new Response('<meta name="build-deployment" content="rev-old" />', {
    headers: { 'content-security-policy': `default-src 'self'; connect-src 'self' ${oldApi} https://tiles.openfreemap.org; frame-ancestors 'none'` }
  });
  const runShell = vi.fn<typeof checkShell>().mockResolvedValue(undefined);
  expect(await checkLiveSite('https://www.windmark.app', 'https://api.windmark.app', { fetchImpl, runShell, minTimeoutMs: 1 })).toBe('rev-old');
  expect(runShell).toHaveBeenCalledWith('https://www.windmark.app', oldApi, 'rev-old', false, { v2: true });
});
