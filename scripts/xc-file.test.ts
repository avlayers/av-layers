import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { xcFileKey } from '@av/contracts/xc-file';
import { MemoryStorage } from '~tests/memory-storage.js';
import type * as BuildReader from '../apps/archive/src/build-reader.js';
import { buildXcFile } from '../apps/archive/src/xc-file.js';
import { writeXcFile } from './xc-file.js';

vi.mock('../apps/archive/src/build-reader.js', async original => ({ ...await original<typeof BuildReader>(), readBuildManifest: async () => ({ manifest: {} }) }));
vi.mock('../apps/archive/src/xc-file.js', () => ({ buildXcFile: vi.fn(async () => ({ bytes: Uint8Array.of(7, 8, 9), tiles: 2, detailTiles: 1, frames: 24, largestTile: 3 })) }));
afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); });

const [older, latest, gone] = ['20261227T000000Z-aaaaaaaa', '20261227T060000Z-bbbbbbbb', '20261226T000000Z-cccccccc'] as const;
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
