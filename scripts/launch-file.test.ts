import { afterEach, expect, it, vi } from 'vitest';
import { SITE_TILES } from '@av/client/site-version';
import { launchFileKey } from '@av/contracts/launch-file';
import { MemoryStorage } from '~tests/memory-storage.js';
import type * as BuildReader from '../apps/archive/src/build-reader.js';
import { buildLaunchFile } from '../apps/archive/src/launch-file.js';
import { siteLaunches, writeLaunchFile } from './launch-file.js';

// What the file holds is checked against the point forecast in apps/api/test/launches.test.ts.
vi.mock('../apps/archive/src/build-reader.js', async original => ({ ...await original<typeof BuildReader>(), readBuildManifest: async () => ({ manifest: {} }) }));
vi.mock('../apps/archive/src/launch-file.js', () => ({ buildLaunchFile: vi.fn(async () => ({ bytes: Uint8Array.of(1, 2), tiles: 1, launches: 3, largestTile: 1 })) }));
afterEach(() => { vi.clearAllMocks(); });

const [older, latest, gone] = ['20261227T000000Z-aaaaaaaa', '20261227T060000Z-bbbbbbbb', '20261226T000000Z-cccccccc'] as const;
const row = (buildId: string) => ({ buildId, manifestKey: `builds/gfs/${buildId}/manifest.json`, cycle: '2026-12-27T00:00:00Z', expiresAt: '2026-12-29T00:00:00Z' });
function published() {
  const store = new MemoryStorage();
  store.set('catalog/gfs/latest.json', new TextEncoder().encode(JSON.stringify({ version: 1, model: 'gfs', latestBuildId: latest, retained: [row(latest), row(older)] })));
  return store;
}
const files = (store: MemoryStorage) => [...store.objects.keys()].filter(key => key.startsWith('launches/')).sort();

it('writes each retained build once and removes the files of the others', async () => {
  const store = published(), other = launchFileKey('gfs-other', gone);
  store.set(launchFileKey('gfs', gone), Uint8Array.of(0)); store.set(other, Uint8Array.of(0));
  expect(await writeLaunchFile(store, 'gfs')).toMatchObject({ status: 'written', buildId: latest, launches: 3, bytes: 2, deleted: 1 });
  expect(await writeLaunchFile(store, 'gfs', { buildId: older })).toMatchObject({ status: 'written', buildId: older, deleted: 0 });
  expect(files(store)).toEqual([other, launchFileKey('gfs', older), launchFileKey('gfs', latest)].sort());
  // A run that failed after its write still cleans up when it is run again.
  store.set(launchFileKey('gfs', gone), Uint8Array.of(0));
  expect(await writeLaunchFile(store, 'gfs')).toEqual({ status: 'present', buildId: latest, deleted: 1 });
  expect(buildLaunchFile).toHaveBeenCalledTimes(2);
});

it('writes nothing for a build that is not retained, fails to read, or is not there', async () => {
  const store = published();
  await expect(writeLaunchFile(store, 'gfs', { buildId: gone })).rejects.toThrow('not retained');
  vi.mocked(buildLaunchFile).mockRejectedValueOnce(new Error('Shard range missing'));
  await expect(writeLaunchFile(store, 'gfs')).rejects.toThrow('Shard range missing');
  expect(files(store)).toEqual([]);
  expect(await writeLaunchFile(new MemoryStorage(), 'gfs')).toEqual({ status: 'unavailable' });
});

it('reads the named launches of the app', async () => {
  const { sites, pge, osm } = await siteLaunches();
  expect(sites).toBe(SITE_TILES.version);
  expect(pge.length).toBeGreaterThan(10_000);
  expect(osm.length).toBeGreaterThan(3000);
});
