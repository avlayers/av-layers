import { mkdir, writeFile } from 'node:fs/promises';
import { useTempDirs } from '~tests/temp-dirs.js';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { isArchiveTriggerArtifact, isPublishedArtifact, listDispatchArtifacts, readDispatchReceipts } from './dispatch-receipts.js';
import { seriesCopies, seriesDispatchMatrix } from './series-dispatch.js';

const temp = useTempDirs();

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
  for (const buildId of [undefined, '', 'bad']) {
    expect(() => seriesCopies([{ name: 'forecast-published-gfs', body: { ...copy, buildId } }])).toThrow();
  }
  const root = await temp.dir();
  const read = (...names: string[]) => readDispatchReceipts(root, JSON.stringify(names), 4096);
  const gfs = 'forecast-published-gfs', icon = 'forecast-published-icon';
  expect(await read()).toEqual([]);
  await expect(read(gfs)).rejects.toThrow(/ENOENT/);
  await writeFile(join(root, 'published.json'), JSON.stringify(copy));
  expect(seriesCopies(await read(gfs))).toEqual({ include: [copy] });
  const mismatch = await read(icon);
  expect(() => seriesCopies(mismatch)).toThrow('differs from its model');
  await expect(read('../other')).rejects.toThrow();
  await expect(readDispatchReceipts(root, JSON.stringify([gfs]), 1)).rejects.toThrow('too large');
  await expect(read(gfs, icon)).rejects.toThrow(/ENOENT/);
  for (const model of ['gfs', 'icon']) {
    const dir = join(root, 'forecast-published-' + model);
    await mkdir(dir);
    await writeFile(join(dir, 'published.json'), JSON.stringify({ ...copy, model }));
  }
  expect(seriesCopies(await read(gfs, icon))).toEqual({ include: [copy, { ...copy, model: 'icon' }] });
});

it.each([
  { matches: isPublishedArtifact, expected: ['forecast-published-gfs', 'forecast-published-icon'] },
  { matches: isArchiveTriggerArtifact, expected: ['forecast-published-gfs', 'maintenance-rollback-42', 'forecast-published-icon'] }
])('paginates unexpired artifacts for $matches', async ({ matches, expected }) => {
  const url = 'https://api.github.com/repos/owner/repo/actions/runs/123/artifacts?per_page=100';
  const next = `${url}&page=2`;
  const init = { headers: { Authorization: 'Bearer token', Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } };
  const page = (names: string[], link: string | null = null) => ({
    ok: true, status: 200, headers: { get: (name: string) => name === 'link' ? link : null },
    json: async () => ({ artifacts: names.map(name => ({ name, expired: name === 'forecast-published-old' })) })
  });
  const fetch = vi.fn(async (request: string) => request === url
    ? page(['forecast-published-gfs', 'forecast-published-old', 'maintenance-rollback-42'], `<${url}>; rel="prev", <${next}>; rel="next"`)
    : page(['maintenance-report-42', 'forecast-published-icon']));
  expect(await listDispatchArtifacts('123', 'owner/repo', 'token', matches, fetch)).toEqual(expected);
  expect(fetch.mock.calls).toEqual([[url, init], [next, init]]);
  for (const [run, repo, token] of [['0', 'owner/repo', 'token'], ['123', 'owner/repo/extra', 'token'], ['123', 'owner/repo', '']]) {
    await expect(listDispatchArtifacts(run, repo, token, matches, fetch)).rejects.toThrow('repository');
  }
  expect(fetch).toHaveBeenCalledTimes(2);
  const list = (get: Parameters<typeof listDispatchArtifacts>[4]) => listDispatchArtifacts('123', 'owner/repo', 'token', matches, get);
  for (const pages of [10, 11]) {
    let calls = 0;
    const listed = list(async () => page([], ++calls < pages ? `<${next}>; rel="next"` : null));
    if (pages === 10) await expect(listed).resolves.toEqual([]);
    else await expect(listed).rejects.toThrow('exceeded 10 pages');
    expect(calls).toBe(10);
  }
  await expect(list(async () => ({ ...page([]), ok: false, status: 403 }))).rejects.toThrow('403');
  await expect(list(async () => ({ ...page([]), json: async () => ({ artifacts: [{ name: 'missing-expired' }] }) }))).rejects.toThrow();
});
