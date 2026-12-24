import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { joinFronts, reach } from './fronts.js';

let root: string, site: string, web: string;
const put = async (file: string, text: string): Promise<void> => { await mkdir(dirname(file), { recursive: true }); await writeFile(file, text); };
const read = (...path: string[]): Promise<string> => readFile(join(site, ...path), 'utf8');
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'av-fronts-')); site = join(root, 'site'); web = join(root, 'web');
  await put(join(site, 'index.html'), 'v1 <script src="/assets/index-a1.js">'); await put(join(site, 'launches.html'), 'launches <script src="/assets/l-b2.js">'); await put(join(site, 'sw.js'), 'worker of v1');
  await put(join(site, 'assets/index-a1.js'), 'import("./m-c3.js")'); await put(join(site, 'assets/m-c3.js'), ''); await put(join(site, 'assets/l-b2.js'), 'import"./l-d4.js"'); await put(join(site, 'assets/l-d4.js'), '');
  await put(join(web, 'index.html'), 'v2 <script src="/assets/w-e5.js"><link href="/assets/index-f6.css">'); await put(join(web, 'assets/w-e5.js'), 'import("./w-g7.js");new Worker("/assets/maplibre-gl-worker-h8.js");fetch("/assets/skies-i9.json")');
  for (const name of ['w-g7.js', 'index-f6.css', 'maplibre-gl-worker-h8.js', 'skies-i9.json', 'w-e5.js.map']) await put(join(web, 'assets', name), name);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
const buildWeb = async (): Promise<void> => {}, buildWorker = vi.fn(async (_files: ReadonlySet<string>) => {});

describe('two front ends in one site', () => {
  it('leaves v1 exactly as it is and puts v2 beside it', async () => {
    const before = await Promise.all(['index.html', 'launches.html', 'sw.js', 'assets/index-a1.js'].map(file => read(file)));
    await joinFronts({ buildWeb, buildWorker, front: 'v1', site, web });
    expect(await Promise.all(['index.html', 'launches.html', 'sw.js', 'assets/index-a1.js'].map(file => read(file)))).toEqual(before);
    expect(await read('v2', 'index.html')).toMatch(/^v2/); expect(await read('assets', 'w-g7.js')).toBe('w-g7.js');
    expect(buildWorker).not.toHaveBeenCalled();
  });
  it('swaps them, with a worker for what is in front', async () => {
    await joinFronts({ buildWeb, buildWorker, front: 'v2', site, web });
    expect([await read('index.html'), await read('v1', 'index.html')].map(text => text.slice(0, 2))).toEqual(['v2', 'v1']);
    expect([...buildWorker.mock.lastCall![0]].sort()).toEqual(['index-f6.css', 'l-b2.js', 'l-d4.js', 'maplibre-gl-worker-h8.js', 'w-e5.js', 'w-g7.js'].map(name => `assets/${name}`));
  });
  it('ships v1 alone when v2 does not build', async () => {
    const said = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await joinFronts({ buildWeb: async () => { throw new Error('budget'); }, buildWorker, front: 'v1', site, web });
    expect(said.mock.lastCall![0]).toContain('budget'); expect(await readdir(site)).not.toContain('v2'); expect(await read('index.html')).toMatch(/^v1/);
  });
  it('stops when the one in front does not build, or a file of one would replace the other\'s', async () => {
    await expect(joinFronts({ buildWeb: async () => { throw new Error('budget'); }, buildWorker, front: 'v2', site, web })).rejects.toThrow('budget');
    await put(join(web, 'assets/m-c3.js'), 'other');
    await expect(joinFronts({ buildWeb, buildWorker, front: 'v2', site, web })).rejects.toThrow('m-c3.js');
    expect(await read('index.html')).toMatch(/^v1/);
  });
  it('finds everything a page can load', async () => { expect([...await reach(site, 'index.html')].sort()).toEqual(['assets/index-a1.js', 'assets/m-c3.js']); });
});
