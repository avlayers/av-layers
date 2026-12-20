import { afterEach, expect, it, vi } from 'vitest';
import { ApiClient } from '@av/client';
import { FIXTURE_BUILD_ID as A, fixtureBuild } from '~tests/forecast-fixture';
import { checkShell } from './check-shell.js';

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
