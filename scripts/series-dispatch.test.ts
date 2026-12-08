import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { listPublishedArtifacts, readPublishedCopies, seriesCopies, seriesDispatchMatrix } from './series-dispatch.js';

const buildId = '20261030T000000Z-00000000-0000-4000-8000-000000000000';
const copy = { model: 'gfs', environment: 'production' as const, buildId };

it('admits one dispatched model and an empty build id', () => {
  expect(seriesDispatchMatrix({ model: 'gfs', environment: 'staging', buildId: '' })).toEqual({ include: [{ model: 'gfs', environment: 'staging', buildId: '' }] });
  expect(seriesDispatchMatrix({ model: 'gfs', environment: 'production', buildId })).toEqual({ include: [copy] });
  for (const input of [
    { model: 'all', environment: 'staging', buildId: '' },
    { model: 'gfs', environment: 'preview', buildId: '' },
    { model: 'gfs', environment: 'staging', buildId: '../other' },
    { model: 'gfs', environment: 'staging', buildId: '${{ secrets.TOKEN }}' }
  ]) expect(() => seriesDispatchMatrix(input)).toThrow();
});

it('reads published artifacts and refuses a mismatched or repeated model', async () => {
  expect(seriesCopies([{ name: 'forecast-published-gfs', body: copy }])).toEqual({ include: [copy] });
  expect(() => seriesCopies([{ name: 'forecast-published-icon', body: copy }])).toThrow('differs from its model');
  expect(() => seriesCopies([{ name: 'forecast-published-gfs', body: copy }, { name: 'forecast-published-gfs', body: copy }])).toThrow('Duplicate published build');
  const root = await mkdtemp(join(tmpdir(), 'series-dispatch-'));
  expect(await readPublishedCopies(join(root, 'missing'))).toEqual([]);
  await mkdir(join(root, 'forecast-published-gfs'), { recursive: true });
  await writeFile(join(root, 'forecast-published-gfs', 'published.json'), JSON.stringify(copy));
  await writeFile(join(root, 'notes.txt'), 'ignore');
  expect(seriesCopies(await readPublishedCopies(root))).toEqual({ include: [copy] });
});

it('lists unexpired published artifacts and follows the next page', async () => {
  const calls: string[] = [];
  const response = (artifacts: { name: string; expired: boolean }[], link: string | null) => ({
    ok: true, status: 200, json: async () => ({ artifacts }), headers: { get: (name: string) => name === 'link' ? link : null }
  });
  const fetchImpl = async (url: string) => {
    calls.push(url);
    if (calls.length === 1) return response([{ name: 'forecast-published-gfs', expired: false }], '<https://api.github.com/runs?page=2>; rel="next"');
    return response([{ name: 'forecast-published-icon', expired: false }, { name: 'forecast-published-old', expired: true }, { name: 'forecast-gfs-1', expired: false }], null);
  };
  await expect(listPublishedArtifacts('123', 'owner/repo', 'token', fetchImpl)).resolves.toEqual(['forecast-published-gfs', 'forecast-published-icon']);
  expect(calls[0]).toContain('/repos/owner/repo/actions/runs/123/artifacts');
  await expect(listPublishedArtifacts('123', 'owner/repo/extra', 'token', fetchImpl)).rejects.toThrow('repository');
  await expect(listPublishedArtifacts('123', 'owner/repo', 'token', async () => ({ ok: false, status: 403, json: async () => ({}), headers: { get: () => null } }))).rejects.toThrow('403');
});
