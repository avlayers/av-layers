import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { routeWeatherKey, routeWeatherPrefix, ROUTE_CELL_BYTES } from '@av/contracts/route-weather';
import { xcFileKey } from '@av/contracts/xc-file';
import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import { MemoryStorage } from '~tests/memory-storage.js';
import type * as BuildReader from '../apps/archive/src/build-reader.js';
import { readBuildManifest } from '../apps/archive/src/build-reader.js';
import { buildXcFile, readXcLattice } from '../apps/archive/src/xc-file.js';
import { writeXcFile } from './xc-file.js';

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, mkdtemp: vi.fn(fs.mkdtemp), writeFile: vi.fn(fs.writeFile) };
});
vi.mock('../apps/archive/src/build-reader.js', async original => ({ ...await original<typeof BuildReader>(), readBuildManifest: vi.fn(async () => ({ manifest: { model: 'gfs', surfaces: [] } })) }));
vi.mock('../apps/archive/src/xc-file.js', () => {
  const capture = async (...[, manifest, , , , sink]: Parameters<typeof buildXcFile>) => {
    if (sink) for (const f of manifest.frames.keys()) await sink(f, new Uint8Array(8 * 8 * ROUTE_CELL_BYTES).fill(f));
  };
  return {
    readXcLattice: vi.fn(capture),
    buildXcFile: vi.fn(async (...args: Parameters<typeof buildXcFile>) => {
      await capture(...args);
      return { bytes: Uint8Array.of(7, 8, 9), tiles: 2, detailTiles: 1, frames: 24, largestTile: 3 };
    })
  };
});
afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); });

const [older, latest, gone] = ['20261227T000000Z-aaaaaaaa', '20261227T060000Z-bbbbbbbb-bbbb-4000-8000-000000000000', '20261226T000000Z-cccccccc'] as const;
const mapData = { sha256: 'a'.repeat(64), bytes: 128 };
const row = (buildId: string, withMapData = true) => ({
  buildId, manifestKey: `builds/gfs/${buildId}/manifest.json`, cycle: '2026-12-27T00:00:00Z', expiresAt: '2026-12-29T00:00:00Z',
  ...(withMapData ? { mapData } : {})
});

function published(withMapData = true) {
  const store = new MemoryStorage();
  store.set('catalog/gfs/latest.json', new TextEncoder().encode(JSON.stringify({
    version: 1, model: 'gfs', latestBuildId: latest, retained: [row(latest, withMapData), row(older, withMapData)]
  })));
  return store;
}
const files = (store: MemoryStorage) => [...store.objects.keys()].filter(key => key.startsWith('xc/')).sort();

it('writes each retained build once and removes expired XC files', async () => {
  vi.stubEnv('VITE_AIRSPACE', '');
  const store = published(), other = xcFileKey('icon-eu', gone);
  store.set(xcFileKey('gfs', gone), Uint8Array.of(0));
  store.set(other, Uint8Array.of(0));

  expect(await writeXcFile(store, 'gfs')).toMatchObject({ status: 'written', buildId: latest, tiles: 2, bytes: 3, deleted: 1 });
  expect(await writeXcFile(store, 'gfs', { buildId: older })).toMatchObject({ status: 'written', buildId: older, deleted: 0 });
  expect(files(store)).toEqual([other, xcFileKey('gfs', older), xcFileKey('gfs', latest)].sort());

  store.set(xcFileKey('gfs', gone), Uint8Array.of(0));
  expect(await writeXcFile(store, 'gfs')).toEqual({ status: 'present', buildId: latest, deleted: 1 });
  expect(buildXcFile).toHaveBeenCalledTimes(2);
});

it('rejects unretained builds and reports unavailable without pointer or mapData', async () => {
  const store = published();
  await expect(writeXcFile(store, 'gfs', { buildId: gone })).rejects.toThrow('not retained');
  expect(await writeXcFile(new MemoryStorage(), 'gfs')).toEqual({ status: 'unavailable', reason: 'no pointer' });
  expect(await writeXcFile(published(false), 'gfs')).toEqual({ status: 'unavailable', buildId: latest, reason: 'no map data' });
});

it('withholds the immutable XC file if configured airspace is incomplete', async () => {
  const store = published(), airspaceDir = await mkdtemp(join(tmpdir(), 'xc-airspace-'));
  const write = () => writeXcFile(store, 'gfs', { airspaceDir });
  try {
    await writeFile(join(airspaceDir, 'tiles.json'), '[0]');
    await expect(write()).rejects.toThrow('0.pbf');
    await mkdir(join(airspaceDir, '7', '0'), { recursive: true });
    await writeFile(join(airspaceDir, '7', '0', '0.pbf'), '');
    await expect(write()).rejects.toThrow('Invalid airspace tile');
    expect(files(store)).toEqual([]);
  } finally {
    await rm(airspaceDir, { recursive: true, force: true });
  }
});

function routeCopy() {
  vi.stubEnv('VITE_AIRSPACE', '');
  const manifest = fixtureManifestV5({ buildId: latest, mapData });
  Object.assign(manifest.surfaces.find(s => s.kind === 'native')!.grid, { width: 8, height: 8 });
  const ref = { manifest, sha256: 'c'.repeat(64) };
  vi.mocked(readBuildManifest).mockResolvedValueOnce(ref).mockResolvedValueOnce(ref);
  const prefix = routeWeatherPrefix('gfs', latest);
  return { store: published(), index: routeWeatherKey(prefix), part: routeWeatherKey(prefix, 0) };
}

it.each(['head', 'mkdtemp', 'append'])('publishes reach despite a route %s failure and retries only routes', async step => {
  const { store, index, part } = routeCopy(), error = new Error(step);
  if (step === 'head') store.headOverride = (key, result) => { if (key === index) throw error; return result; };
  if (step === 'mkdtemp') vi.mocked(mkdtemp).mockRejectedValueOnce(error);
  if (step === 'append') vi.mocked(writeFile).mockRejectedValueOnce(error);
  await expect(writeXcFile(store, 'gfs')).rejects.toBe(error);
  expect(files(store)).toEqual([xcFileKey('gfs', latest)]);
  expect(store.bytes(part)).toBeUndefined();
  expect(store.bytes(index)).toBeUndefined();
  expect(writeFile).toHaveBeenCalledTimes(step === 'append' ? 1 : 0);

  store.headOverride = undefined;
  expect(await writeXcFile(store, 'gfs')).toMatchObject({ status: 'present', routeWeather: { objects: 2 } });
  expect(buildXcFile).toHaveBeenCalledTimes(1);
  expect(readXcLattice).toHaveBeenCalledTimes(1);
});

it('resumes an interrupted route copy without solving reach twice, then skips both and prunes the directory first', async () => {
  const { store, index, part } = routeCopy();
  store.failKey = index;
  await expect(writeXcFile(store, 'gfs')).rejects.toThrow('injected failure');
  expect(store.bytes(part)).toBeDefined();
  expect(store.bytes(index)).toBeUndefined();
  expect(store.bytes(xcFileKey('gfs', latest))).toBeDefined();

  store.failKey = '';
  const puts: string[] = [];
  store.beforePut = key => { puts.push(key); };
  expect(await writeXcFile(store, 'gfs')).toMatchObject({ status: 'present', routeWeather: { objects: 2 } });
  expect(puts).toEqual([index]);
  expect(store.gets).toContain(part);
  const stale = routeWeatherPrefix('gfs', gone), retained = routeWeatherPrefix('gfs', older);
  for (const root of [stale, retained]) for (const file of ['0.bin', 'index.bin']) store.set(`${root}/${file}`, Uint8Array.of(1));
  const remove = vi.spyOn(store, 'delete');
  expect(await writeXcFile(store, 'gfs')).toEqual({ status: 'present', buildId: latest, deleted: 2 });
  expect(remove.mock.calls.map(([keys]) => keys)).toEqual([[`${stale}/index.bin`], [`${stale}/0.bin`]]);
  expect(store.bytes(`${retained}/index.bin`)).toBeDefined();
  expect(buildXcFile).toHaveBeenCalledTimes(1);
  expect(readXcLattice).toHaveBeenCalledTimes(1);
  expect(readBuildManifest).toHaveBeenCalledTimes(2);
  store.set(index, store.bytes(index)!);
  await expect(writeXcFile(store, 'gfs')).rejects.toThrow('index digest');
});
