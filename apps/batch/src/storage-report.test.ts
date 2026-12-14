import { expect, it } from 'vitest';
import { TerrainTestStorage } from '../../../tests/terrain-fixtures.js';
import { storageReport, storageSummary } from './storage-report.js';

const id = (day: number, n: number) => `202612${String(day).padStart(2, '0')}T000000Z-00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const OLD = id(1, 1), PREVIOUS = id(5, 2), LATEST = id(6, 3), STALLED = id(4, 4);
const NOW = Date.parse('2026-12-06T12:00:00Z');

class Store extends TerrainTestStorage {
  modified = new Map<string, Date>();
  override async list(prefix: string) {
    return (await super.list(prefix)).map(object => ({ ...object, lastModified: this.modified.get(object.key) ?? new Date(NOW) }));
  }
}

it('measures builds by part and both sweeps without deleting', async () => {
  const store = new Store(), bytes = (n: number) => new Uint8Array(n);
  const entry = (buildId: string) => ({ buildId, manifestKey: `builds/gfs/${buildId}/manifest.json`, cycle: '2026-12-06T00:00:00.000Z', expiresAt: '2026-12-08T00:00:00.000Z' });
  store.objects.set('catalog/gfs/latest.json', new TextEncoder().encode(JSON.stringify({ version: 1, model: 'gfs', latestBuildId: LATEST, retained: [entry(LATEST), entry(PREVIOUS)] })));
  for (const [key, size] of [
    [`builds/gfs/${LATEST}/manifest.json`, 10], [`builds/gfs/${LATEST}/map-data/f1/fine-0.bin`, 100], [`builds/gfs/${LATEST}/usable-lift-msl/f001.pmtiles`, 50],
    [`builds/gfs/${PREVIOUS}/manifest.json`, 1], [`builds/gfs/${PREVIOUS}/surfaces/native/samples/g0-b0.bin`, 30],
    [`builds/gfs/${PREVIOUS}/surfaces/native/samples/src-g0-b0.bin`, 20], [`builds/gfs/${PREVIOUS}/surfaces/native/profiles/g0-b0.bin`, 8], [`builds/gfs/${OLD}/manifest.json`, 5], [`builds/gfs/${OLD}/map-data/f1.json`, 7],
    [`series/v1/gfs/${LATEST}/index.json`, 2], [`series/v1/gfs/${LATEST}/fine/0.bin`, 40], [`series/v1/gfs/${PREVIOUS}/index.json`, 2],
    [`series/v1/gfs/${OLD}/index.json`, 2], [`series/v1/gfs/${OLD}/fine/0.bin`, 40], [`series/v1/gfs/${STALLED}/fine/0.bin`, 9]
  ] as const) store.objects.set(key, bytes(size));
  for (const key of store.objects.keys()) if (key.includes(OLD)) store.modified.set(key, new Date('2026-12-01T01:00:00Z'));
  const before = new Map(store.objects);

  const report = await storageReport(store, 'gfs', NOW);
  expect(store.objects).toEqual(before);
  expect(report.builds).toEqual({
    retained: { objects: 7, bytes: 219, parts: { root: 11, 'map-data': 100, raster: 50, samples: 30, inputs: 20, profiles: 8 } },
    unreferenced: { objects: 2, bytes: 12, parts: { root: 5, 'map-data': 7 } },
    cleanupEligible: { objects: 2, bytes: 12 }, unknownSizes: 0
  });
  // The next copy keeps the latest and the retained build before it; the old copy and a stalled one go.
  expect(report.series).toEqual({
    kept: [{ buildId: LATEST, objects: 2, bytes: 42, indexed: true }, { buildId: PREVIOUS, objects: 1, bytes: 2, indexed: true }],
    removable: { builds: 2, objects: 3, bytes: 51, unindexed: 1 }
  });
});

it('keeps an unreferenced build younger than the bucket lock', async () => {
  const store = new Store();
  store.objects.set('catalog/gfs/latest.json', new TextEncoder().encode(JSON.stringify({ version: 1, model: 'gfs', latestBuildId: LATEST,
    retained: [{ buildId: LATEST, manifestKey: `builds/gfs/${LATEST}/manifest.json`, cycle: '2026-12-06T00:00:00.000Z', expiresAt: '2026-12-08T00:00:00.000Z' }] })));
  store.objects.set(`builds/gfs/${STALLED}/manifest.json`, new Uint8Array(3));
  expect((await storageReport(store, 'gfs', NOW)).builds.cleanupEligible).toEqual({ objects: 0, bytes: 0 });
});

it('counts what cleanup counts: a pointer row without its manifest is unreferenced; no pointer, no deletes', async () => {
  const store = new Store();
  store.objects.set(`builds/gfs/${OLD}/manifest.json`, new Uint8Array(4));
  store.objects.set(`series/v1/gfs/${OLD}/index.json`, new Uint8Array(2));
  store.modified.set(`builds/gfs/${OLD}/manifest.json`, new Date('2026-12-01T01:00:00Z'));
  const none = await storageReport(store, 'gfs', NOW);
  expect(none).toMatchObject({ latestBuildId: null, cleanupBlocked: 'no pointer', builds: { cleanupEligible: { objects: 0 } }, series: { kept: [], removable: { builds: 0 } } });
  expect(storageSummary(none)).toContain('Cleanup deletes nothing: no pointer.');
  store.objects.set('catalog/gfs/latest.json', new TextEncoder().encode(JSON.stringify({ version: 1, model: 'gfs', latestBuildId: LATEST, retained: [LATEST, OLD].map(buildId =>
    ({ buildId, manifestKey: `builds/gfs/${buildId}/manifest.json`, cycle: '2026-12-01T00:00:00.000Z', expiresAt: buildId === OLD ? '2026-12-03T00:00:00.000Z' : '2026-12-08T00:00:00.000Z' })) })));
  store.objects.set(`builds/gfs/${LATEST}/manifest.json`, new Uint8Array(2));
  // OLD's row has expired, so cleanup drops it and deletes the build.
  expect((await storageReport(store, 'gfs', NOW)).builds).toMatchObject({ retained: { objects: 1 }, cleanupEligible: { objects: 1, bytes: 4 } });
});

it('deletes nothing when cleanup would refuse: the latest manifest is missing', async () => {
  const store = new Store();
  store.objects.set('catalog/gfs/latest.json', new TextEncoder().encode(JSON.stringify({ version: 1, model: 'gfs', latestBuildId: LATEST,
    retained: [{ buildId: LATEST, manifestKey: `builds/gfs/${LATEST}/manifest.json`, cycle: '2026-12-06T00:00:00.000Z', expiresAt: '2026-12-08T00:00:00.000Z' }] })));
  store.objects.set(`builds/gfs/${OLD}/map-data/f1.json`, new Uint8Array(3));
  store.modified.set(`builds/gfs/${OLD}/map-data/f1.json`, new Date('2026-12-01T01:00:00Z'));
  const report = await storageReport(store, 'gfs', NOW);
  expect(report).toMatchObject({ cleanupBlocked: 'latest manifest missing', builds: { unreferenced: { objects: 1, parts: { 'map-data': 3 } }, cleanupEligible: { objects: 0 } } });
  expect(storageSummary(report)).toContain('| Unreferenced builds: map-data |  | 0.00 |');
});
