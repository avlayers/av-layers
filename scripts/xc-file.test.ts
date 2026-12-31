import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { MODEL_IDS } from '@av/contracts/models';
import { parseRouteWeatherIndex, routeWeatherKey, routeWeatherLayout, routeWeatherPrefix } from '@av/contracts/route-weather';
import { seriesPrefix } from '@av/contracts/wind-series';
import { XC_TILE_BYTES, xcFileKey } from '@av/contracts/xc-file';
import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import { MemoryStorage } from '~tests/memory-storage.js';
import type * as BuildReader from '../apps/archive/src/build-reader.js';
import { readBuildManifest } from '../apps/archive/src/build-reader.js';
import { buildXcFile, readXcLattice } from '../apps/archive/src/xc-file.js';
import { outlineForecastBuild, readBuildPlan } from '../apps/batch/src/parallel.js';
import { writeWindSeries } from '../apps/batch/src/wind-series.js';
import { downloadForecastControlReceipts } from './forecast-control.js';
import { writePlannedXcFile, writeXcFile } from './xc-file.js';

const reach = { bytes: Uint8Array.of(7, 8, 9), tiles: 2, detailTiles: 1, frames: 24, largestTile: 3, largestTileId: '5/16/11' };

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, mkdtemp: vi.fn(fs.mkdtemp), writeFile: vi.fn(fs.writeFile) };
});
vi.mock('../apps/archive/src/build-reader.js', async original => ({ ...await original<typeof BuildReader>(), readBuildManifest: vi.fn(async () => ({ manifest: { model: 'gfs', surfaces: [] } })) }));
vi.mock('../apps/batch/src/parallel.js', () => ({ readBuildPlan: vi.fn(), outlineForecastBuild: vi.fn() }));
vi.mock('./forecast-control.js', async original => ({ ...await original<typeof import('./forecast-control.js')>(), downloadForecastControlReceipts: vi.fn(async () => {}) }));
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

const [older, latest, next, gone] = ['20261227T000000Z-aaaaaaaa', '20261227T060000Z-bbbbbbbb-bbbb-4000-8000-000000000000',
  '20261227T120000Z-dddddddd-dddd-4000-8000-000000000000', '20261226T000000Z-cccccccc'] as const;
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

function routeCopy(model = 'gfs', reads = 2) {
  vi.stubEnv('VITE_AIRSPACE', '');
  const manifest = fixtureManifestV5({ model, buildId: latest, mapData });
  Object.assign(manifest.surfaces.find(s => s.kind === 'native')!.grid, { width: 8, height: 8 });
  const ref = { manifest, sha256: 'c'.repeat(64) };
  for (let i = 0; i < reads; i++) vi.mocked(readBuildManifest).mockResolvedValueOnce(ref);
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

it('keeps the v3 copy of a build whose XC file predates v4, and writes v4 with a new XC file (#1987)', async () => {
  const { store, index } = routeCopy('gfs', 1), v3 = routeWeatherKey(routeWeatherPrefix('gfs', latest, 'v3'));
  store.set(xcFileKey('gfs', latest), Uint8Array.of(1));
  store.set(v3, Uint8Array.of(1), { metadata: { sha256: 'b'.repeat(64) } });
  expect(await writeXcFile(store, 'gfs')).toEqual({ status: 'present', buildId: latest, deleted: 0 });
  expect(store.bytes(index)).toBeUndefined();
  expect(readXcLattice).not.toHaveBeenCalled();
  await store.delete([xcFileKey('gfs', latest)]);
  expect(await writeXcFile(store, 'gfs', { allowNoAirspace: true })).toMatchObject({ status: 'written', routeWeather: { objects: 2 } });
  expect(store.bytes(index)).toBeDefined();
});

function planned(model = 'gfs') {
  const manifest = fixtureManifestV5({ model, buildId: next, mapData });
  Object.assign(manifest.surfaces.find(s => s.kind === 'native')!.grid, { width: 8, height: 8 });
  const mapRoot = { key: `builds/${model}/${next}/map-data.json`, bytes: Uint8Array.of(1, 2) };
  vi.mocked(readBuildPlan).mockResolvedValue({ model, buildId: next, deadlineAt: new Date(Date.now() + 60_000).toISOString() } as Awaited<ReturnType<typeof readBuildPlan>>);
  vi.mocked(outlineForecastBuild).mockResolvedValue({ manifest: manifest as Awaited<ReturnType<typeof outlineForecastBuild>>['manifest'], mapRoot });
  return { store: published(true, model), manifest, mapRoot };
}

it('writes both files of a planned build before the pointer names it, then leaves them to the published build', async () => {
  const { store, manifest, mapRoot } = planned(), stale = xcFileKey('gfs', gone), index = routeWeatherKey(routeWeatherPrefix('gfs', next));
  store.set(stale, Uint8Array.of(0));
  vi.mocked(buildXcFile).mockImplementationOnce(async (source, m, ref, signal, airspace, sink) => {
    // The publisher may not have stored the map-data root yet.
    expect((await source.get(mapRoot.key))?.bytes).toBe(mapRoot.bytes);
    expect(ref).toEqual(mapData);
    await readXcLattice(source, m, ref, signal, airspace, sink);
    return reach;
  });
  expect(await writePlannedXcFile(store, 'gfs', 'output', { allowNoAirspace: true })).toMatchObject({ status: 'written', buildId: next, routeWeather: { objects: 2 } });
  // Only the published build's writer prunes.
  expect(files(store)).toEqual([stale, xcFileKey('gfs', next)].sort());
  expect(store.bytes(mapRoot.key)).toBeUndefined();
  expect(() => parseRouteWeatherIndex(store.bytes(index)!, manifest, mapData)).not.toThrow();

  expect(await writePlannedXcFile(store, 'gfs', 'output')).toEqual({ status: 'present', buildId: next });
  setTestPointer(store, next, [next, latest]);
  expect(await writeXcFile(store, 'gfs')).toEqual({ status: 'present', buildId: next, deleted: 1 });
  expect(files(store)).toEqual([xcFileKey('gfs', next)]);
  for (const read of [outlineForecastBuild, downloadForecastControlReceipts, buildXcFile]) expect(read).toHaveBeenCalledTimes(1);
  expect(readBuildManifest).not.toHaveBeenCalled();
});

it('leaves a planned build whose copy broke off to the published build', async () => {
  const { store, manifest } = planned(), index = routeWeatherKey(routeWeatherPrefix('gfs', next));
  await expect(writePlannedXcFile(store, 'icon-eu', 'output')).rejects.toThrow('differs from the workflow model');
  vi.mocked(outlineForecastBuild).mockRejectedValueOnce(new Error('missing receipt'));
  await expect(writePlannedXcFile(store, 'gfs', 'output', { allowNoAirspace: true })).rejects.toThrow('missing receipt');
  expect(files(store)).toEqual([]);
  store.failKey = index;
  await expect(writePlannedXcFile(store, 'gfs', 'output', { allowNoAirspace: true })).rejects.toThrow('injected failure');
  store.failKey = '';
  setTestPointer(store, next, [next, latest]);
  vi.mocked(readBuildManifest).mockResolvedValueOnce({ manifest, sha256: 'c'.repeat(64) });
  expect(await writeXcFile(store, 'gfs')).toMatchObject({ status: 'present', buildId: next, routeWeather: { objects: 2 } });
  expect(store.bytes(index)).toBeDefined();
  expect(buildXcFile).toHaveBeenCalledTimes(1);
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

const [Z, A, B, C, D] = [
  '20261130T180000Z-00000000-0000-4000-8000-000000000000',
  '20261201T000000Z-aaaaaaaa-aaaa-4000-8000-000000000001',
  '20261201T060000Z-bbbbbbbb-bbbb-4000-8000-000000000002',
  '20261201T120000Z-cccccccc-cccc-4000-8000-000000000003',
  '20261201T180000Z-dddddddd-dddd-4000-8000-000000000004'
] as const;
const ALL_IDS = [Z, A, B, C, D] as const;
const ROUTE_INDEX_META = { metadata: { sha256: 'b'.repeat(64) } };

function setTestPointer(store: MemoryStorage, latestBuildId: string, retained: readonly string[], model = 'gfs') {
  store.set(`catalog/${model}/latest.json`, new TextEncoder().encode(JSON.stringify({
    version: 1, model, latestBuildId, retained: retained.map(id => row(id, true, model))
  })));
}

function seedIndexedCopies(store: MemoryStorage, ids: readonly string[] = ALL_IDS) {
  for (const id of ids) {
    const sPrefix = seriesPrefix('gfs', id), rPrefix = routeWeatherPrefix('gfs', id);
    store.set(`${sPrefix}/index.json`, Uint8Array.of(1));
    store.set(`${sPrefix}/fine/0/0-0.bin`, Uint8Array.of(2));
    store.set(routeWeatherKey(rPrefix), Uint8Array.of(3), ROUTE_INDEX_META);
    store.set(routeWeatherKey(rPrefix, 0), Uint8Array.of(4));
  }
  // Unrelated prefixes that neither writer may modify.
  store.set(`${seriesPrefix('icon-eu', Z)}/index.json`, Uint8Array.of(5));
  store.set(routeWeatherKey(routeWeatherPrefix('icon-eu', Z)), Uint8Array.of(6), ROUTE_INDEX_META);
  store.set(`builds/gfs/${Z}/manifest.json`, Uint8Array.of(7));
}

function survivors(store: MemoryStorage, root: string, indexFile: string, partFile: string) {
  const present = ALL_IDS.filter(id => store.bytes(`${root}${id}/${indexFile}`) !== undefined);
  for (const id of ALL_IDS) {
    const kept = present.includes(id);
    expect(store.bytes(`${root}${id}/${partFile}`) !== undefined).toBe(kept);
  }
  return present;
}

it.each([
  { label: 'A copied with B/BA -> D/DCBA', requested: A, before: [B, [B, A]], after: [D, [D, C, B, A]], expected: [A, B, C, D] },
  { label: 'A copied with B/DCBA -> D/DCBA', requested: A, before: [B, [D, C, B, A]], after: [D, [D, C, B, A]], expected: [A, B, C, D] },
  { label: 'A copied with B/CBA -> C/CBA', requested: A, before: [B, [C, B, A]], after: [C, [C, B, A]], expected: [A, B, C] },
  { label: 'A copied with D/DCBA stable', requested: A, before: [D, [D, C, B, A]], after: [D, [D, C, B, A]], expected: [A, D] },
  { label: 'A copied with B/DCBA -> B/CBA', requested: A, before: [B, [D, C, B, A]], after: [B, [C, B, A]], expected: [A, B, C] },
  { label: 'B copied with B/BA -> C/CBA', requested: B, before: [B, [B, A]], after: [C, [C, B, A]], expected: [A, B, C] }
] as const)('writeWindSeries and writeXcFile share identical survivors: $label', async ({ requested, before, after, expected }) => {
  vi.stubEnv('VITE_AIRSPACE', '');

  // Run writeWindSeries with headOverride switching the pointer on the requested index.
  const seriesStore = new MemoryStorage();
  seedIndexedCopies(seriesStore);
  setTestPointer(seriesStore, before[0], before[1]);
  const seriesBatches: string[][] = [];
  const seriesBaseDelete = seriesStore.delete.bind(seriesStore);
  seriesStore.delete = async keys => { seriesBatches.push([...keys]); await seriesBaseDelete(keys); };
  const seriesIndexKey = `${seriesPrefix('gfs', requested)}/index.json`;
  let seriesSwitched = false;
  seriesStore.headOverride = (key, result) => {
    if (key === seriesIndexKey && !seriesSwitched) {
      seriesSwitched = true;
      setTestPointer(seriesStore, after[0], after[1]);
    }
    return result;
  };
  const seriesOutcome = await writeWindSeries(seriesStore, 'gfs', { buildId: requested });
  expect(seriesOutcome).toMatchObject({ status: 'present', buildId: requested });
  expect(seriesSwitched).toBe(true);
  const seriesSurviving = survivors(seriesStore, seriesPrefix('gfs', ''), 'index.json', 'fine/0/0-0.bin');

  // Run writeXcFile with headOverride switching the pointer on the requested index.
  const routeStore = new MemoryStorage();
  seedIndexedCopies(routeStore);
  routeStore.set(xcFileKey('gfs', requested), Uint8Array.of(9));
  setTestPointer(routeStore, before[0], before[1]);
  const routeBatches: string[][] = [];
  const routeBaseDelete = routeStore.delete.bind(routeStore);
  routeStore.delete = async keys => { routeBatches.push([...keys]); await routeBaseDelete(keys); };
  const routeIndexKey = routeWeatherKey(routeWeatherPrefix('gfs', requested));
  let routeSwitched = false;
  routeStore.headOverride = (key, result) => {
    if (key === routeIndexKey && !routeSwitched) {
      routeSwitched = true;
      setTestPointer(routeStore, after[0], after[1]);
    }
    return result;
  };
  const routeOutcome = await writeXcFile(routeStore, 'gfs', { buildId: requested });
  expect(routeOutcome).toMatchObject({ status: 'present', buildId: requested });
  expect(routeSwitched).toBe(true);
  const routeSurviving = survivors(routeStore, routeWeatherPrefix('gfs', ''), 'index.bin', '0.bin');

  expect(seriesSurviving).toEqual([...expected]);
  expect(routeSurviving).toEqual([...expected]);
  expect(routeSurviving).toEqual(seriesSurviving);

  // Both writers delete top-level indexes before payload parts.
  const keptSet = new Set<string>(expected);
  const retired = ALL_IDS.filter(id => !keptSet.has(id));
  expect(seriesBatches).toEqual([
    expect.arrayContaining(retired.map(id => `${seriesPrefix('gfs', id)}/index.json`)),
    expect.arrayContaining(retired.map(id => `${seriesPrefix('gfs', id)}/fine/0/0-0.bin`))
  ]);
  expect(routeBatches).toEqual([
    expect.arrayContaining(retired.map(id => routeWeatherKey(routeWeatherPrefix('gfs', id)))),
    expect.arrayContaining(retired.map(id => routeWeatherKey(routeWeatherPrefix('gfs', id), 0)))
  ]);

  // Unrelated prefixes (other models, builds, and the other copy format) stay intact.
  for (const store of [seriesStore, routeStore]) {
    expect(store.bytes(`${seriesPrefix('icon-eu', Z)}/index.json`)).toBeDefined();
    expect(store.bytes(routeWeatherKey(routeWeatherPrefix('icon-eu', Z)))).toBeDefined();
    expect(store.bytes(`builds/gfs/${Z}/manifest.json`)).toBeDefined();
  }
  expect(seriesStore.bytes(routeWeatherKey(routeWeatherPrefix('gfs', Z)))).toBeDefined();
  expect(routeStore.bytes(`${seriesPrefix('gfs', Z)}/index.json`)).toBeDefined();
});

it('deletes nothing in writeWindSeries or writeXcFile when the pointer disappears between reads', async () => {
  vi.stubEnv('VITE_AIRSPACE', '');

  const seriesStore = new MemoryStorage();
  seedIndexedCopies(seriesStore);
  setTestPointer(seriesStore, B, [B, A]);
  seriesStore.headOverride = (key, result) => {
    if (key === `${seriesPrefix('gfs', A)}/index.json`) seriesStore.objects.delete('catalog/gfs/latest.json');
    return result;
  };
  expect(await writeWindSeries(seriesStore, 'gfs', { buildId: A })).toMatchObject({ status: 'present', buildId: A, deleted: 0 });
  expect(survivors(seriesStore, seriesPrefix('gfs', ''), 'index.json', 'fine/0/0-0.bin')).toEqual([...ALL_IDS]);

  const routeStore = new MemoryStorage();
  seedIndexedCopies(routeStore);
  routeStore.set(xcFileKey('gfs', A), Uint8Array.of(9));
  routeStore.set(xcFileKey('gfs', Z), Uint8Array.of(8));
  setTestPointer(routeStore, B, [B, A]);
  routeStore.headOverride = (key, result) => {
    if (key === routeWeatherKey(routeWeatherPrefix('gfs', A))) routeStore.objects.delete('catalog/gfs/latest.json');
    return result;
  };
  expect(await writeXcFile(routeStore, 'gfs', { buildId: A })).toMatchObject({ status: 'present', buildId: A, deleted: 0 });
  expect(survivors(routeStore, routeWeatherPrefix('gfs', ''), 'index.bin', '0.bin')).toEqual([...ALL_IDS]);
  expect(routeStore.bytes(xcFileKey('gfs', Z))).toBeDefined();
});

it('writeXcFile matches shared retention on newly written backfill, rollback, nested index.bin, failed index delete, and abort retry', async () => {
  vi.stubEnv('VITE_AIRSPACE', '');
  const mockManifest = (buildId: string) => {
    const manifest = fixtureManifestV5({ model: 'gfs', buildId, mapData });
    Object.assign(manifest.surfaces.find(s => s.kind === 'native')!.grid, { width: 8, height: 8 });
    vi.mocked(readBuildManifest).mockResolvedValueOnce({ manifest, sha256: 'c'.repeat(64) });
  };

  // Newly written backfill of A with nested index.bin ignored and pointer moving B/DCBA -> D/DCBA.
  const backfill = new MemoryStorage();
  seedIndexedCopies(backfill, [Z, B, C, D]);
  backfill.set(xcFileKey('gfs', A), Uint8Array.of(9));
  // Nested index-like file under A must not prevent writing top-level A/index.bin.
  backfill.set(`${routeWeatherPrefix('gfs', A)}/nested/index.bin`, Uint8Array.of(1), ROUTE_INDEX_META);
  // Nested index-like file under Z must be deleted with parts (phase 2), not top-level indexes (phase 1).
  backfill.set(`${routeWeatherPrefix('gfs', Z)}/nested/index.bin`, Uint8Array.of(2));
  setTestPointer(backfill, B, [D, C, B, A]);
  mockManifest(A);
  let moved = false;
  backfill.afterPut = key => {
    if (moved || key !== routeWeatherKey(routeWeatherPrefix('gfs', A))) return;
    moved = true;
    setTestPointer(backfill, D, [D, C, B, A]);
  };
  const backfillBatches: string[][] = [];
  const baseBackfillDelete = backfill.delete.bind(backfill);
  backfill.delete = async keys => { backfillBatches.push([...keys]); await baseBackfillDelete(keys); };
  expect(await writeXcFile(backfill, 'gfs', { buildId: A })).toMatchObject({ status: 'present', buildId: A, routeWeather: { objects: 2 }, deleted: 3 });
  expect(survivors(backfill, routeWeatherPrefix('gfs', ''), 'index.bin', '0.bin')).toEqual([A, B, C, D]);
  expect(backfillBatches).toEqual([
    [routeWeatherKey(routeWeatherPrefix('gfs', Z))],
    expect.arrayContaining([routeWeatherKey(routeWeatherPrefix('gfs', Z), 0), `${routeWeatherPrefix('gfs', Z)}/nested/index.bin`])
  ]);
  expect(backfillBatches[1]).toHaveLength(2);

  // Concurrent rollback C/CBA -> A/CBA protects A, B, C and retires D and Z; failed index delete keeps payloads intact.
  const rollback = new MemoryStorage();
  seedIndexedCopies(rollback);
  rollback.set(xcFileKey('gfs', C), Uint8Array.of(9));
  setTestPointer(rollback, C, [C, B, A]);
  rollback.headOverride = (key, result) => {
    if (key === routeWeatherKey(routeWeatherPrefix('gfs', C))) setTestPointer(rollback, A, [C, B, A]);
    return result;
  };
  const failedBatches: string[][] = [];
  const baseRollbackDelete = rollback.delete.bind(rollback);
  rollback.delete = async keys => {
    failedBatches.push([...keys]);
    throw new Error('route index delete failed');
  };
  await expect(writeXcFile(rollback, 'gfs', { buildId: C })).rejects.toThrow('route index delete failed');
  expect(failedBatches).toEqual([expect.arrayContaining([
    routeWeatherKey(routeWeatherPrefix('gfs', Z)),
    routeWeatherKey(routeWeatherPrefix('gfs', D))
  ])]);
  expect(rollback.bytes(routeWeatherKey(routeWeatherPrefix('gfs', Z), 0))).toBeDefined();
  expect(rollback.bytes(routeWeatherKey(routeWeatherPrefix('gfs', D), 0))).toBeDefined();

  // Interrupt between deletion phases via abort, then retry to convergence.
  setTestPointer(rollback, C, [C, B, A]);
  const abortController = new AbortController();
  const retryBatches: string[][] = [];
  rollback.delete = async keys => {
    retryBatches.push([...keys]);
    await baseRollbackDelete(keys);
    if (keys.includes(routeWeatherKey(routeWeatherPrefix('gfs', Z)))) abortController.abort(new Error('interrupted route prune'));
  };
  await expect(writeXcFile(rollback, 'gfs', { buildId: C, signal: abortController.signal })).rejects.toThrow('interrupted route prune');
  expect(rollback.bytes(routeWeatherKey(routeWeatherPrefix('gfs', Z)))).toBeUndefined();
  expect(rollback.bytes(routeWeatherKey(routeWeatherPrefix('gfs', Z), 0))).toBeDefined();

  // Steady-state rollback retry (latest A, retained CBA) finishes removing Z/0.bin and D/0.bin, plus B since latest is now stable A.
  rollback.headOverride = undefined;
  rollback.delete = async keys => { retryBatches.push([...keys]); await baseRollbackDelete(keys); };
  setTestPointer(rollback, A, [C, B, A]);
  rollback.set(xcFileKey('gfs', A), Uint8Array.of(9));
  expect(await writeXcFile(rollback, 'gfs', { buildId: A })).toMatchObject({ status: 'present', buildId: A, deleted: 4 });
  expect(survivors(rollback, routeWeatherPrefix('gfs', ''), 'index.bin', '0.bin')).toEqual([A, C]);
});

it('warns when a tile steps down or passes 75% of XC_TILE_BYTES while writing both XC and route weather (#1944)', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    // Stepped-down tile emits ::warning:: and still writes both XC reach and route-weather index.
    const stepped = routeCopy('rrfs');
    const steppedBytes = Math.floor(XC_TILE_BYTES * 0.72);
    vi.mocked(buildXcFile).mockImplementationOnce(async (...args) => {
      await readXcLattice(...args);
      return {
        ...reach,
        largestTile: steppedBytes,
        largestTileId: '5/6/13',
        steppedTiles: [{ tile: '5/6/13', columns: 96, rows: 96, bytes: steppedBytes }]
      };
    });
    expect(await writeXcFile(stepped.store, 'rrfs', { allowNoAirspace: true })).toMatchObject({
      status: 'written',
      largestTile: steppedBytes,
      largestTileId: '5/6/13',
      steppedTiles: [{ tile: '5/6/13', columns: 96, rows: 96, bytes: steppedBytes }],
      routeWeather: { objects: 2 }
    });
    expect(stepped.store.bytes(xcFileKey('rrfs', latest))).toBeDefined();
    expect(stepped.store.bytes(stepped.index)).toBeDefined();
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^::warning::XC tile 5\/6\/13 .* stepped down to 96x96 \(1509949 B, 72% of 2097152 B\)$/));

    // Unstepped tile past 75% of XC_TILE_BYTES emits ::warning:: with tile and size.
    log.mockClear();
    vi.mocked(readBuildManifest).mockReset();
    const nearCap = routeCopy('icon-eu');
    const nearBytes = Math.floor(XC_TILE_BYTES * 0.8);
    vi.mocked(buildXcFile).mockImplementationOnce(async (...args) => {
      await readXcLattice(...args);
      return { ...reach, largestTile: nearBytes, largestTileId: '5/16/11' };
    });
    expect(await writeXcFile(nearCap.store, 'icon-eu', { allowNoAirspace: true })).toMatchObject({
      status: 'written',
      largestTile: nearBytes,
      routeWeather: { objects: 2 }
    });
    expect(nearCap.store.bytes(xcFileKey('icon-eu', latest))).toBeDefined();
    expect(nearCap.store.bytes(nearCap.index)).toBeDefined();
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^::warning::XC tile 5\/16\/11 .* is 1677721 B \(80% of 2097152 B\)$/));

    // Tile at or below 75% without step-down stays silent.
    log.mockClear();
    vi.mocked(readBuildManifest).mockReset();
    const quiet = routeCopy('gfs');
    expect(await writeXcFile(quiet.store, 'gfs', { allowNoAirspace: true })).toMatchObject({ status: 'written', routeWeather: { objects: 2 } });
    expect(log).not.toHaveBeenCalledWith(expect.stringMatching(/^::warning::/));
  } finally {
    log.mockRestore();
  }
});
