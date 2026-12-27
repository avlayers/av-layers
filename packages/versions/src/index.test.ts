import { afterEach, expect, it, vi } from 'vitest';
import { loadVersions } from './index.ts';

const answer = (reply: () => Promise<Response>) => vi.stubGlobal('fetch', vi.fn(reply));
afterEach(() => vi.unstubAllGlobals());

it('has the versions of the deploy', async () => {
  const versions = [
    { name: 'v1', path: '/' },
    { name: 'v2', path: '/v2/' }
  ];
  answer(async () => Response.json(versions));
  expect(await loadVersions()).toEqual(versions);
  expect(fetch).toHaveBeenCalledWith('/versions.json');
});
it('is empty offline and where a page is served in its place', async () => {
  for (const reply of [
    () => Promise.reject(new TypeError('Failed to fetch')),
    async () => new Response('Not found', { status: 404 }),
    async () => new Response('<!doctype html>')
  ]) {
    answer(reply);
    expect(await loadVersions()).toEqual([]);
  }
});
