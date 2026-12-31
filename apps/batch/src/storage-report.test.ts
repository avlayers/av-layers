import { expect, it } from 'vitest';
import type { StoredModelPointer } from '@av/contracts';
import { legacyRouteWeatherPrefixes, routeWeatherKey, routeWeatherPrefix } from '@av/contracts/route-weather';
import { seriesPrefix } from '@av/contracts/wind-series';
import { MemoryStorage } from '~tests/memory-storage.js';
import { pruneRouteWeather } from '../../../scripts/route-weather.js';
import { retainedIndexedCopies } from './indexed-copy-retention.js';
import type { ObjectStorage } from './storage.js';
import { storageReport, storageSummary } from './storage-report.js';
import { writeWindSeries } from './wind-series.js';

const id = (day: number, n: number) => `202612${String(day).padStart(2, '0')}T000000Z-00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const OLD = id(1, 1), PREVIOUS = id(5, 2), LATEST = id(6, 3), STALLED = id(4, 4), OLD_RETAINED = id(3, 5);
const NOW = Date.parse('2026-12-06T12:00:00Z');
const bytes = (n: number) => new Uint8Array(n);
const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const entry = (buildId: string, withMapData = false) => ({
  buildId,
  manifestKey: `builds/gfs/${buildId}/manifest.json`,
  cycle: '2026-12-06T00:00:00.000Z',
  expiresAt: '2026-12-08T00:00:00.000Z',
  ...(withMapData ? { mapData: { sha256: 'a'.repeat(64), bytes: 10 } } : {})
});

class Store extends MemoryStorage {
  modified = new Map<string, Date>();
  heads: string[] = [];
  lists: string[] = [];
  puts: string[] = [];
  deletes: string[][] = [];
  onList?: (prefix: string) => void;
  override async head(key: string) {
    this.heads.push(key);
    return super.head(key);
  }
  override async put(
    key: string,
    body: Uint8Array,
    condition: { ifMatch?: string; ifNoneMatch?: '*' },
    contentType?: string,
    contentMd5?: string,
    metadata?: Record<string, string>
  ) {
    this.puts.push(key);
    return super.put(key, body, condition, contentType, contentMd5, metadata);
  }
  override async list(prefix: string) {
    this.lists.push(prefix);
    this.onList?.(prefix);
    return (await super.list(prefix)).map(object => ({ ...object, lastModified: this.modified.get(object.key) ?? new Date(NOW) }));
  }
  override async delete(keys: string[]) {
    this.deletes.push([...keys]);
    return super.delete(keys);
  }
  clone(): Store {
    const copy = new Store();
    for (const [key, value] of this.objects) {
      copy.objects.set(key, {
        ...value,
        bytes: value.bytes.slice(),
        ...(value.metadata ? { metadata: { ...value.metadata } } : {})
      });
    }
    for (const [key, date] of this.modified) copy.modified.set(key, new Date(date.getTime()));
    return copy;
  }
}

it('measures builds by part and classifies both series and routeWeather copies without writing', async () => {
  const store = new Store();
  store.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: LATEST, retained: [entry(LATEST), entry(PREVIOUS)] }));
  for (const [key, size] of [
    [`builds/gfs/${LATEST}/manifest.json`, 10], [`builds/gfs/${LATEST}/map-data/f1/fine-0.bin`, 100],
    [`builds/gfs/${PREVIOUS}/manifest.json`, 1], [`builds/gfs/${PREVIOUS}/surfaces/native/samples/g0-b0.bin`, 30],
    [`builds/gfs/${PREVIOUS}/surfaces/native/samples/src-g0-b0.bin`, 20], [`builds/gfs/${PREVIOUS}/surfaces/native/profiles/g0-b0.bin`, 8],
    [`builds/gfs/${OLD}/manifest.json`, 5], [`builds/gfs/${OLD}/map-data/f1.json`, 7],
    [`series/v1/gfs/${LATEST}/index.json`, 2], [`series/v1/gfs/${LATEST}/fine/0.bin`, 40], [`series/v1/gfs/${PREVIOUS}/index.json`, 2],
    [`series/v1/gfs/${OLD}/index.json`, 2], [`series/v1/gfs/${OLD}/fine/0.bin`, 40], [`series/v1/gfs/${STALLED}/fine/0.bin`, 9],
    [`series/v1/icon-eu/${OLD}/index.json`, 13],
    [`history/v1/gfs/${PREVIOUS}.bin`, 6], [`history/v1/gfs/${PREVIOUS}.json.gz`, 3],
    [`route-weather/v1/gfs/${LATEST}/index.bin`, 3], [`route-weather/v1/gfs/${LATEST}/0.bin`, 50],
    [`route-weather/v1/gfs/${PREVIOUS}/index.bin`, 3],
    [`route-weather/v1/gfs/${OLD}/index.bin`, 3], [`route-weather/v1/gfs/${OLD}/0.bin`, 30], [`route-weather/v1/gfs/${OLD}/nested/index.bin`, 4],
    [`route-weather/v1/gfs/${STALLED}/0.bin`, 11], [`route-weather/v1/gfs/${STALLED}/nested/index.bin`, 5],
    [`route-weather/v1/icon-eu/${OLD}/index.bin`, 17]
  ] as const) store.set(key, bytes(size));
  for (const key of store.objects.keys()) if (key.includes(OLD)) store.modified.set(key, new Date('2026-12-01T01:00:00Z'));
  const before = new Map(store.objects);

  const report = await storageReport(store, 'gfs', NOW);
  expect(store.objects).toEqual(before);
  expect(store.puts).toEqual([]);
  expect(store.deletes).toEqual([]);
  expect(store.gets).toEqual(['catalog/gfs/latest.json', 'catalog/gfs/latest.json']);
  expect(store.heads).toEqual([`builds/gfs/${LATEST}/manifest.json`, `builds/gfs/${PREVIOUS}/manifest.json`]);
  expect(store.lists).toEqual(['builds/gfs/', 'series/v1/gfs/', 'route-weather/v4/gfs/', 'route-weather/v3/gfs/', 'route-weather/v2/gfs/', 'route-weather/v1/gfs/', 'history/v1/gfs/', 'launches/v1/gfs/', 'xc/v1/gfs/']);
  expect(report.latestBuildId).toBe(LATEST);
  expect(report.projectionLatestBuildId).toBe(LATEST);
  expect(report.builds).toEqual({
    retained: { objects: 6, bytes: 169, parts: { root: 11, 'map-data': 100, samples: 30, inputs: 20, profiles: 8 } },
    unreferenced: { objects: 2, bytes: 12, parts: { root: 5, 'map-data': 7 } },
    cleanupEligible: { objects: 2, bytes: 12 }, unknownSizes: 0
  });
  // Both formats keep latest and the newest other retained build; obsolete and stalled copies are removable.
  expect(report.series).toEqual({
    objects: 6, bytes: 95,
    kept: [{ buildId: LATEST, objects: 2, bytes: 42, indexed: true }, { buildId: PREVIOUS, objects: 1, bytes: 2, indexed: true }],
    removable: { builds: 2, objects: 3, bytes: 51, unindexed: 1 },
    unknownSizes: 0
  });
  expect(report.routeWeather).toEqual({
    objects: 8, bytes: 109,
    kept: [{ buildId: LATEST, objects: 2, bytes: 53, indexed: true }, { buildId: PREVIOUS, objects: 1, bytes: 3, indexed: true }],
    removable: { builds: 2, objects: 5, bytes: 53, unindexed: 1 },
    unknownSizes: 0
  });
  expect(report.history).toEqual({ objects: 2, bytes: 9, runs: 1, unknownSizes: 0 });
  const summary = storageSummary(report);
  expect(summary).toContain(`Initial latest: ${LATEST}. Copy cleanup projection assumes a stable pointer: sampled ${LATEST}. Index presence checks the top-level key and cannot prove integrity.`);
  expect(summary).toContain('| Launch history (1 runs kept) | 2 | 0.00 |');
  expect(summary).toContain(`| Series copy kept (${LATEST}) | 2 | 0.00 |`);
  expect(summary).toContain(`| Series copy kept (${PREVIOUS}) | 1 | 0.00 |`);
  expect(summary).toContain('| Series run would delete (2 copies, 1 unfinished) | 3 | 0.00 |');
  expect(summary).toContain('| Series copies | 6 | 0.00 |');
  expect(summary).toContain(`| Route weather copy kept (${LATEST}) | 2 | 0.00 |`);
  expect(summary).toContain(`| Route weather copy kept (${PREVIOUS}) | 1 | 0.00 |`);
  expect(summary).toContain('| Route weather cleanup would delete (2 copies, 1 unfinished) | 5 | 0.00 |');
  expect(summary).toContain('| Route weather | 8 | 0.00 |');
});

it('keeps an unreferenced build younger than the bucket lock', async () => {
  const store = new Store();
  store.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: LATEST, retained: [entry(LATEST)] }));
  store.set(`builds/gfs/${STALLED}/manifest.json`, bytes(3));
  expect((await storageReport(store, 'gfs', NOW)).builds.cleanupEligible).toEqual({ objects: 0, bytes: 0 });
});

it('counts what cleanup counts: a pointer row without its manifest is unreferenced; no pointer, no deletes', async () => {
  const store = new Store();
  store.set(`builds/gfs/${OLD}/manifest.json`, bytes(4));
  store.set(`series/v1/gfs/${OLD}/index.json`, bytes(2));
  store.set(`series/v1/gfs/${STALLED}/fine/0.bin`, bytes(9));
  store.set(`launches/v1/gfs/${OLD}.bin`, bytes(5));
  store.set(`xc/v1/gfs/${OLD}.bin`, bytes(6));
  store.set(`route-weather/v1/gfs/${OLD}/index.bin`, bytes(3));
  store.set(`route-weather/v1/gfs/${OLD}/0.bin`, bytes(4));
  store.set(`route-weather/v1/gfs/${STALLED}/0.bin`, bytes(7));
  store.modified.set(`builds/gfs/${OLD}/manifest.json`, new Date('2026-12-01T01:00:00Z'));
  const none = await storageReport(store, 'gfs', NOW);
  expect(store.gets).toEqual(['catalog/gfs/latest.json', 'catalog/gfs/latest.json']);
  expect(store.heads).toEqual([]);
  expect(store.lists).toEqual(['builds/gfs/', 'series/v1/gfs/', 'route-weather/v4/gfs/', 'route-weather/v3/gfs/', 'route-weather/v2/gfs/', 'route-weather/v1/gfs/', 'history/v1/gfs/', 'launches/v1/gfs/', 'xc/v1/gfs/']);
  expect(store.puts).toEqual([]);
  expect(store.deletes).toEqual([]);
  expect(none).toMatchObject({
    latestBuildId: null, projectionLatestBuildId: null, cleanupBlocked: 'no pointer', builds: { cleanupEligible: { objects: 0 } },
    series: { objects: 2, bytes: 11, kept: [], removable: { builds: 0, objects: 0, bytes: 0, unindexed: 0 }, unreferenced: { builds: 2, objects: 2, bytes: 11, unindexed: 1 }, unknownSizes: 0 },
    launches: { objects: 1, bytes: 5 },
    xc: { objects: 1, bytes: 6 },
    routeWeather: { objects: 3, bytes: 14, kept: [], removable: { builds: 0, objects: 0, bytes: 0, unindexed: 0 }, unreferenced: { builds: 2, objects: 3, bytes: 14, unindexed: 1 }, unknownSizes: 0 }
  });
  const summary = storageSummary(none);
  expect(summary).toContain('Initial latest: none. Copy cleanup projection assumes a stable pointer: sampled no pointer and deletes nothing. Index presence checks the top-level key and cannot prove integrity.');
  expect(summary).toContain('| Launch files | 1 | 0.00 |');
  expect(summary).toContain('| XC files | 1 | 0.00 |');
  expect(summary).toContain('Cleanup deletes nothing: no pointer.');
  expect(summary).toContain('| Unreferenced series copies (2 copies, 1 unfinished) | 2 | 0.00 |');
  expect(summary).toContain('| Series run would delete (0 copies, 0 unfinished) | 0 | 0.00 |');
  expect(summary).toContain('| Series copies | 2 | 0.00 |');
  expect(summary).toContain('| Unreferenced route weather copies (2 copies, 1 unfinished) | 3 | 0.00 |');
  expect(summary).toContain('| Route weather cleanup would delete (0 copies, 0 unfinished) | 0 | 0.00 |');
  expect(summary).toContain('| Route weather | 3 | 0.00 |');
  store.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: LATEST, retained: [LATEST, OLD].map(buildId =>
    ({ buildId, manifestKey: `builds/gfs/${buildId}/manifest.json`, cycle: '2026-12-01T00:00:00.000Z', expiresAt: buildId === OLD ? '2026-12-03T00:00:00.000Z' : '2026-12-08T00:00:00.000Z' })) }));
  store.set(`builds/gfs/${LATEST}/manifest.json`, bytes(2));
  // OLD's row has expired, so cleanup drops it and deletes the build.
  expect((await storageReport(store, 'gfs', NOW)).builds).toMatchObject({ retained: { objects: 1 }, cleanupEligible: { objects: 1, bytes: 4 } });
});

it('deletes nothing when cleanup would refuse: the latest manifest is missing', async () => {
  const store = new Store();
  store.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: LATEST, retained: [entry(LATEST)] }));
  store.set(`builds/gfs/${OLD}/map-data/f1.json`, bytes(3));
  store.modified.set(`builds/gfs/${OLD}/map-data/f1.json`, new Date('2026-12-01T01:00:00Z'));
  const report = await storageReport(store, 'gfs', NOW);
  expect(report).toMatchObject({ cleanupBlocked: 'latest manifest missing', builds: { unreferenced: { objects: 1, parts: { 'map-data': 3 } }, cleanupEligible: { objects: 0 } } });
  expect(storageSummary(report)).toContain('| Unreferenced builds: map-data |  | 0.00 |');
});

it('streams builds via listBuilds, classifies control/provenance/stray files, ignores nested/cross-format indexes, and tracks unknown sizes for both formats', async () => {
  let listBuildsCalls = 0;
  const store = new Store();
  const listWithUnknown: ObjectStorage['list'] = async prefix => (await store.list(prefix))
    .map(object => object.key.endsWith('unknown.bin') ? { key: object.key, lastModified: object.lastModified } : object);
  const batched: ObjectStorage = {
    get: store.get.bind(store), head: store.head.bind(store), put: store.put.bind(store), delete: store.delete.bind(store),
    list: listWithUnknown,
    async *listBuilds(prefix: string) {
      listBuildsCalls++;
      const byId = new Map<string, Awaited<ReturnType<ObjectStorage['list']>>>();
      for (const object of await listWithUnknown(prefix)) {
        const idSegment = object.key.slice(prefix.length).split('/')[0]!;
        const group = byId.get(idSegment) ?? []; group.push(object); byId.set(idSegment, group);
      }
      for (const group of byId.values()) yield group;
    }
  };
  store.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: LATEST, retained: [entry(LATEST)] }));
  for (const [key, size] of [
    [`builds/gfs/${LATEST}/manifest.json`, 10], [`builds/gfs/${LATEST}/_control/plan.json`, 4], [`builds/gfs/${LATEST}/provenance/f001.json`, 6],
    [`builds/gfs/${OLD}/unknown.bin`, 5], ['builds/gfs/stray.txt', 3], ['builds/gfs/not-a-build/file.json', 8],
    [`series/v1/gfs/${LATEST}/fine/index.json`, 2], [`series/v1/gfs/${LATEST}/index.bin`, 4], [`series/v1/gfs/${LATEST}/fine/unknown.bin`, 7],
    [`route-weather/v1/gfs/${LATEST}/nested/index.bin`, 3], [`route-weather/v1/gfs/${LATEST}/index.json`, 5], [`route-weather/v1/gfs/${LATEST}/unknown.bin`, 9],
    [`route-weather/v1/gfs/${STALLED}/unknown.bin`, 11]
  ] as const) store.set(key, bytes(size));
  for (const key of store.objects.keys()) if (key.startsWith(`builds/gfs/${OLD}/`) || key.includes('stray') || key.includes('not-a-build')) store.modified.set(key, new Date('2026-12-01T01:00:00Z'));

  const report = await storageReport(batched, 'gfs', NOW);
  expect(listBuildsCalls).toBe(1);
  expect(store.gets).toEqual(['catalog/gfs/latest.json', 'catalog/gfs/latest.json']);
  expect(store.heads).toEqual([`builds/gfs/${LATEST}/manifest.json`]);
  expect(store.lists).toEqual(['builds/gfs/', 'series/v1/gfs/', 'route-weather/v4/gfs/', 'route-weather/v3/gfs/', 'route-weather/v2/gfs/', 'route-weather/v1/gfs/', 'history/v1/gfs/', 'launches/v1/gfs/', 'xc/v1/gfs/']);
  expect(store.puts).toEqual([]);
  expect(store.deletes).toEqual([]);
  expect(report.builds).toEqual({
    retained: { objects: 3, bytes: 20, parts: { root: 10, _control: 4, provenance: 6 } },
    unreferenced: { objects: 3, bytes: 11, parts: { root: 11 } },
    cleanupEligible: { objects: 1, bytes: 0 },
    unknownSizes: 1
  });
  // Nested or wrong-format index filenames do not count as a copy's top-level index.
  expect(report.series).toEqual({
    objects: 3, bytes: 6,
    kept: [{ buildId: LATEST, objects: 3, bytes: 6, indexed: false }],
    removable: { builds: 0, objects: 0, bytes: 0, unindexed: 0 },
    unknownSizes: 1
  });
  expect(report.routeWeather).toEqual({
    objects: 4, bytes: 8,
    kept: [{ buildId: LATEST, objects: 3, bytes: 8, indexed: false }],
    removable: { builds: 1, objects: 1, bytes: 0, unindexed: 1 },
    unknownSizes: 2
  });
  const summary = storageSummary(report);
  expect(summary).toContain('4 objects listed without a size count as 0 B.');
  expect(summary).toContain(`| Series copy kept (${LATEST}, unfinished) | 3 | 0.00 |`);
  expect(summary).toContain(`| Route weather copy kept (${LATEST}, unfinished) | 3 | 0.00 |`);
  expect(summary).toContain('| Route weather cleanup would delete (1 copies, 1 unfinished) | 1 | 0.00 |');
  expect(summary).toContain('| Route weather | 4 | 0.00 |');
});

it('reports an empty bucket cleanly with no unreferenced copy buckets', async () => {
  const report = await storageReport(new Store(), 'gfs', NOW);
  expect(report).toEqual({
    model: 'gfs', observedAt: new Date(NOW).toISOString(), latestBuildId: null, projectionLatestBuildId: null, cleanupBlocked: 'no pointer',
    builds: { retained: { objects: 0, bytes: 0, parts: {} }, unreferenced: { objects: 0, bytes: 0, parts: {} }, cleanupEligible: { objects: 0, bytes: 0 }, unknownSizes: 0 },
    series: { objects: 0, bytes: 0, kept: [], removable: { builds: 0, objects: 0, bytes: 0, unindexed: 0 }, unknownSizes: 0 },
    launches: { objects: 0, bytes: 0, unknownSizes: 0 },
    history: { objects: 0, bytes: 0, runs: 0, unknownSizes: 0 },
    xc: { objects: 0, bytes: 0, unknownSizes: 0 },
    routeWeather: { objects: 0, bytes: 0, kept: [], removable: { builds: 0, objects: 0, bytes: 0, unindexed: 0 }, unknownSizes: 0 }
  });
  const summary = storageSummary(report);
  expect(summary).not.toContain('Unreferenced series copies');
  expect(summary).not.toContain('Unreferenced route weather copies');
});

it('counts unfinished regional weather across v3 and draining v2/v1 without including other models', async () => {
  const store = new Store();
  store.set(`${routeWeatherPrefix('icon-ch1', LATEST)}/0.bin`, bytes(3));
  store.set(`route-weather/v2/icon-ch1/${STALLED}/0.bin`, bytes(7));
  store.set(`route-weather/v1/icon-ch1/${OLD}/0.bin`, bytes(5));
  store.set(`${routeWeatherPrefix('gfs', LATEST)}/0.bin`, bytes(13));
  store.set(`route-weather/v2/gfs/${LATEST}/0.bin`, bytes(9));
  store.set(`route-weather/v1/gfs/${OLD}/0.bin`, bytes(11));
  expect((await storageReport(store, 'icon-ch1', NOW)).routeWeather).toEqual({
    objects: 3, bytes: 15,
    kept: [],
    removable: { builds: 0, objects: 0, bytes: 0, unindexed: 0 },
    unreferenced: { builds: 3, objects: 3, bytes: 15, unindexed: 3 },
    unknownSizes: 0
  });
});

it('distinguishes initial latestBuildId from projectionLatestBuildId when the pointer changes or disappears during builds listing', async () => {
  // Case 1: latest advances PREVIOUS -> LATEST while builds/ is listed.
  const changed = new Store();
  changed.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: PREVIOUS, retained: [entry(PREVIOUS), entry(OLD)] }));
  for (const [key, size] of [
    [`builds/gfs/${PREVIOUS}/manifest.json`, 4], [`builds/gfs/${OLD}/manifest.json`, 3],
    [`series/v1/gfs/${LATEST}/fine/0.bin`, 12], [`series/v1/gfs/${PREVIOUS}/index.json`, 2], [`series/v1/gfs/${OLD}/index.json`, 2], [`series/v1/gfs/${STALLED}/fine/0.bin`, 5],
    [`route-weather/v1/gfs/${LATEST}/0.bin`, 15], [`route-weather/v1/gfs/${PREVIOUS}/index.bin`, 3], [`route-weather/v1/gfs/${OLD}/index.bin`, 3], [`route-weather/v1/gfs/${STALLED}/0.bin`, 6]
  ] as const) changed.set(key, bytes(size));
  changed.onList = prefix => {
    if (prefix === 'builds/gfs/') {
      changed.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: LATEST, retained: [entry(LATEST), entry(PREVIOUS), entry(OLD)] }));
    }
  };
  const changedReport = await storageReport(changed, 'gfs', NOW);
  expect(changed.gets).toEqual(['catalog/gfs/latest.json', 'catalog/gfs/latest.json']);
  expect(changed.heads).toEqual([`builds/gfs/${PREVIOUS}/manifest.json`, `builds/gfs/${OLD}/manifest.json`]);
  expect(changed.lists).toEqual(['builds/gfs/', 'series/v1/gfs/', 'route-weather/v4/gfs/', 'route-weather/v3/gfs/', 'route-weather/v2/gfs/', 'route-weather/v1/gfs/', 'history/v1/gfs/', 'launches/v1/gfs/', 'xc/v1/gfs/']);
  expect(changed.puts).toEqual([]);
  expect(changed.deletes).toEqual([]);
  expect(changedReport.latestBuildId).toBe(PREVIOUS);
  expect(changedReport.projectionLatestBuildId).toBe(LATEST);
  expect(changedReport.series).toEqual({
    objects: 4, bytes: 21,
    kept: [{ buildId: LATEST, objects: 1, bytes: 12, indexed: false }, { buildId: PREVIOUS, objects: 1, bytes: 2, indexed: true }],
    removable: { builds: 2, objects: 2, bytes: 7, unindexed: 1 },
    unknownSizes: 0
  });
  expect(changedReport.routeWeather).toEqual({
    objects: 4, bytes: 27,
    kept: [{ buildId: LATEST, objects: 1, bytes: 15, indexed: false }, { buildId: PREVIOUS, objects: 1, bytes: 3, indexed: true }],
    removable: { builds: 2, objects: 2, bytes: 9, unindexed: 1 },
    unknownSizes: 0
  });
  const changedSummary = storageSummary(changedReport);
  expect(changedSummary).toContain(`Initial latest: ${PREVIOUS}. Copy cleanup projection assumes a stable pointer: sampled ${LATEST} (changed during listing). Index presence checks the top-level key and cannot prove integrity.`);
  expect(changedSummary).toContain(`| Series copy kept (${LATEST}, unfinished) | 1 | 0.00 |`);
  expect(changedSummary).toContain(`| Route weather copy kept (${LATEST}, unfinished) | 1 | 0.00 |`);

  // Case 2: pointer disappears while builds/ is listed -> builds uses initial pointer, copies report unreferenced and zero deletions.
  const lost = new Store();
  lost.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: LATEST, retained: [entry(LATEST), entry(PREVIOUS)] }));
  for (const [key, size] of [
    [`builds/gfs/${LATEST}/manifest.json`, 4], [`builds/gfs/${PREVIOUS}/manifest.json`, 3],
    [`series/v1/gfs/${LATEST}/index.json`, 2], [`series/v1/gfs/${STALLED}/fine/0.bin`, 5],
    [`route-weather/v1/gfs/${LATEST}/index.bin`, 3], [`route-weather/v1/gfs/${STALLED}/0.bin`, 6]
  ] as const) lost.set(key, bytes(size));
  lost.onList = prefix => {
    if (prefix === 'builds/gfs/') lost.objects.delete('catalog/gfs/latest.json');
  };
  const lostReport = await storageReport(lost, 'gfs', NOW);
  expect(lost.gets).toEqual(['catalog/gfs/latest.json', 'catalog/gfs/latest.json']);
  expect(lost.heads).toEqual([`builds/gfs/${LATEST}/manifest.json`, `builds/gfs/${PREVIOUS}/manifest.json`]);
  expect(lost.lists).toEqual(['builds/gfs/', 'series/v1/gfs/', 'route-weather/v4/gfs/', 'route-weather/v3/gfs/', 'route-weather/v2/gfs/', 'route-weather/v1/gfs/', 'history/v1/gfs/', 'launches/v1/gfs/', 'xc/v1/gfs/']);
  expect(lost.puts).toEqual([]);
  expect(lost.deletes).toEqual([]);
  expect(lostReport.latestBuildId).toBe(LATEST);
  expect(lostReport.projectionLatestBuildId).toBeNull();
  expect(lostReport.cleanupBlocked).toBeUndefined();
  expect(lostReport.series).toEqual({
    objects: 2, bytes: 7,
    kept: [],
    removable: { builds: 0, objects: 0, bytes: 0, unindexed: 0 },
    unreferenced: { builds: 2, objects: 2, bytes: 7, unindexed: 1 },
    unknownSizes: 0
  });
  expect(lostReport.routeWeather).toEqual({
    objects: 2, bytes: 9,
    kept: [],
    removable: { builds: 0, objects: 0, bytes: 0, unindexed: 0 },
    unreferenced: { builds: 2, objects: 2, bytes: 9, unindexed: 1 },
    unknownSizes: 0
  });
  const lostSummary = storageSummary(lostReport);
  expect(lostSummary).toContain(`Initial latest: ${LATEST}. Copy cleanup projection assumes a stable pointer: sampled no pointer (lost during listing) and deletes nothing. Index presence checks the top-level key and cannot prove integrity.`);
  expect(lostSummary).toContain('| Unreferenced series copies (2 copies, 1 unfinished) | 2 | 0.00 |');
  expect(lostSummary).toContain('| Unreferenced route weather copies (2 copies, 1 unfinished) | 2 | 0.00 |');

  // Case 3: pointer appears while builds/ is listed -> builds stays blocked, copies project against the new pointer.
  const appeared = new Store();
  for (const [key, size] of [
    [`series/v1/gfs/${LATEST}/index.json`, 2], [`series/v1/gfs/${OLD}/index.json`, 4],
    [`route-weather/v1/gfs/${LATEST}/index.bin`, 3], [`route-weather/v1/gfs/${OLD}/index.bin`, 5]
  ] as const) appeared.set(key, bytes(size));
  appeared.onList = prefix => {
    if (prefix === 'builds/gfs/') {
      appeared.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: LATEST, retained: [entry(LATEST)] }));
    }
  };
  const appearedReport = await storageReport(appeared, 'gfs', NOW);
  expect(appeared.gets).toEqual(['catalog/gfs/latest.json', 'catalog/gfs/latest.json']);
  expect(appeared.heads).toEqual([]);
  expect(appeared.lists).toEqual(['builds/gfs/', 'series/v1/gfs/', 'route-weather/v4/gfs/', 'route-weather/v3/gfs/', 'route-weather/v2/gfs/', 'route-weather/v1/gfs/', 'history/v1/gfs/', 'launches/v1/gfs/', 'xc/v1/gfs/']);
  expect(appeared.puts).toEqual([]);
  expect(appeared.deletes).toEqual([]);
  expect(appearedReport.latestBuildId).toBeNull();
  expect(appearedReport.projectionLatestBuildId).toBe(LATEST);
  expect(appearedReport.cleanupBlocked).toBe('no pointer');
  expect(appearedReport.series).toEqual({
    objects: 2, bytes: 6,
    kept: [{ buildId: LATEST, objects: 1, bytes: 2, indexed: true }],
    removable: { builds: 1, objects: 1, bytes: 4, unindexed: 0 },
    unknownSizes: 0
  });
  expect(appearedReport.routeWeather).toEqual({
    objects: 2, bytes: 8,
    kept: [{ buildId: LATEST, objects: 1, bytes: 3, indexed: true }],
    removable: { builds: 1, objects: 1, bytes: 5, unindexed: 0 },
    unknownSizes: 0
  });
  expect(storageSummary(appearedReport)).toContain(
    `Initial latest: none. Copy cleanup projection assumes a stable pointer: sampled ${LATEST} (changed during listing). Index presence checks the top-level key and cannot prove integrity.`
  );
});

it('matches retainedIndexedCopies parity for both formats when latestBuildId is rolled back to an older retained build', async () => {
  const store = new Store();
  const pointer: StoredModelPointer = { version: 1, model: 'gfs', latestBuildId: OLD, retained: [LATEST, PREVIOUS, OLD].map(buildId => entry(buildId)) };
  store.set('catalog/gfs/latest.json', json(pointer));
  for (const [key, size] of [
    [`history/v1/gfs/${PREVIOUS}.bin`, 6], [`history/v1/gfs/${PREVIOUS}.json.gz`, 3],
    [`series/v1/gfs/${OLD}/index.json`, 2], [`series/v1/gfs/${OLD}/fine/0.bin`, 10],
    [`series/v1/gfs/${LATEST}/index.json`, 2],
    [`series/v1/gfs/${PREVIOUS}/index.json`, 2], [`series/v1/gfs/${STALLED}/fine/index.json`, 5],
    [`route-weather/v1/gfs/${OLD}/index.bin`, 3], [`route-weather/v1/gfs/${OLD}/0.bin`, 12],
    [`route-weather/v1/gfs/${LATEST}/index.bin`, 3],
    [`route-weather/v1/gfs/${PREVIOUS}/index.bin`, 3], [`route-weather/v1/gfs/${STALLED}/nested/index.bin`, 7]
  ] as const) store.set(key, bytes(size));

  const report = await storageReport(store, 'gfs', NOW);
  const expectedKept = retainedIndexedCopies(pointer, pointer.latestBuildId);
  expect(expectedKept).toEqual(new Set([OLD, LATEST]));
  expect(new Set(report.series.kept.map(copy => copy.buildId))).toEqual(expectedKept);
  expect(report.series.removable).toEqual({ builds: 2, objects: 2, bytes: 7, unindexed: 1 });
  expect(new Set(report.routeWeather.kept.map(copy => copy.buildId))).toEqual(expectedKept);
  expect(report.routeWeather.removable).toEqual({ builds: 2, objects: 2, bytes: 10, unindexed: 1 });
});

it.each([
  { label: 'steady-state latest with indexed and unfinished copies', latest: LATEST, retained: [LATEST, PREVIOUS, OLD_RETAINED], indexLatest: true },
  { label: 'rolled-back latest with older retained build active', latest: OLD, retained: [LATEST, PREVIOUS, OLD], indexLatest: true },
  { label: 'unfinished latest copy without top-level index', latest: LATEST, retained: [LATEST, PREVIOUS, OLD_RETAINED], indexLatest: false }
] as const)('matches actual wind-series and route-weather cleanup on cloned storage: $label', async ({ latest, retained, indexLatest }) => {
  const base = new Store();
  const pointer: StoredModelPointer = {
    version: 1,
    model: 'gfs',
    latestBuildId: latest,
    retained: retained.map(buildId => entry(buildId, indexLatest && buildId === latest))
  };
  base.set('catalog/gfs/latest.json', json(pointer));

  const sRoot = seriesPrefix('gfs', '');
  const rRoot = routeWeatherPrefix('gfs', '');
  const seedBoth = (buildId: string, indexed: boolean, sizes: [number, number, number, number]) => {
    const sPrefix = seriesPrefix('gfs', buildId);
    const rPrefix = routeWeatherPrefix('gfs', buildId);
    if (indexed) {
      base.set(`${sPrefix}/index.json`, bytes(sizes[0]));
      base.set(routeWeatherKey(rPrefix), bytes(sizes[0]), { metadata: { sha256: 'b'.repeat(64) } });
    }
    base.set(`${sPrefix}/fine/0/0-0.bin`, bytes(sizes[1]));
    base.set(`${sPrefix}/fine/0/0-1.bin`, bytes(sizes[2]));
    base.set(`${sPrefix}/fine/index.json`, bytes(sizes[3]));
    base.set(routeWeatherKey(rPrefix, 0), bytes(sizes[1]));
    base.set(routeWeatherKey(rPrefix, 1), bytes(sizes[2]));
    base.set(`${rPrefix}/nested/index.bin`, bytes(sizes[3]));
  };
  seedBoth(LATEST, indexLatest, [11, 41, 13, 7]);
  seedBoth(PREVIOUS, true, [13, 43, 15, 8]);
  seedBoth(OLD_RETAINED, true, [17, 47, 17, 9]);
  seedBoth(OLD, true, [19, 53, 19, 10]);
  seedBoth(STALLED, false, [0, 23, 21, 6]);
  // Stray root-level index files (no build segment) and unrelated model copies.
  base.set(`${sRoot}index.json`, bytes(4));
  base.set(`${rRoot}index.bin`, bytes(5));
  base.set(`${seriesPrefix('icon-eu', OLD)}/index.json`, bytes(29));
  base.set(routeWeatherKey(routeWeatherPrefix('icon-eu', OLD)), bytes(31));

  const before = new Map(base.objects);
  const report = await storageReport(base, 'gfs', NOW);
  expect(base.objects).toEqual(before);
  expect(base.puts).toEqual([]);
  expect(base.deletes).toEqual([]);

  const summarizePrefix = (beforeStore: Store, afterStore: Store, root: string) => {
    const removedKeys: string[] = [];
    const survivingKeys: string[] = [];
    let removedBytes = 0, survivingBytes = 0;
    const removedBuilds = new Set<string>(), survivingBuilds = new Set<string>();
    for (const [key, obj] of beforeStore.objects) {
      if (!key.startsWith(root)) continue;
      const buildId = key.slice(root.length).split('/')[0]!;
      if (afterStore.objects.has(key)) {
        survivingKeys.push(key);
        survivingBytes += obj.bytes.length;
        survivingBuilds.add(buildId);
      } else {
        removedKeys.push(key);
        removedBytes += obj.bytes.length;
        removedBuilds.add(buildId);
      }
    }
    return { removedKeys, removedBytes, removedBuilds, survivingKeys, survivingBytes, survivingBuilds };
  };

  // Clone and run real writeWindSeries.
  const seriesClone = base.clone();
  const seriesOutcome = await writeWindSeries(seriesClone, 'gfs');
  const seriesActual = summarizePrefix(base, seriesClone, sRoot);
  expect(seriesOutcome.deleted).toBe(report.series.removable.objects);
  expect(seriesActual.removedKeys).toHaveLength(report.series.removable.objects);
  expect(seriesActual.removedBytes).toBe(report.series.removable.bytes);
  expect(seriesActual.removedBuilds.size).toBe(report.series.removable.builds);
  expect(seriesActual.survivingBuilds).toEqual(new Set(report.series.kept.map(copy => copy.buildId)));
  expect(seriesActual.survivingKeys).toHaveLength(report.series.kept.reduce((sum, copy) => sum + copy.objects, 0));
  expect(seriesActual.survivingBytes).toBe(report.series.kept.reduce((sum, copy) => sum + copy.bytes, 0));
  expect(seriesActual.survivingKeys.length + seriesActual.removedKeys.length).toBe(report.series.objects);
  expect(seriesClone.bytes(`${seriesPrefix('icon-eu', OLD)}/index.json`)).toBeDefined();
  expect(seriesClone.bytes(routeWeatherKey(routeWeatherPrefix('gfs', OLD)))).toBeDefined();

  // Clone and run real pruneRouteWeather.
  const routeClone = base.clone();
  const routeDeleted = await pruneRouteWeather(routeClone, pointer, pointer, pointer.latestBuildId);
  const routeActual = summarizePrefix(base, routeClone, rRoot);
  expect(routeDeleted).toBe(report.routeWeather.removable.objects);
  expect(routeActual.removedKeys).toHaveLength(report.routeWeather.removable.objects);
  expect(routeActual.removedBytes).toBe(report.routeWeather.removable.bytes);
  expect(routeActual.removedBuilds.size).toBe(report.routeWeather.removable.builds);
  expect(routeActual.survivingBuilds).toEqual(new Set(report.routeWeather.kept.map(copy => copy.buildId)));
  expect(routeActual.survivingKeys).toHaveLength(report.routeWeather.kept.reduce((sum, copy) => sum + copy.objects, 0));
  expect(routeActual.survivingBytes).toBe(report.routeWeather.kept.reduce((sum, copy) => sum + copy.bytes, 0));
  expect(routeActual.survivingKeys.length + routeActual.removedKeys.length).toBe(report.routeWeather.objects);
  expect(routeClone.bytes(routeWeatherKey(routeWeatherPrefix('icon-eu', OLD)))).toBeDefined();
  expect(routeClone.bytes(`${seriesPrefix('gfs', OLD)}/index.json`)).toBeDefined();
});

it('matches zero-deletion writer behavior when no pointer exists', async () => {
  const base = new Store();
  base.set(`${seriesPrefix('gfs', OLD)}/index.json`, bytes(2));
  base.set(`${seriesPrefix('gfs', STALLED)}/fine/0/0-0.bin`, bytes(5));
  base.set(routeWeatherKey(routeWeatherPrefix('gfs', OLD)), bytes(3), { metadata: { sha256: 'b'.repeat(64) } });
  base.set(routeWeatherKey(routeWeatherPrefix('gfs', STALLED), 0), bytes(7));

  const report = await storageReport(base, 'gfs', NOW);
  expect(report.series.removable).toEqual({ builds: 0, objects: 0, bytes: 0, unindexed: 0 });
  expect(report.routeWeather.removable).toEqual({ builds: 0, objects: 0, bytes: 0, unindexed: 0 });

  const seriesClone = base.clone();
  expect(await writeWindSeries(seriesClone, 'gfs')).toMatchObject({ status: 'unavailable', deleted: 0 });
  expect(seriesClone.objects.size).toBe(base.objects.size);

  const routeClone = base.clone();
  const prior: StoredModelPointer = { version: 1, model: 'gfs', latestBuildId: LATEST, retained: [entry(LATEST)] };
  expect(await pruneRouteWeather(routeClone, prior, null, LATEST)).toBe(0);
  expect(routeClone.objects.size).toBe(base.objects.size);

  // Transitional v3 + legacy v2/v1 writer parity: storageReport removable count matches pruneRouteWeather across all prefixes.
  const dual = new Store();
  const dualPtr: StoredModelPointer = { version: 1, model: 'gfs', latestBuildId: LATEST, retained: [entry(LATEST), entry(PREVIOUS)] };
  dual.set('catalog/gfs/latest.json', json(dualPtr));
  const [v2Prev] = legacyRouteWeatherPrefixes('gfs', PREVIOUS);
  const [v2Old, v1Old] = legacyRouteWeatherPrefixes('gfs', OLD);
  for (const [pfx, sz] of [
    [routeWeatherPrefix('gfs', LATEST), 10],
    [v2Prev, 12],
    [routeWeatherPrefix('gfs', OLD), 14],
    [v2Old, 15],
    [v1Old, 16]
  ] as const) {
    dual.set(routeWeatherKey(pfx), bytes(3), { metadata: { sha256: 'b'.repeat(64) } });
    dual.set(routeWeatherKey(pfx, 0), bytes(sz));
  }
  const dualReport = await storageReport(dual, 'gfs', NOW);
  const dualDeleted = await pruneRouteWeather(dual.clone(), dualPtr, dualPtr, LATEST);
  expect(dualReport.routeWeather.kept).toHaveLength(2);
  expect(dualReport.routeWeather.removable).toEqual({ builds: 3, objects: 6, bytes: 54, unindexed: 0 });
  expect(dualDeleted).toBe(dualReport.routeWeather.removable.objects);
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
