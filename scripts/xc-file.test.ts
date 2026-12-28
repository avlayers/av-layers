import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { MODEL_IDS } from '@av/contracts/models';
import { routeWeatherKey, routeWeatherLayout, routeWeatherPrefix } from '@av/contracts/route-weather';
import { xcFileKey } from '@av/contracts/xc-file';
import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import { MemoryStorage } from '~tests/memory-storage.js';
import type * as BuildReader from '../apps/archive/src/build-reader.js';
import { readBuildManifest } from '../apps/archive/src/build-reader.js';
import { buildXcFile, readXcLattice } from '../apps/archive/src/xc-file.js';
import { writeXcFile } from './xc-file.js';

const reach = { bytes: Uint8Array.of(7, 8, 9), tiles: 2, detailTiles: 1, frames: 24, largestTile: 3 };

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, mkdtemp: vi.fn(fs.mkdtemp), writeFile: vi.fn(fs.writeFile) };
});
vi.mock('../apps/archive/src/build-reader.js', async original => ({ ...await original<typeof BuildReader>(), readBuildManifest: vi.fn(async () => ({ manifest: { model: 'gfs', surfaces: [] } })) }));
vi.mock('../apps/archive/src/xc-file.js', () => {
  const capture = async (...[, manifest, , , , sink]: Parameters<typeof buildXcFile>) => {
    if (!sink) return;
    const { width, height, cellBytes } = routeWeatherLayout(manifest)!;
    for (const f of manifest.frames.keys()) await sink(f, new Uint8Array(width * height * cellBytes).fill(f));
  };
  return {
    readXcLattice: vi.fn(capture),
    buildXcFile: vi.fn(async (...args: Parameters<typeof buildXcFile>) => {
      await capture(...args);
      return reach;
    })
  };
});
afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); });

const [older, latest, gone] = ['20261227T000000Z-aaaaaaaa', '20261227T060000Z-bbbbbbbb-bbbb-4000-8000-000000000000', '20261226T000000Z-cccccccc'] as const;
const mapData = { sha256: 'a'.repeat(64), bytes: 128 };
const row = (buildId: string, withMapData: boolean, model: string) => ({
  buildId, manifestKey: `builds/${model}/${buildId}/manifest.json`, cycle: '2026-12-27T00:00:00Z', expiresAt: '2026-12-29T00:00:00Z',
  ...(withMapData ? { mapData } : {})
});

function published(withMapData = true, model = 'gfs') {
  const store = new MemoryStorage();
  store.set(`catalog/${model}/latest.json`, new TextEncoder().encode(JSON.stringify({
    version: 1, model, latestBuildId: latest, retained: [latest, older].map(id => row(id, withMapData, model))
  })));
  return store;
}
const files = (store: MemoryStorage) => [...store.objects.keys()].filter(key => key.startsWith('xc/')).sort();

it('writes each retained build once and removes expired XC files', async () => {
  vi.stubEnv('VITE_AIRSPACE', '');
  const store = published(), other = xcFileKey('icon-eu', gone);
  store.set(xcFileKey('gfs', gone), Uint8Array.of(0));
  store.set(other, Uint8Array.of(0));

  expect(await writeXcFile(store, 'gfs', { allowNoAirspace: true })).toMatchObject({ status: 'written', buildId: latest, tiles: 2, bytes: 3, deleted: 1 });
  expect(await writeXcFile(store, 'gfs', { buildId: older, allowNoAirspace: true })).toMatchObject({ status: 'written', buildId: older, deleted: 0 });
  expect(files(store)).toEqual([other, xcFileKey('gfs', older), xcFileKey('gfs', latest)].sort());

  store.set(xcFileKey('gfs', gone), Uint8Array.of(0));
  expect(await writeXcFile(store, 'gfs')).toEqual({ status: 'present', buildId: latest, deleted: 1, reads: 0, readBytes: 0, routeWeather: 'unsupported layout' });
  expect(buildXcFile).toHaveBeenCalledTimes(2);
});

it('rejects unretained builds and reports unavailable without pointer or mapData', async () => {
  const store = published();
  await expect(writeXcFile(store, 'gfs', { buildId: gone })).rejects.toThrow('not retained');
  expect(await writeXcFile(new MemoryStorage(), 'gfs')).toEqual({ status: 'unavailable', reason: 'no pointer' });
  expect(await writeXcFile(published(false), 'gfs')).toEqual({ status: 'unavailable', buildId: latest, reason: 'no map data' });
});

it('requires valid airspace tiles by default and succeeds without airspace only when allowNoAirspace is true', async () => {
  vi.stubEnv('VITE_AIRSPACE', '');
  const store = published(), airspaceDir = await mkdtemp(join(tmpdir(), 'xc-airspace-'));
  const write = () => writeXcFile(store, 'gfs', { airspaceDir });
  try {
    // Missing airspaceDir / unset VITE_AIRSPACE rejects by default.
    await expect(writeXcFile(store, 'gfs')).rejects.toThrow('Missing airspace directory');
    await expect(writeXcFile(store, 'gfs', { airspaceDir: '' })).rejects.toThrow('Missing airspace directory');
    await expect(writeXcFile(store, 'gfs', { airspaceDir: join(airspaceDir, 'missing') })).rejects.toThrow(/ENOENT|no such file/);
    // Missing tiles.json rejects.
    await expect(write()).rejects.toThrow('tiles.json');
    // Listed tile missing rejects.
    await writeFile(join(airspaceDir, 'tiles.json'), '[0]');
    await expect(write()).rejects.toThrow('0.pbf');
    // Unreadable / corrupt listed tile rejects.
    await mkdir(join(airspaceDir, '7', '0'), { recursive: true });
    await writeFile(join(airspaceDir, '7', '0', '0.pbf'), '');
    await expect(write()).rejects.toThrow('Invalid airspace tile');
    expect(files(store)).toEqual([]);

    // Explicit opt-out succeeds for synthetic tests even if VITE_AIRSPACE is set in env.
    vi.stubEnv('VITE_AIRSPACE', 'airspace-nonexistent');
    expect(await writeXcFile(store, 'gfs', { allowNoAirspace: true })).toMatchObject({ status: 'written', buildId: latest });
    expect(files(store)).toEqual([xcFileKey('gfs', latest)]);
  } finally {
    await rm(airspaceDir, { recursive: true, force: true });
  }
});

function routeCopy(model = 'gfs') {
  vi.stubEnv('VITE_AIRSPACE', '');
  const manifest = fixtureManifestV5({ model, buildId: latest, mapData });
  Object.assign(manifest.surfaces.find(s => s.kind === 'native')!.grid, { width: 8, height: 8 });
  const ref = { manifest, sha256: 'c'.repeat(64) };
  vi.mocked(readBuildManifest).mockResolvedValueOnce(ref).mockResolvedValueOnce(ref);
  const prefix = routeWeatherPrefix(model, latest);
  return { store: published(true, model), index: routeWeatherKey(prefix), part: routeWeatherKey(prefix, 0) };
}

it.each(MODEL_IDS)('publishes and backfills route weather for %s without repeating reach', async model => {
  const { store, index, part } = routeCopy(model);
  const stale = routeWeatherKey(routeWeatherPrefix(model, gone), 0);
  store.set(stale, Uint8Array.of(1));
  expect(await writeXcFile(store, model, { allowNoAirspace: true })).toMatchObject({ status: 'written', routeWeather: { objects: 2 }, deleted: 1 });
  expect(store.bytes(stale)).toBeUndefined();
  await store.delete([index, part]);
  expect(await writeXcFile(store, model)).toMatchObject({ status: 'present', routeWeather: { objects: 2 } });
  expect(store.bytes(index)).toBeDefined();
  expect(store.bytes(part)).toBeDefined();
  expect(buildXcFile).toHaveBeenCalledTimes(1);
  expect(readXcLattice).toHaveBeenCalledTimes(1);
});

it('reports unsupported inputs and leaves reach available for a later backfill', async () => {
  const { store, index } = routeCopy('icon-ch1');
  vi.mocked(buildXcFile).mockImplementationOnce(async (...args) => {
    await args[5]!(0, undefined);
    return reach;
  });
  expect(await writeXcFile(store, 'icon-ch1', { allowNoAirspace: true })).toMatchObject({ status: 'written', routeWeather: 'unsupported inputs' });
  expect(store.bytes(index)).toBeUndefined();
  expect(await writeXcFile(store, 'icon-ch1')).toMatchObject({ status: 'present', routeWeather: { objects: 2 } });
});

it.each(['head', 'mkdtemp', 'append', 'read'])('publishes reach despite a route %s failure and retries only routes', async step => {
  const { store, index, part } = routeCopy(), error = new Error(step);
  if (step === 'head') store.headOverride = (key, result) => { if (key === index) throw error; return result; };
  if (step === 'mkdtemp') vi.mocked(mkdtemp).mockRejectedValueOnce(error);
  if (step === 'append') vi.mocked(writeFile).mockRejectedValueOnce(error);
  if (step === 'read') vi.mocked(buildXcFile).mockImplementationOnce(async (...args) => {
    await args[5]!(0, undefined, error);
    return reach;
  });
  await expect(writeXcFile(store, 'gfs', { allowNoAirspace: true })).rejects.toBe(error);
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
  await expect(writeXcFile(store, 'gfs', { allowNoAirspace: true })).rejects.toThrow('injected failure');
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
