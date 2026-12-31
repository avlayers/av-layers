import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerOptions } from '../apps/preview/vite.config.js';
import { assetsOf, build, joinAndReport, joinFronts } from './fronts.js';

const V1 = {
  'index.html': 'v1 <script src="/assets/index-a1.js">',
  'launches.html': 'launches <script src="/assets/l-b2.js">',
  'sw.js': 'worker of v1',
  'THIRD_PARTY_NOTICES.txt': 'notices of v1',
  _redirects: '/launches/ /launches 301\n',
  'manifest.webmanifest': '{"id":"/","name":"AV Layers","start_url":"/","scope":"/","display":"standalone"}',
  'boot-error.js': '/* boot-error */',
  'assets/index-a1.js': 'import("./m-c3.js");import("./3d-e5.js")',
  'assets/3d-e5.js': 'import"./m-f6.js"',
  'assets/m-f6.js': '',
  'assets/m-c3.js': '',
  'assets/l-b2.js': 'import"./l-d4.js"',
  'assets/l-d4.js': ''
};
const V2 = {
  'index.html':
    'v2 <link rel="manifest" href="/manifest.webmanifest"><script src="/assets/w-e5.js"><link href="/assets/index-f6.css">',
  'assets/w-e5.js': 'import("./w-g7.js");new Worker("/assets/maplibre-gl-worker-h8.js");fetch("/assets/skies-i9.json")',
  'assets/w-g7.js': '',
  'assets/index-f6.css': '',
  'assets/maplibre-gl-worker-h8.js': '',
  'assets/skies-i9.json': '',
  'assets/w-e5.js.map': '',
  'v2/THIRD_PARTY_NOTICES.txt': 'notices of v2'
};

let root: string;
let site: string;
let web: string;
async function put(folder: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), text);
  }
}
const read = (name: string): Promise<string> => readFile(join(site, name), 'utf8');
const readAll = (names: readonly string[]): Promise<string[]> => Promise.all(names.map(read));
const isFile = (file: string): Promise<boolean> =>
  access(file).then(
    () => true,
    () => false
  );
const isThere = (name: string): Promise<boolean> => isFile(join(site, name));

const buildWorker = vi.fn(async (_files: ReadonlySet<string>, _options?: WorkerOptions) => {});
const combine = (front: 'v1' | 'v2', buildWeb: () => Promise<unknown> = async () => {}): Promise<boolean> =>
  joinFronts({ buildWeb, buildWorker, front, site, web });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'av-fronts-'));
  site = join(root, 'site');
  web = join(root, 'web');
  await put(site, V1);
  await put(web, V2);
  buildWorker.mockClear();
});
afterEach(() => rm(root, { recursive: true, force: true }));

it('finds every file that a page can load, less the 3D view', async () => {
  expect([...(await assetsOf(site, 'index.html'))].sort()).toEqual(['assets/index-a1.js', 'assets/m-c3.js']);
});

describe('v1 in front', () => {
  const { _redirects, ...files } = V1;
  const names = Object.keys(files);
  const toFront = (missing: string): string => `/${missing} / 302\n/${missing}/ / 302\n`;

  it('keeps v1 precache v1-only, writes /v2/precache.json, and embeds v2Revision in sw.js', async () => {
    expect(await combine('v1')).toBe(true);
    expect(await readAll(names)).toEqual(Object.values(files));
    expect(await read('v2/index.html')).toMatch(/^v2/);
    expect(await read('v2/THIRD_PARTY_NOTICES.txt')).toBe(V2['v2/THIRD_PARTY_NOTICES.txt']);
    expect(await isThere('assets/w-g7.js')).toBe(true);
    const manifest = JSON.parse(await read('v2/precache.json')) as { revision: string; urls: string[] };
    expect(manifest.revision).toMatch(/^[0-9a-f]{8}$/);
    expect(manifest.urls).toEqual([
      '/v2/index.html',
      '/v2/manifest.webmanifest',
      '/boot-error.js',
      '/assets/index-f6.css',
      '/assets/maplibre-gl-worker-h8.js',
      '/assets/skies-i9.json',
      '/assets/w-e5.js',
      '/assets/w-g7.js'
    ]);
    expect(buildWorker).toHaveBeenCalledTimes(1);
    expect([...buildWorker.mock.lastCall![0]].sort()).toEqual([
      'assets/index-a1.js',
      'assets/l-b2.js',
      'assets/l-d4.js',
      'assets/m-c3.js'
    ]);
    expect(buildWorker.mock.lastCall![1]).toEqual({ v2Revision: manifest.revision });
  });
  it('redirects /v1 to the front page', async () => {
    await combine('v1');
    expect(await read('_redirects')).toBe(`${_redirects}${toFront('v1')}`);
  });
  it('deploys v1 alone when v2 fails, redirects /v2/, and rebuilds sw.js with v2Revision null', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failures: readonly (readonly [message: string, build: () => Promise<unknown>])[] = [
      ['budget', () => Promise.reject(new Error('budget'))],
      ['no href="/manifest.webmanifest"', () => put(web, { 'index.html': 'v2' })],
      ['THIRD_PARTY_NOTICES.txt', () => put(web, V2).then(() => rm(join(web, 'v2/THIRD_PARTY_NOTICES.txt')))],
      ['index.html', () => rm(join(web, 'index.html'))],
      ['assets', () => rm(join(web, 'assets'), { recursive: true })]
    ];
    for (const [message, build] of failures) {
      await put(site, V1);
      buildWorker.mockClear();
      expect(await combine('v1', build)).toBe(false);
      expect(warn.mock.lastCall![0]).toContain(message);
      expect([await isThere('v2'), await isThere('versions.json')]).toEqual([false, false]);
      expect(await read('_redirects')).toBe(`${_redirects}${toFront('v1')}${toFront('v2')}`);
      expect(await readAll(names)).toEqual(Object.values(files));
      expect(buildWorker).toHaveBeenCalledTimes(1);
      expect([...buildWorker.mock.lastCall![0]].sort()).toEqual([
        'assets/index-a1.js',
        'assets/l-b2.js',
        'assets/l-d4.js',
        'assets/m-c3.js'
      ]);
      expect(buildWorker.mock.lastCall![1]).toEqual({ v2Revision: null });
    }
  });
});

describe('v2 in front', () => {
  it('swaps the pages and precaches /v2/ index and manifest in the service worker', async () => {
    expect(await combine('v2')).toBe(true);
    expect(await read('index.html')).toMatch(/^v2/);
    expect(await read('v1/index.html')).toBe(V1['index.html']);
    expect(await read('THIRD_PARTY_NOTICES.txt')).toBe(V1['THIRD_PARTY_NOTICES.txt']);
    expect(await read('v2/THIRD_PARTY_NOTICES.txt')).toBe(V2['v2/THIRD_PARTY_NOTICES.txt']);
    expect(await read('_redirects')).toBe(V1._redirects);
    expect(await isThere('v2/precache.json')).toBe(false);
    expect([...buildWorker.mock.lastCall![0]].sort()).toEqual([
      'assets/index-f6.css',
      'assets/l-b2.js',
      'assets/l-d4.js',
      'assets/maplibre-gl-worker-h8.js',
      'assets/skies-i9.json',
      'assets/w-e5.js',
      'assets/w-g7.js'
    ]);
    expect(buildWorker.mock.lastCall![1]).toEqual({
      pages: ['v2/index.html', 'v2/manifest.webmanifest'],
      v2Revision: null
    });
  });
  it('restores v1-only precache and /v2/precache.json on rollback from v2 to v1', async () => {
    expect(await combine('v2')).toBe(true);
    await rm(site, { recursive: true, force: true });
    await put(site, V1);
    buildWorker.mockClear();
    expect(await combine('v1')).toBe(true);
    const manifest = JSON.parse(await read('v2/precache.json')) as { revision: string; urls: string[] };
    expect(buildWorker.mock.lastCall![1]).toEqual({ v2Revision: manifest.revision });
    expect([...buildWorker.mock.lastCall![0]].sort()).toEqual([
      'assets/index-a1.js',
      'assets/l-b2.js',
      'assets/l-d4.js',
      'assets/m-c3.js'
    ]);
  });
  it('fails when v2 fails, and leaves v1 in place', async () => {
    await expect(combine('v2', () => Promise.reject(new Error('budget')))).rejects.toThrow('budget');
    expect(await read('index.html')).toBe(V1['index.html']);
  });
  it('fails when both have an asset with the same name and different content', async () => {
    await put(web, { 'assets/m-c3.js': 'other' });
    await expect(combine('v2')).rejects.toThrow('m-c3.js');
    expect(await read('index.html')).toBe(V1['index.html']);
  });
});

it('needs a new build of v1', async () => {
  const again = 'build it again first';
  await combine('v2');
  await expect(combine('v2')).rejects.toThrow(again);
  expect(await read('v1/index.html')).toBe(V1['index.html']);
  await rm(join(site, 'v1'), { recursive: true });
  await rm(join(site, 'index.html'));
  await expect(combine('v1')).rejects.toThrow(again);
  /* the redirect of a run without v2 would hide /v2/ */
  await put(site, V1);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await combine('v1', () => Promise.reject(new Error('budget')));
  await expect(combine('v1')).rejects.toThrow(again);
});

describe('the report', () => {
  it('tells deploy.yml that v2 is missing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const output = join(root, 'output');
    const joining = { site, web, buildWorker, front: 'v1' } as const;
    await joinAndReport({ ...joining, buildWeb: async () => {} }, output);
    expect([log.mock.lastCall, await isFile(output)]).toEqual([['v1 at /, v2 at /v2/'], false]);
    await put(site, V1);
    await joinAndReport({ ...joining, buildWeb: () => build(() => ({ status: 1 })) }, output);
    expect([log.mock.lastCall, await readFile(output, 'utf8')]).toEqual([['v1 at /, without v2'], 'v2_missing=true\n']);
  });
  it('counts a build that was stopped as failed', async () => {
    await expect(build(() => ({ status: null }))).rejects.toThrow('The build of v2 failed');
    await expect(build(() => ({ status: 0 }))).resolves.toBeUndefined();
  });
});

it('lists both versions with their addresses', async () => {
  const listed = async (): Promise<unknown> => JSON.parse(await read('versions.json'));
  await combine('v1');
  expect(await listed()).toEqual([
    { name: 'v1', path: '/' },
    { name: 'v2', path: '/v2/' }
  ]);
  await put(site, V1);
  await combine('v2');
  expect(await listed()).toEqual([
    { name: 'v1', path: '/v1/' },
    { name: 'v2', path: '/' }
  ]);
});
it('gives /v2/ its own manifest, before and after the swap', async () => {
  for (const front of ['v1', 'v2'] as const) {
    await put(site, V1);
    await combine(front);
    expect(await read('v2/index.html')).toContain('<link rel="manifest" href="/v2/manifest.webmanifest">');
    expect(JSON.parse(await read('v2/manifest.webmanifest'))).toMatchObject({
      id: '/v2/',
      start_url: '/v2/',
      scope: '/v2/',
      display: 'standalone'
    });
    expect(await read('manifest.webmanifest')).toBe(V1['manifest.webmanifest']);
  }
  expect(await read('index.html')).toContain('href="/manifest.webmanifest"');
});
