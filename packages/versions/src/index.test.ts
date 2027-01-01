import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatGlidePolar,
  GLIDE_DEFAULT_POLAR,
  isDefaultGlidePolar,
  loadVersions,
  parseGlidePolar,
  SHELL_CACHE,
  SHELL_PREFIX
} from './index.ts';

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
it('requires one front page and one distinct alternate version', async () => {
  const v1 = { name: 'v1', path: '/v1/' };
  const v2 = { name: 'v2', path: '/v2/' };
  const front = { name: 'v2', path: '/' };
  answer(async () => Response.json([v1, front]));
  expect(await loadVersions()).toEqual([v1, front]);
  for (const list of [
    [v1, v2],
    [v2, front],
    [{ name: 'v1', path: '/' }, front]
  ]) {
    answer(async () => Response.json(list));
    expect(await loadVersions()).toEqual([]);
  }
});
it('is empty offline and where a page is served in its place', async () => {
  for (const reply of [
    () => Promise.reject(new TypeError('Failed to fetch')),
    async () => new Response('Not found', { status: 404 }),
    async () => Response.json({ versions: [] }),
    async () => Response.json([null]),
    async () => Response.json([{ name: 'v1', path: '//elsewhere.example' }]),
    async () => Response.json([{ name: 'v2', path: '/v1/' }]),
    async () => Response.json([{ name: 'v1', path: '/' }], { status: 500 }),
    async () => new Response('<!doctype html>')
  ]) {
    answer(reply);
    expect(await loadVersions()).toEqual([]);
  }
});

describe('glidePolar contract', () => {
  it('round-trips full v2 ranges at two-decimal precision', () => {
    for (const [wire, tuple] of [
      ['8,36.64,2500,0.25,100', [8, 36.64, 2500, 0.25, 100]],
      ['4,20,0,0,0', [4, 20, 0, 0, 0]],
      ['20,80,3000,5,1000', [20, 80, 3000, 5, 1000]],
      ['12.25,41.75,1500.5,1.35,304.8', [12.25, 41.75, 1500.5, 1.35, 304.8]]
    ] as const) {
      expect(parseGlidePolar(wire)).toEqual(tuple);
      expect(formatGlidePolar(tuple)).toBe(wire);
    }
  });

  it('clamps finite out-of-range inputs and normalizes negative zero', () => {
    expect(parseGlidePolar('99,500,99999,9,9999')).toEqual([20, 80, 3000, 5, 1000]);
    expect(parseGlidePolar('-1,5,-10,-2,-50')).toEqual([4, 20, 0, 0, 0]);
    expect(parseGlidePolar('8,36,-0,-0,-0')).toEqual([8, 36, 0, 0, 0]);
    expect(Object.is(parseGlidePolar('8,36,-0,-0,-0')![2], 0)).toBe(true);
    expect(formatGlidePolar([99, 500, 99999, 9, 9999])).toBe('20,80,3000,5,1000');
  });

  it('returns null for missing, wrong-arity, blank, or non-finite tuples', () => {
    for (const bad of [
      null,
      undefined,
      '',
      '8,36,10,0',
      '8,36,10,0,0,1',
      '8,,10,0,0',
      '8, ,10,0,0',
      '8,NaN,10,0,0',
      '8,Infinity,10,0,0',
      '8,-Infinity,10,0,0',
      '8,abc,10,0,0'
    ]) {
      expect(parseGlidePolar(bad), String(bad)).toBeNull();
    }
  });

  it('recognizes the omitted default polar at wire precision', () => {
    expect(isDefaultGlidePolar(GLIDE_DEFAULT_POLAR)).toBe(true);
    expect(isDefaultGlidePolar([8, 36.004, 10, 0, 0])).toBe(true);
    expect(isDefaultGlidePolar([8, 36.01, 10, 0, 0])).toBe(false);
    expect(isDefaultGlidePolar([8, 36, 2500, 0, 0])).toBe(false);
  });
});

it('names the shell cache under the prefix a wipe keeps', () => {
  expect(SHELL_CACHE.startsWith(SHELL_PREFIX)).toBe(true);
});
