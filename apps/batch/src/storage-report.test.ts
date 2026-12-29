import { expect, it } from 'vitest';
import { MemoryStorage } from '~tests/memory-storage.js';
import { retainedIndexedCopies } from './indexed-copy-retention.js';
import type { ObjectStorage } from './storage.js';
import { storageReport, storageSummary } from './storage-report.js';

const id = (day: number, n: number) => `202612${String(day).padStart(2, '0')}T000000Z-00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const OLD = id(1, 1), PREVIOUS = id(5, 2), LATEST = id(6, 3), STALLED = id(4, 4);
const NOW = Date.parse('2026-12-06T12:00:00Z');

class Store extends MemoryStorage {
  modified = new Map<string, Date>();
  override async list(prefix: string) {
    return (await super.list(prefix)).map(object => ({ ...object, lastModified: this.modified.get(object.key) ?? new Date(NOW) }));
  }
}

it('measures builds by part and both sweeps without deleting', async () => {
  const store = new Store(), bytes = (n: number) => new Uint8Array(n);
  const entry = (buildId: string) => ({ buildId, manifestKey: `builds/gfs/${buildId}/manifest.json`, cycle: '2026-12-06T00:00:00.000Z', expiresAt: '2026-12-08T00:00:00.000Z' });
  store.set('catalog/gfs/latest.json', new TextEncoder().encode(JSON.stringify({ version: 1, model: 'gfs', latestBuildId: LATEST, retained: [entry(LATEST), entry(PREVIOUS)] })));
  for (const [key, size] of [
    [`builds/gfs/${LATEST}/manifest.json`, 10], [`builds/gfs/${LATEST}/map-data/f1/fine-0.bin`, 100], [`builds/gfs/${LATEST}/usable-lift-msl/f001.pmtiles`, 50],
    [`builds/gfs/${PREVIOUS}/manifest.json`, 1], [`builds/gfs/${PREVIOUS}/surfaces/native/samples/g0-b0.bin`, 30],
    [`builds/gfs/${PREVIOUS}/surfaces/native/samples/src-g0-b0.bin`, 20], [`builds/gfs/${PREVIOUS}/surfaces/native/profiles/g0-b0.bin`, 8], [`builds/gfs/${OLD}/manifest.json`, 5], [`builds/gfs/${OLD}/map-data/f1.json`, 7],
    [`series/v1/gfs/${LATEST}/index.json`, 2], [`series/v1/gfs/${LATEST}/fine/0.bin`, 40], [`series/v1/gfs/${PREVIOUS}/index.json`, 2],
    [`history/v1/gfs/${PREVIOUS}.bin`, 6], [`history/v1/gfs/${PREVIOUS}.json.gz`, 3],
    [`series/v1/gfs/${OLD}/index.json`, 2], [`series/v1/gfs/${OLD}/fine/0.bin`, 40], [`series/v1/gfs/${STALLED}/fine/0.bin`, 9]
  ] as const) store.set(key, bytes(size));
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
    removable: { builds: 2, objects: 3, bytes: 51, unindexed: 1 },
    unknownSizes: 0
  });
  expect(report.history).toEqual({ objects: 2, bytes: 9, runs: 1, unknownSizes: 0 });
  const summary = storageSummary(report);
  expect(summary).toContain('| Launch history (1 runs kept) | 2 | 0.00 |');
  expect(summary).toContain(`| Series copy kept (${LATEST}) | 2 | 0.00 |`);
  expect(summary).toContain(`| Series copy kept (${PREVIOUS}) | 1 | 0.00 |`);
});

it('keeps an unreferenced build younger than the bucket lock', async () => {
  const store = new Store();
  store.set('catalog/gfs/latest.json', new TextEncoder().encode(JSON.stringify({ version: 1, model: 'gfs', latestBuildId: LATEST,
    retained: [{ buildId: LATEST, manifestKey: `builds/gfs/${LATEST}/manifest.json`, cycle: '2026-12-06T00:00:00.000Z', expiresAt: '2026-12-08T00:00:00.000Z' }] })));
  store.set(`builds/gfs/${STALLED}/manifest.json`, new Uint8Array(3));
  expect((await storageReport(store, 'gfs', NOW)).builds.cleanupEligible).toEqual({ objects: 0, bytes: 0 });
});

it('counts what cleanup counts: a pointer row without its manifest is unreferenced; no pointer, no deletes', async () => {
  const store = new Store();
  store.set(`builds/gfs/${OLD}/manifest.json`, new Uint8Array(4));
  store.set(`series/v1/gfs/${OLD}/index.json`, new Uint8Array(2));
  store.set(`series/v1/gfs/${STALLED}/fine/0.bin`, new Uint8Array(9));
  store.set(`launches/v1/gfs/${OLD}.bin`, new Uint8Array(5));
  store.set(`xc/v1/gfs/${OLD}.bin`, new Uint8Array(6));
  store.set(`route-weather/v1/gfs/${STALLED}/0.bin`, new Uint8Array(7));
  store.modified.set(`builds/gfs/${OLD}/manifest.json`, new Date('2026-12-01T01:00:00Z'));
  const none = await storageReport(store, 'gfs', NOW);
  expect(none).toMatchObject({
    latestBuildId: null, cleanupBlocked: 'no pointer', builds: { cleanupEligible: { objects: 0 } },
    series: { kept: [], removable: { builds: 0, objects: 0, bytes: 0, unindexed: 0 }, unreferenced: { builds: 2, objects: 2, bytes: 11, unindexed: 1 }, unknownSizes: 0 },
    launches: { objects: 1, bytes: 5 },
    xc: { objects: 1, bytes: 6 },
    routeWeather: { objects: 1, bytes: 7 }
  });
  expect(storageSummary(none)).toContain('| Launch files | 1 | 0.00 |');
  expect(storageSummary(none)).toContain('| XC files | 1 | 0.00 |');
  expect(storageSummary(none)).toContain('Cleanup deletes nothing: no pointer.');
  expect(storageSummary(none)).toContain('| Unreferenced series copies (2 copies, 1 unfinished) | 2 | 0.00 |');
  expect(storageSummary(none)).toContain('| Route weather | 1 | 0.00 |');
  store.set('catalog/gfs/latest.json', new TextEncoder().encode(JSON.stringify({ version: 1, model: 'gfs', latestBuildId: LATEST, retained: [LATEST, OLD].map(buildId =>
    ({ buildId, manifestKey: `builds/gfs/${buildId}/manifest.json`, cycle: '2026-12-01T00:00:00.000Z', expiresAt: buildId === OLD ? '2026-12-03T00:00:00.000Z' : '2026-12-08T00:00:00.000Z' })) })));
  store.set(`builds/gfs/${LATEST}/manifest.json`, new Uint8Array(2));
  // OLD's row has expired, so cleanup drops it and deletes the build.
  expect((await storageReport(store, 'gfs', NOW)).builds).toMatchObject({ retained: { objects: 1 }, cleanupEligible: { objects: 1, bytes: 4 } });
});

it('deletes nothing when cleanup would refuse: the latest manifest is missing', async () => {
  const store = new Store();
  store.set('catalog/gfs/latest.json', new TextEncoder().encode(JSON.stringify({ version: 1, model: 'gfs', latestBuildId: LATEST,
    retained: [{ buildId: LATEST, manifestKey: `builds/gfs/${LATEST}/manifest.json`, cycle: '2026-12-06T00:00:00.000Z', expiresAt: '2026-12-08T00:00:00.000Z' }] })));
  store.set(`builds/gfs/${OLD}/map-data/f1.json`, new Uint8Array(3));
  store.modified.set(`builds/gfs/${OLD}/map-data/f1.json`, new Date('2026-12-01T01:00:00Z'));
  const report = await storageReport(store, 'gfs', NOW);
  expect(report).toMatchObject({ cleanupBlocked: 'latest manifest missing', builds: { unreferenced: { objects: 1, parts: { 'map-data': 3 } }, cleanupEligible: { objects: 0 } } });
  expect(storageSummary(report)).toContain('| Unreferenced builds: map-data |  | 0.00 |');
});

it('streams builds via listBuilds, classifies control/provenance/stray files, tracks unknown sizes and unfinished kept copies', async () => {
  let listBuildsCalls = 0;
  const store = new Store(), bytes = (n: number) => new Uint8Array(n);
  const listWithUnknown: ObjectStorage['list'] = async prefix => (await store.list(prefix))
    .map(object => object.key.endsWith('unknown.bin') ? { key: object.key, lastModified: object.lastModified } : object);
  const batched: ObjectStorage = {
    get: store.get.bind(store), head: store.head.bind(store), put: store.put.bind(store), delete: store.delete.bind(store),
    list: listWithUnknown,
    async *listBuilds(prefix: string) {
      listBuildsCalls++;
      const byId = new Map<string, Awaited<ReturnType<ObjectStorage['list']>>>();
      for (const object of await listWithUnknown(prefix)) {
        const id = object.key.slice(prefix.length).split('/')[0]!;
        const group = byId.get(id) ?? []; group.push(object); byId.set(id, group);
      }
      for (const group of byId.values()) yield group;
    }
  };
  store.set('catalog/gfs/latest.json', new TextEncoder().encode(JSON.stringify({ version: 1, model: 'gfs', latestBuildId: LATEST,
    retained: [{ buildId: LATEST, manifestKey: `builds/gfs/${LATEST}/manifest.json`, cycle: '2026-12-06T00:00:00.000Z', expiresAt: '2026-12-08T00:00:00.000Z' }] })));
  for (const [key, size] of [
    [`builds/gfs/${LATEST}/manifest.json`, 10], [`builds/gfs/${LATEST}/_control/plan.json`, 4], [`builds/gfs/${LATEST}/provenance/f001.json`, 6],
    [`builds/gfs/${OLD}/unknown.bin`, 5], ['builds/gfs/stray.txt', 3], ['builds/gfs/not-a-build/file.json', 8],
    [`series/v1/gfs/${LATEST}/fine/index.json`, 2], [`series/v1/gfs/${LATEST}/fine/unknown.bin`, 7]
  ] as const) store.set(key, bytes(size));
  for (const key of store.objects.keys()) if (key.startsWith(`builds/gfs/${OLD}/`) || key.includes('stray') || key.includes('not-a-build')) store.modified.set(key, new Date('2026-12-01T01:00:00Z'));

  const report = await storageReport(batched, 'gfs', NOW);
  expect(listBuildsCalls).toBe(1);
  expect(report.builds).toEqual({
    retained: { objects: 3, bytes: 20, parts: { root: 10, _control: 4, provenance: 6 } },
    unreferenced: { objects: 3, bytes: 11, parts: { root: 11 } },
    cleanupEligible: { objects: 1, bytes: 0 },
    unknownSizes: 1
  });
  // A nested fine/index.json does not count as the copy's top-level index.json.
  expect(report.series).toEqual({
    kept: [{ buildId: LATEST, objects: 2, bytes: 2, indexed: false }],
    removable: { builds: 0, objects: 0, bytes: 0, unindexed: 0 },
    unknownSizes: 1
  });
  const summary = storageSummary(report);
  expect(summary).toContain('2 objects listed without a size count as 0 B.');
  expect(summary).toContain(`| Series copy kept (${LATEST}, unfinished) | 2 | 0.00 |`);
});

it('reports an empty bucket cleanly with no unreferenced series bucket', async () => {
  const report = await storageReport(new Store(), 'gfs', NOW);
  expect(report).toEqual({
    model: 'gfs', observedAt: new Date(NOW).toISOString(), latestBuildId: null, cleanupBlocked: 'no pointer',
    builds: { retained: { objects: 0, bytes: 0, parts: {} }, unreferenced: { objects: 0, bytes: 0, parts: {} }, cleanupEligible: { objects: 0, bytes: 0 }, unknownSizes: 0 },
    series: { kept: [], removable: { builds: 0, objects: 0, bytes: 0, unindexed: 0 }, unknownSizes: 0 },
    launches: { objects: 0, bytes: 0, unknownSizes: 0 },
    history: { objects: 0, bytes: 0, runs: 0, unknownSizes: 0 },
    xc: { objects: 0, bytes: 0, unknownSizes: 0 },
    routeWeather: { objects: 0, bytes: 0, unknownSizes: 0 }
  });
  expect(storageSummary(report)).not.toContain('Unreferenced series copies');
});

it('counts unfinished regional weather without including other models', async () => {
  const store = new Store();
  store.set(`route-weather/v1/icon-ch1/${STALLED}/0.bin`, new Uint8Array(7));
  store.set(`route-weather/v1/gfs/${LATEST}/0.bin`, new Uint8Array(9));
  expect((await storageReport(store, 'icon-ch1', NOW)).routeWeather).toEqual({ objects: 1, bytes: 7, unknownSizes: 0 });
});

it('matches retainedIndexedCopies parity when latestBuildId is rolled back to an older retained build', async () => {
  const store = new Store(), bytes = (n: number) => new Uint8Array(n);
  const entry = (buildId: string) => ({ buildId, manifestKey: `builds/gfs/${buildId}/manifest.json`, cycle: '2026-12-06T00:00:00.000Z', expiresAt: '2026-12-08T00:00:00.000Z' });
  const pointer = { version: 1 as const, model: 'gfs' as const, latestBuildId: OLD, retained: [LATEST, PREVIOUS, OLD].map(entry) };
  store.set('catalog/gfs/latest.json', new TextEncoder().encode(JSON.stringify(pointer)));
  for (const [key, size] of [
    [`history/v1/gfs/${PREVIOUS}.bin`, 6], [`history/v1/gfs/${PREVIOUS}.json.gz`, 3],
    [`series/v1/gfs/${OLD}/index.json`, 2], [`series/v1/gfs/${OLD}/fine/0.bin`, 10],
    [`series/v1/gfs/${LATEST}/index.json`, 2],
    [`series/v1/gfs/${PREVIOUS}/index.json`, 2], [`series/v1/gfs/${STALLED}/fine/index.json`, 5]
  ] as const) store.set(key, bytes(size));

  const report = await storageReport(store, 'gfs', NOW);
  const expectedKept = retainedIndexedCopies(pointer, pointer.latestBuildId);
  expect(new Set(report.series.kept.map(copy => copy.buildId))).toEqual(expectedKept);
  expect(expectedKept).toEqual(new Set([OLD, LATEST]));
  expect(report.series.removable).toEqual({ builds: 2, objects: 2, bytes: 7, unindexed: 1 });
});

it('counts only complete non-withdrawn launch-history pairs while still tallying every object, byte, and unknown size', async () => {
  const store = new Store(), bytes = (n: number) => new Uint8Array(n);
  const a = id(6, 10), b = id(6, 11), c = id(6, 12), d = id(6, 13);
  // Fixture 1: A complete pair, B .bin only, C complete + .withdrawn, D .json.gz only -> 1 kept run, 7 objects.
  for (const [key, size] of [
    [`history/v1/gfs/${a}.bin`, 10], [`history/v1/gfs/${a}.json.gz`, 4],
    [`history/v1/gfs/${b}.bin`, 9],
    [`history/v1/gfs/${c}.bin`, 8], [`history/v1/gfs/${c}.json.gz`, 3], [`history/v1/gfs/${c}.withdrawn`, 0],
    [`history/v1/gfs/${d}.json.gz`, 5]
  ] as const) store.set(key, bytes(size));
  const before = new Map(store.objects);
  const fixture1 = await storageReport(store, 'gfs', NOW);
  expect(store.objects).toEqual(before);
  expect(fixture1.history).toEqual({ objects: 7, bytes: 39, runs: 1, unknownSizes: 0 });
  expect(storageSummary(fixture1)).toContain('| Launch history (1 runs kept) | 7 | 0.00 |');

  // Complete run older than 30 days counts in all-time storage report; malformed keys/dates and unknown sizes tally objects/bytes only.
  const ancient = '20261001T000000Z-00000000-0000-0000-0000-000000000099';
  const badDate = '20260230T000000Z-00000000-0000-0000-0000-000000000088';
  for (const [key, size] of [
    [`history/v1/gfs/${ancient}.bin`, 11], [`history/v1/gfs/${ancient}.json.gz`, 2],
    [`history/v1/gfs/${badDate}.bin`, 6], [`history/v1/gfs/${badDate}.json.gz`, 7],
    ['history/v1/gfs/stray.txt', 1], ['history/v1/gfs/not-a-build.bin', 2], [`history/v1/gfs/${a}.bin.tmp`, 3]
  ] as const) store.set(key, bytes(size));
  const withUnknown: ObjectStorage = {
    get: store.get.bind(store), head: store.head.bind(store), put: store.put.bind(store), delete: store.delete.bind(store),
    list: async prefix => (await store.list(prefix)).map(object =>
      object.key === `history/v1/gfs/${ancient}.bin` || object.key === 'history/v1/gfs/stray.txt'
        ? { key: object.key, lastModified: object.lastModified } : object)
  };
  const report = await storageReport(withUnknown, 'gfs', NOW);
  expect(report.history).toEqual({ objects: 14, bytes: 59, runs: 2, unknownSizes: 2 });
  expect(storageSummary(report)).toContain('2 objects listed without a size count as 0 B.');
  expect(storageSummary(report)).toContain('| Launch history (2 runs kept) | 14 | 0.00 |');

  // A failed history listing rejects cleanly.
  const failing: ObjectStorage = {
    ...withUnknown,
    list: async prefix => {
      if (prefix === 'history/v1/gfs/') throw new Error('R2 list failed');
      return store.list(prefix);
    }
  };
  await expect(storageReport(failing, 'gfs', NOW)).rejects.toThrow('R2 list failed');
});
