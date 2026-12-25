import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assetsOf, joinFronts } from './fronts.js';

let root: string;
let site: string;
let web: string;
const put = async (file: string, text: string): Promise<void> => {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
};
const read = (...path: string[]): Promise<string> => readFile(join(site, ...path), 'utf8');
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'av-fronts-'));
  site = join(root, 'site');
  web = join(root, 'web');
  await put(join(site, 'index.html'), 'v1 <script src="/assets/index-a1.js">');
  await put(join(site, 'launches.html'), 'launches <script src="/assets/l-b2.js">');
  await put(join(site, 'sw.js'), 'worker of v1');
  await put(join(site, 'assets/index-a1.js'), 'import("./m-c3.js")');
  await put(join(site, 'assets/m-c3.js'), '');
  await put(join(site, 'assets/l-b2.js'), 'import"./l-d4.js"');
  await put(join(site, 'assets/l-d4.js'), '');
  await put(
    join(site, 'manifest.webmanifest'),
    '{"id":"/","name":"AV Layers","start_url":"/","scope":"/","display":"standalone"}'
  );
  await put(
    join(web, 'index.html'),
    'v2 <link rel="manifest" href="/manifest.webmanifest"><meta name="v1" content="/v1/"><script src="/assets/w-e5.js"><link href="/assets/index-f6.css">'
  );
  await put(
    join(web, 'assets/w-e5.js'),
    'import("./w-g7.js");new Worker("/assets/maplibre-gl-worker-h8.js");fetch("/assets/skies-i9.json")'
  );
  for (const name of ['w-g7.js', 'index-f6.css', 'maplibre-gl-worker-h8.js', 'skies-i9.json', 'w-e5.js.map'])
    await put(join(web, 'assets', name), name);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const buildWeb = async (): Promise<void> => {};
const buildWorker = vi.fn(async (_files: ReadonlySet<string>) => {});

describe('two front ends in one site', () => {
  it('leaves v1 exactly as it is and puts v2 beside it', async () => {
    const before = await Promise.all(
      ['index.html', 'launches.html', 'sw.js', 'assets/index-a1.js'].map(file => read(file))
    );
    await joinFronts({ buildWeb, buildWorker, front: 'v1', site, web });
    expect(
      await Promise.all(['index.html', 'launches.html', 'sw.js', 'assets/index-a1.js'].map(file => read(file)))
    ).toEqual(before);
    expect(await read('v2', 'index.html')).toMatch(/^v2/);
    expect(await read('assets', 'w-g7.js')).toBe('w-g7.js');
    expect(buildWorker).not.toHaveBeenCalled();
  });
  it('swaps them, with a worker for what is in front', async () => {
    await joinFronts({ buildWeb, buildWorker, front: 'v2', site, web });
    expect([await read('index.html'), await read('v1', 'index.html')].map(text => text.slice(0, 2))).toEqual([
      'v2',
      'v1'
    ]);
    expect([...buildWorker.mock.lastCall![0]].sort()).toEqual(
      ['index-f6.css', 'l-b2.js', 'l-d4.js', 'maplibre-gl-worker-h8.js', 'skies-i9.json', 'w-e5.js', 'w-g7.js'].map(
        name => `assets/${name}`
      )
    );
  });
  it('makes v2 an app of its own beside v1, at an address that outlives the swap', async () => {
    const manifest = await read('manifest.webmanifest');
    for (const [front, v1] of [
      ['v1', '/'],
      ['v2', '/v1/']
    ] as const) {
      await joinFronts({ buildWeb, buildWorker, front, site, web });
      expect(await read('v2', 'index.html')).toContain(
        `<link rel="manifest" href="/v2/manifest.webmanifest"><meta name="v1" content="${v1}">`
      );
      expect(JSON.parse(await read('v2', 'manifest.webmanifest'))).toMatchObject({
        id: '/v2/',
        start_url: '/v2/',
        scope: '/v2/',
        display: 'standalone'
      });
      expect(await read('manifest.webmanifest')).toBe(manifest);
    }
    expect(await read('index.html')).toContain('href="/manifest.webmanifest"');
  });
  it('ships v1 alone whatever goes wrong with v2, and sends /v2/ to it', async () => {
    const said = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const join1 = (build: () => Promise<void>): Promise<boolean> =>
      joinFronts({ buildWeb: build, buildWorker, front: 'v1', site, web });
    const breaks: readonly (readonly [says: string, build: () => Promise<void>])[] = [
      ['budget', () => Promise.reject(new Error('budget'))],
      ['no name="v1"', () => put(join(web, 'index.html'), 'href="/manifest.webmanifest"')],
      ['index.html', () => rm(join(web, 'index.html'))],
      ['assets', () => rm(join(web, 'assets'), { recursive: true })]
    ];
    for (const [says, build] of breaks) {
      expect(await join1(build)).toBe(false);
      expect(said.mock.lastCall![0]).toContain(says);
      expect(await readdir(join(site, 'v2'))).toEqual(['index.html']);
      expect(await read('v2', 'index.html')).toContain('url=/"');
      expect(await read('index.html')).toMatch(/^v1/);
    }
  });
  it("stops when the one in front does not build, or a file of one would replace the other's", async () => {
    await expect(
      joinFronts({
        buildWeb: async () => {
          throw new Error('budget');
        },
        buildWorker,
        front: 'v2',
        site,
        web
      })
    ).rejects.toThrow('budget');
    await put(join(web, 'assets/m-c3.js'), 'other');
    await expect(joinFronts({ buildWeb, buildWorker, front: 'v2', site, web })).rejects.toThrow('m-c3.js');
    expect(await read('index.html')).toMatch(/^v1/);
  });
  it('finds everything a page can load', async () => {
    expect([...(await assetsOf(site, 'index.html'))].sort()).toEqual(['assets/index-a1.js', 'assets/m-c3.js']);
  });
});
