import { gunzipSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import { SITE_TILES } from '@av/client/site-version';
import { historyKeys, historyRuns } from '@av/contracts/history';
import { launchFileKey, launchHourKey, launchHourPrefix } from '@av/contracts/launch-file';
import { MemoryStorage } from '~tests/memory-storage.js';
import type * as BuildReader from '../apps/archive/src/build-reader.js';
import { buildLaunchFile } from '../apps/archive/src/launch-file.js';
import { storageReport } from '../apps/batch/src/storage-report.js';
import { siteLaunches, writeLaunchFile } from './launch-file.js';

// What the file holds is checked against the point forecast in apps/api/test/launches.test.ts.
vi.mock('../apps/archive/src/build-reader.js', async original => ({ ...await original<typeof BuildReader>(), readBuildManifest: async () => ({ manifest: {} }) }));
vi.mock('../apps/archive/src/launch-file.js', () => ({ buildLaunchFile: vi.fn(async () => ({
  bytes: Uint8Array.of(1, 2), tiles: 1, launches: 3, largestTile: 1,
  *hours() { for (const frame of ['f001', 'f002']) yield { frame, bytes: Uint8Array.of(1, 2, 3) }; }
})) }));
afterEach(() => { vi.clearAllMocks(); });

const [older, latest, gone] = [
  '20261227T000000Z-00000000-0000-0000-0000-000000000001',
  '20261227T060000Z-00000000-0000-0000-0000-000000000002',
  '20261226T000000Z-00000000-0000-0000-0000-000000000003'
] as const;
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

const kept = (id: string) => { const { file, manifest } = historyKeys('gfs', id); return [file, manifest]; };

it('keeps each retained file with its manifest once, before any is removed, and makes up for a failed copy', async () => {
  const store = published(), encoded = (id: string) => new TextEncoder().encode(`{"buildId":"${id}"}`);
  for (const id of [older, latest]) store.set(`builds/gfs/${id}/manifest.json`, encoded(id));
  store.set(launchFileKey('gfs', older), Uint8Array.of(9)); store.set(launchFileKey('gfs', gone), Uint8Array.of(0));
  const history = () => [...store.objects.keys()].filter(key => key.startsWith('history/')).sort();
  store.failKey = historyKeys('gfs', latest).manifest;
  await expect(writeLaunchFile(store, 'gfs', { history: true })).rejects.toThrow('injected failure');
  expect(store.bytes(launchFileKey('gfs', gone))).toBeDefined();
  // Before retry, latest has only .bin in history: 1 object stored, 0 complete kept runs.
  const beforeRetryReport = await storageReport(store, 'gfs', Date.parse('2026-12-27T12:00:00Z'));
  expect(beforeRetryReport.history).toMatchObject({ objects: 1, runs: 0 });
  const beforeRetryRuns = historyRuns('gfs');
  for (const key of history()) beforeRetryRuns.add(key);
  expect(beforeRetryRuns.runs()).toEqual([]);
  store.failKey = '';
  const { history: added } = await writeLaunchFile(store, 'gfs', { history: true });
  expect(added).toBeGreaterThan(0);
  expect(history()).toEqual([older, latest].flatMap(id => kept(id)).sort());
  // After retry, both older and latest have complete pairs: 4 objects stored, 2 complete kept runs.
  const afterRetryReport = await storageReport(store, 'gfs', Date.parse('2026-12-27T12:00:00Z'));
  expect(afterRetryReport.history).toMatchObject({ objects: 4, runs: 2 });
  const afterRetryRuns = historyRuns('gfs');
  for (const key of history()) afterRetryRuns.add(key);
  expect(afterRetryRuns.runs().map(item => item.buildId)).toEqual([older, latest]);
  for (const [id, bytes] of [[older, [9]], [latest, [1, 2]]] as const) {
    const keys = historyKeys('gfs', id);
    expect([...store.bytes(keys.file)!]).toEqual(bytes);
    expect(new Uint8Array(gunzipSync(store.bytes(keys.manifest)!))).toEqual(encoded(id));
  }
  expect(await writeLaunchFile(store, 'gfs', { history: true })).toEqual({ status: 'present', buildId: latest, deleted: 0, history: 0 });
  // A build the pointer still names after its manifest went does not stop the job.
  for (const key of [...kept(older), `builds/gfs/${older}/manifest.json`]) store.objects.delete(key);
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(await writeLaunchFile(store, 'gfs', { history: true })).toMatchObject({ status: 'present', history: 0 });
  expect(logged).toHaveBeenCalledOnce();
  logged.mockRestore();
  // The launch file's cleanup never reaches a kept one.
  store.set('catalog/gfs/latest.json', new TextEncoder().encode(JSON.stringify({ version: 1, model: 'gfs', latestBuildId: latest, retained: [row(latest)] })));
  expect(await writeLaunchFile(store, 'gfs', { history: true })).toMatchObject({ deleted: 1 });
  expect(history()).toEqual(kept(latest).sort());
});

it('never copies a withdrawn run again', async () => {
  const store = published();
  for (const id of [older, latest]) store.set(`builds/gfs/${id}/manifest.json`, new TextEncoder().encode('{}'));
  store.set(launchFileKey('gfs', older), Uint8Array.of(9));
  store.set(historyKeys('gfs', older).withdrawn, new Uint8Array(0));
  await writeLaunchFile(store, 'gfs', { history: true });
  const history = [...store.objects.keys()].filter(key => key.startsWith('history/')).sort();
  expect(history).toEqual([historyKeys('gfs', older).withdrawn, ...kept(latest)].sort());
});

it('reads the named launches of the app', async () => {
  const { sites, pge, osm } = await siteLaunches();
  expect(sites).toBe(SITE_TILES.version);
  expect(pge.length).toBeGreaterThan(10_000);
  expect(osm.length).toBeGreaterThan(3000);
});

it('backfills the live hours of an existing launch file, resumes after a failed upload and removes old copies', async () => {
  const store = published(), root = launchHourPrefix('gfs'), first = launchHourKey('gfs', latest, SITE_TILES.version, 'f001'), last = launchHourKey('gfs', latest, SITE_TILES.version, 'f002');
  store.set(launchFileKey('gfs', latest), Uint8Array.of(7));
  store.set(launchHourKey('gfs', gone, SITE_TILES.version, 'f001'), Uint8Array.of(9));
  const index = `${root}${latest}/${SITE_TILES.version}.json`;
  const otherSites = launchHourKey('gfs', latest, 'othersites', 'f001');
  store.set(otherSites, Uint8Array.of(7));
  store.failKey = last;
  await expect(writeLaunchFile(store, 'gfs')).rejects.toThrow('injected failure');
  expect(store.bytes(first)).toBeDefined();
  expect(store.bytes(index)).toBeUndefined();
  store.failKey = '';
  expect(await writeLaunchFile(store, 'gfs')).toMatchObject({ hourFiles: 2, hourBytes: 6, deleted: 1 });
  expect(store.bytes(index)).toBeDefined();
  expect(store.bytes(otherSites)).toEqual(Uint8Array.of(7));
  expect(store.bytes(last)).toBeDefined();
  expect(store.bytes(launchHourKey('gfs', gone, SITE_TILES.version, 'f001'))).toBeUndefined();
  expect(store.bytes(launchFileKey('gfs', latest))).toEqual(Uint8Array.of(7));
  expect(await writeLaunchFile(store, 'gfs')).toEqual({ status: 'present', buildId: latest, deleted: 0 });
  expect(buildLaunchFile).toHaveBeenCalledTimes(2);
});

it('records an intentional omission so retries never re-read the build for it', async () => {
  const store = published();
  vi.mocked(buildLaunchFile).mockResolvedValueOnce({ bytes: Uint8Array.of(1), tiles: 0, launches: 0, largestTile: 0 });
  expect(await writeLaunchFile(store, 'gfs')).toMatchObject({ status: 'written' });
  expect(await writeLaunchFile(store, 'gfs')).toMatchObject({ status: 'present' });
  expect(buildLaunchFile).toHaveBeenCalledTimes(1);
});
