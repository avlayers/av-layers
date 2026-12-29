import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { routeWeatherKey, routeWeatherPrefix } from '@av/contracts/route-weather';
import { seriesPrefix, windSeriesSchema } from '@av/contracts/wind-series';
import { MemoryStorage } from '~tests/memory-storage.js';
import { isTopLevelIndexedCopyIndex, retainedIndexedCopies } from './indexed-copy-retention.js';
import { SERIES_SWEEP_GRACE_MS, sweepWindSeries, writeWindSeries } from './wind-series.js';

// Two chunks a part, so a three-chunk page splits; lift windows are half as long as fine's.
vi.mock('@av/contracts/wind-series', async importOriginal => ({ ...await importOriginal<typeof import('@av/contracts/wind-series')>(), seriesPartSlots: () => 2, seriesWindow: (chunkBytes: number) => chunkBytes === 4 ? 6 : 12 }));

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
class Store extends MemoryStorage {
  deletedBatches: string[][] = [];
  onList?: (prefix: string) => void;
  override async list(prefix: string) {
    this.onList?.(prefix);
    return super.list(prefix);
  }
  override async delete(keys: string[]) {
    this.deletedBatches.push([...keys]);
    await super.delete(keys);
  }
}
const KINDS = [{ kind: 'fine', chunkBytes: 8, counts: [3, 2] }, { kind: 'lift-2', chunkBytes: 4, counts: [2] }, { kind: 'wind', chunkBytes: 6, counts: [1] }];
/** The byte every chunk of a frame is filled with, so a copied cell names its source. */
const fill = (kind: number, frame: number, page: number, chunk: number) => (kind * 101 + frame * 7 + page * 53 + chunk * 29) % 251;

/** Publishes `buildId` as the model's latest build with synthetic map data. */
function publish(store: Store, buildId: string, retained: string[] = [], frameCount = 14, change?: (frame: number, descriptor: Record<string, unknown>) => void) {
  const prefix = `builds/gfs/${buildId}`, frames = Array.from({ length: frameCount }, (_, frame) => {
    const shards = KINDS.map(({ kind, chunkBytes, counts }, k) => counts.map((count, page) => {
      const bytes = new Uint8Array(count * chunkBytes).map((_, i) => fill(k, frame, page, Math.floor(i / chunkBytes)));
      store.set(`${prefix}/map-data/f${frame}/${kind}-${page}.bin`, bytes);
      return { sha256: sha(bytes), bytes: bytes.length, indexSha256: 'a'.repeat(64), count };
    }));
    const descriptor = { version: 5, frame: `f${frame}`, levels: 1, tileSize: 1, fineTileSize: 64, wind: shards[2], fine: shards[0], lift: [{ stride: 2, shards: shards[1] }] };
    change?.(frame, descriptor);
    const bytes = json(descriptor);
    store.set(`${prefix}/map-data/f${frame}.json`, bytes);
    return { id: `f${frame}`, sha256: sha(bytes), bytes: bytes.length };
  });
  const root = json({ version: 1, model: 'gfs', buildId, frames });
  store.set(`${prefix}/map-data.json`, root);
  const entry = (id: string) => ({ buildId: id, manifestKey: `builds/gfs/${id}/manifest.json`, cycle: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-09T00:00:00.000Z',
    ...(id === buildId ? { mapData: { sha256: sha(root), bytes: root.length } } : {}) });
  store.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: buildId, retained: [buildId, ...retained].map(entry) }));
}
const Z = '20261130T180000Z-z', A = '20261201T000000Z-a', B = '20261201T060000Z-b', C = '20261201T120000Z-c', D = '20261201T180000Z-d';

it.each([14, 24])('stores every chunk but native wind with a window of frames side by side, under digests the index names: %i frames', async frameCount => {
  const store = new Store();
  publish(store, A, [], frameCount);
  const outcome = await writeWindSeries(store, 'gfs'), prefix = seriesPrefix('gfs', A), copied = [...store.objects].filter(([key]) => key.startsWith(prefix));
  // Fine in two windows of page 0 (2 parts) and page 1 (1 part), lift in windows of six (1 part), each page with its digests; and the index.
  const objects = 10 + 2 * Math.ceil(frameCount / 6) + 1;
  expect(outcome).toEqual({ status: 'written', buildId: A, objects, bytes: copied.reduce((sum, [, { bytes }]) => sum + bytes.length, 0), deleted: 0 });
  expect(copied).toHaveLength(objects);
  const index = windSeriesSchema.parse(JSON.parse(Buffer.from(store.bytes(`${prefix}/index.json`)!).toString()));
  expect(index).toMatchObject({ frames: Array.from({ length: frameCount }, (_, frame) => `f${frame}`) });
  expect(index.kinds.map(kind => [kind.kind, kind.chunkBytes, kind.window, kind.slots, kind.pages.map(page => page.count)])).toEqual([['fine', 8, 12, 2, [3, 2]], ['lift-2', 4, 6, 2, [2]]]);
  for (const [k, { kind, chunkBytes, slots, pages, window: size }] of index.kinds.entries()) for (const [p, page] of pages.entries()) {
    expect(page.windows).toHaveLength(Math.ceil(frameCount / size));
    for (const [w, window] of page.windows.entries()) {
      const held = Math.min(size, frameCount - w * size), digests = store.bytes(`${prefix}/${kind}/${w}/${p}.idx`)!;
      expect(digests).toHaveLength(page.count * 32);
      expect(sha(digests)).toBe(window.indexSha256);
      expect(window.parts.map(part => part.bytes / (held * chunkBytes))).toEqual(page.count === 3 ? [2, 1] : [2]);
      for (const [i, part] of window.parts.entries()) {
        const key = `${prefix}/${kind}/${w}/${p}-${i}.bin`, object = store.bytes(key)!;
        expect({ sha256: sha(object), bytes: object.length }).toEqual(part);
        expect(store.objects.get(key)!.metadata).toEqual({ sha256: part.sha256 });
      }
      // Each chunk as a reader finds it: its part, then its frames in order, under its digest.
      for (let chunk = 0; chunk < page.count; chunk++) {
        const part = store.bytes(`${prefix}/${kind}/${w}/${p}-${Math.floor(chunk / slots)}.bin`)!, cells = part.subarray(chunk % slots * held * chunkBytes, (chunk % slots + 1) * held * chunkBytes);
        expect([...cells]).toEqual(Array.from({ length: held * chunkBytes }, (_, i) => fill(k, w * size + Math.floor(i / chunkBytes), p, chunk)));
        expect(Buffer.from(digests.subarray(chunk * 32, chunk * 32 + 32)).toString('hex')).toBe(sha(cells));
      }
    }
  }
  expect(copied.some(([key]) => key.includes('wind'))).toBe(false);
  // A second run finds the copy whole and reads no map data.
  store.gets = [];
  expect(await writeWindSeries(store, 'gfs')).toMatchObject({ status: 'present', objects: 0 });
  expect(store.gets).toEqual(['catalog/gfs/latest.json', 'catalog/gfs/latest.json']);
});

it('keeps the copies of the latest build and the retained one before it', async () => {
  const store = new Store();
  for (const [id, retained] of [[A, []], [B, [A]], [C, [B, A]]] as const) { publish(store, id, [...retained]); await writeWindSeries(store, 'gfs'); }
  const held = (id: string) => [...store.objects.keys()].filter(key => key.startsWith(`${seriesPrefix('gfs', id)}/`)).length;
  expect([held(A), held(B), held(C)]).toEqual([0, 17, 17]);
  // Rolled back to A, with C still retained: A is copied, C is the build before it, B goes.
  publish(store, A, [C, B]);
  expect(await writeWindSeries(store, 'gfs')).toMatchObject({ status: 'written', deleted: 17 });
  expect([held(A), held(B), held(C)]).toEqual([17, 0, 17]);
  // A copy that is whole still sweeps: one left behind goes on the next run.
  store.set(`${seriesPrefix('gfs', B)}/index.json`, Uint8Array.of(1));
  expect(await writeWindSeries(store, 'gfs')).toMatchObject({ status: 'present', deleted: 1 });
});

it('carries on from what a stopped run left, and writes no index over a published object that changed', async () => {
  const store = new Store(), prefix = seriesPrefix('gfs', A);
  publish(store, A);
  await writeWindSeries(store, 'gfs');
  const contents = () => new Map([...store.objects].map(([key, object]) => [key, object.bytes])), whole = contents();
  for (const key of [`${prefix}/index.json`, `${prefix}/fine/1/0-1.bin`, `${prefix}/lift-2/2/0.idx`]) store.objects.delete(key);
  expect(await writeWindSeries(store, 'gfs')).toMatchObject({ status: 'written', objects: 17 });
  expect(contents()).toEqual(whole);
  // An object that is not the build's bytes is never replaced or indexed.
  store.objects.delete(`${prefix}/index.json`);
  store.bytes(`${prefix}/fine/0/0-0.bin`)![0]! ^= 1;
  await expect(writeWindSeries(store, 'gfs')).rejects.toThrow('hash mismatch');
  expect(store.objects.has(`${prefix}/index.json`)).toBe(false);

  const changed = new Store();
  publish(changed, A);
  changed.bytes(`builds/gfs/${A}/map-data/f13/fine-0.bin`)![0]! ^= 1;
  await expect(writeWindSeries(changed, 'gfs')).rejects.toThrow('Published object missing or changed');
  expect(changed.objects.has(`${prefix}/index.json`)).toBe(false);
});

it('writes no copy of a build without map data or whose frames differ in layout', async () => {
  const differing = new Store();
  // Equal sizes, another mask: chunk 0 is not the same tile in every frame.
  publish(differing, A, [], 14, (frame, descriptor) => { if (frame === 3) descriptor.fineMask = 'AAAA'; });
  expect(await writeWindSeries(differing, 'gfs')).toMatchObject({ status: 'unavailable', reason: 'frame layouts differ' });
  const none = new Store();
  publish(none, A);
  none.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: A, retained: [{ buildId: A, manifestKey: 'm', cycle: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-09T00:00:00.000Z' }] }));
  expect(await writeWindSeries(none, 'gfs')).toMatchObject({ status: 'unavailable', reason: 'build has no map data' });
  expect([...none.objects.keys(), ...differing.objects.keys()].some(key => key.startsWith('series/'))).toBe(false);
  expect(await writeWindSeries(new Store(), 'gfs')).toMatchObject({ status: 'unavailable', reason: 'no published build' });
});

it('copies a named retained build, keeps the latest other retained id, and deletes nothing for an unknown id', async () => {
  const store = new Store();
  publish(store, A);
  publish(store, C, [B, A]);
  const root = store.bytes(`builds/gfs/${A}/map-data.json`)!;
  const pointer = JSON.parse(new TextDecoder().decode(store.bytes('catalog/gfs/latest.json')!)) as { retained: { buildId: string; mapData?: { sha256: string; bytes: number } }[] };
  pointer.retained.find(item => item.buildId === A)!.mapData = { sha256: sha(root), bytes: root.length };
  store.set('catalog/gfs/latest.json', json(pointer));
  store.set(`${seriesPrefix('gfs', B)}/index.json`, Uint8Array.of(1));
  const held = (id: string) => [...store.objects.keys()].filter(key => key.startsWith(`${seriesPrefix('gfs', id)}/`)).length;
  expect(await writeWindSeries(store, 'gfs', { buildId: A })).toMatchObject({ status: 'written', buildId: A, deleted: 1 });
  expect([held(A), held(B), held(C)]).toEqual([17, 0, 0]);
  const keys = [...store.objects.keys()];
  await expect(writeWindSeries(store, 'gfs', { buildId: '20261201T180000Z-d' })).rejects.toThrow('Series build is not retained');
  expect([...store.objects.keys()]).toEqual(keys);
});

it('retains the active latestBuildId when copying another retained build after a rollback', async () => {
  const store = new Store();
  publish(store, A);
  await writeWindSeries(store, 'gfs');
  publish(store, B, [A]);
  const rootB = store.bytes(`builds/gfs/${B}/map-data.json`)!;
  const entry = (id: string) => ({
    buildId: id, manifestKey: `builds/gfs/${id}/manifest.json`, cycle: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-09T00:00:00.000Z',
    ...(id === B ? { mapData: { sha256: sha(rootB), bytes: rootB.length } } : {})
  });
  const pointer = { version: 1 as const, model: 'gfs' as const, latestBuildId: A, retained: [A, B, C].map(entry) };
  expect(retainedIndexedCopies(pointer, B)).toEqual(new Set([A, B, C]));
  store.set('catalog/gfs/latest.json', json(pointer));
  store.set(`${seriesPrefix('gfs', Z)}/index.json`, Uint8Array.of(1));
  store.set(`${seriesPrefix('gfs', Z)}/fine/0/0-0.bin`, Uint8Array.of(2));

  const held = (id: string) => [...store.objects.keys()].filter(key => key.startsWith(`${seriesPrefix('gfs', id)}/`)).length;
  expect(await writeWindSeries(store, 'gfs', { buildId: B })).toMatchObject({ status: 'written', buildId: B, deleted: 2 });
  expect([held(Z), held(A), held(B)]).toEqual([0, 17, 17]);
  expect(store.deletedBatches).toEqual([
    [`${seriesPrefix('gfs', Z)}/index.json`],
    [`${seriesPrefix('gfs', Z)}/fine/0/0-0.bin`]
  ]);
});

it('re-reads latest.json before sweeping so concurrent publish, rollback, or pointer removal preserves active copies', async () => {
  const entry = (buildId: string) => ({ buildId, manifestKey: `builds/gfs/${buildId}/manifest.json`, cycle: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-09T00:00:00.000Z' });
  const seedSeries = (store: Store, id: string) => {
    store.set(`${seriesPrefix('gfs', id)}/index.json`, Uint8Array.of(1));
    store.set(`${seriesPrefix('gfs', id)}/fine/0/0.idx`, Uint8Array.of(2));
    store.set(`${seriesPrefix('gfs', id)}/fine/0/0-0.bin`, Uint8Array.of(3));
  };
  const held = (store: Store, id: string) => [...store.objects.keys()].filter(key => key.startsWith(`${seriesPrefix('gfs', id)}/`)).length;

  // Forward publication B -> D during copy(B).
  const forward = new Store();
  publish(forward, B, [A]);
  seedSeries(forward, Z);
  let mutated = false;
  forward.afterPut = key => {
    if (mutated || !key.startsWith(`${seriesPrefix('gfs', B)}/`)) return;
    mutated = true;
    forward.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: D, retained: [D, B, A].map(entry) }));
    seedSeries(forward, D);
  };
  expect(await writeWindSeries(forward, 'gfs')).toMatchObject({ status: 'written', buildId: B, deleted: 3 });
  expect([held(forward, Z), held(forward, B), held(forward, D)]).toEqual([0, 17, 3]);
  expect(forward.deletedBatches).toEqual([
    [`${seriesPrefix('gfs', Z)}/index.json`],
    expect.arrayContaining([`${seriesPrefix('gfs', Z)}/fine/0/0.idx`, `${seriesPrefix('gfs', Z)}/fine/0/0-0.bin`])
  ]);
  expect(forward.deletedBatches[1]).toHaveLength(2);

  // Backward rollback C -> A during copy(C).
  const rollback = new Store();
  publish(rollback, C, [B, A]);
  seedSeries(rollback, A);
  seedSeries(rollback, Z);
  mutated = false;
  rollback.afterPut = key => {
    if (mutated || !key.startsWith(`${seriesPrefix('gfs', C)}/`)) return;
    mutated = true;
    rollback.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: A, retained: [C, B, A].map(entry) }));
  };
  expect(await writeWindSeries(rollback, 'gfs')).toMatchObject({ status: 'written', buildId: C, deleted: 3 });
  expect([held(rollback, Z), held(rollback, A), held(rollback, C)]).toEqual([0, 3, 17]);
  expect(rollback.deletedBatches).toEqual([
    [`${seriesPrefix('gfs', Z)}/index.json`],
    expect.arrayContaining([`${seriesPrefix('gfs', Z)}/fine/0/0.idx`, `${seriesPrefix('gfs', Z)}/fine/0/0-0.bin`])
  ]);
  expect(rollback.deletedBatches[1]).toHaveLength(2);

  // Pointer removed during copy(B): skips deletion.
  const removed = new Store();
  publish(removed, B, [A]);
  seedSeries(removed, Z);
  mutated = false;
  removed.afterPut = key => {
    if (mutated || !key.startsWith(`${seriesPrefix('gfs', B)}/`)) return;
    mutated = true;
    removed.objects.delete('catalog/gfs/latest.json');
  };
  expect(await writeWindSeries(removed, 'gfs')).toMatchObject({ status: 'written', buildId: B, deleted: 0 });
  expect([held(removed, Z), held(removed, B)]).toEqual([3, 17]);
  expect(removed.deletedBatches).toEqual([]);
});

const SWEEP_NOW = Date.parse('2026-12-06T12:00:00.000Z');
const OLD_TIME = new Date(SWEEP_NOW - SERIES_SWEEP_GRACE_MS - 60_000);
const RECENT_TIME = new Date(SWEEP_NOW - 5 * 60_000);

function seedSeriesCopy(store: Store, model: string, id: string, options: { indexed?: boolean; lastModified?: Date; recentChunk?: boolean } = {}) {
  const { indexed = true, lastModified = OLD_TIME, recentChunk = false } = options;
  const prefix = `series/v1/${model}/${id}`;
  const entries: [string, Uint8Array, Date][] = [
    ...(indexed ? [[`${prefix}/index.json`, Uint8Array.of(1, 2), lastModified] as [string, Uint8Array, Date]] : []),
    [`${prefix}/fine/0/0.idx`, Uint8Array.of(3, 4, 5), lastModified],
    [`${prefix}/fine/0/0-0.bin`, Uint8Array.of(6, 7, 8, 9), recentChunk ? RECENT_TIME : lastModified]
  ];
  for (const [key, bytes, lastModified] of entries) store.set(key, bytes, { lastModified });
}

function setPointer(store: Store, model: string, latestBuildId: string, retained: string[]) {
  const entry = (buildId: string) => ({ buildId, manifestKey: `builds/${model}/${buildId}/manifest.json`, cycle: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-09T00:00:00.000Z' });
  store.set(`catalog/${model}/latest.json`, json({ version: 1, model, latestBuildId, retained: retained.map(entry) }));
}

it('sweepWindSeries removes old interrupted copies, skips active writes in the grace window, protects latestBuildId, and supports dry-run', async () => {
  const store = new Store();
  setPointer(store, 'gfs', C, [C, B]);
  // Active latestBuildId (even unindexed and old) is never deleted.
  seedSeriesCopy(store, 'gfs', C, { indexed: false, lastModified: OLD_TIME });
  // Previous retained build kept by seriesKept.
  seedSeriesCopy(store, 'gfs', B, { indexed: true, lastModified: OLD_TIME });
  // Interrupted copy older than the grace window: eligible for deletion.
  seedSeriesCopy(store, 'gfs', Z, { indexed: false, lastModified: OLD_TIME });
  // Resumed/in-progress copy with one recent chunk younger than the grace window: skipped.
  seedSeriesCopy(store, 'gfs', A, { indexed: false, lastModified: OLD_TIME, recentChunk: true });
  // Completed old orphaned copy: eligible, with index.json deleted first.
  const OLDER = '20261130T120000Z-y';
  seedSeriesCopy(store, 'gfs', OLDER, { indexed: true, lastModified: OLD_TIME });

  const snapshot = new Map(store.objects);
  const dry = await sweepWindSeries(store, 'gfs', { dryRun: true, now: SWEEP_NOW });
  expect(dry).toEqual({
    model: 'gfs',
    dryRun: true,
    observedAt: new Date(SWEEP_NOW).toISOString(),
    graceMs: SERIES_SWEEP_GRACE_MS,
    latestBuildId: C,
    kept: [B, C],
    skippedActive: [A],
    eligible: { builds: [OLDER, Z], objects: 5, bytes: 16 },
    deleted: 0
  });
  expect(store.deletedBatches).toEqual([]);
  expect(store.objects).toEqual(snapshot);

  const live = await sweepWindSeries(store, 'gfs', { now: SWEEP_NOW });
  expect(live).toEqual({ ...dry, dryRun: false, deleted: 5 });
  expect(store.deletedBatches).toEqual([
    [`series/v1/gfs/${OLDER}/index.json`],
    expect.arrayContaining([
      `series/v1/gfs/${OLDER}/fine/0/0.idx`,
      `series/v1/gfs/${OLDER}/fine/0/0-0.bin`,
      `series/v1/gfs/${Z}/fine/0/0.idx`,
      `series/v1/gfs/${Z}/fine/0/0-0.bin`
    ])
  ]);
  expect(store.deletedBatches[1]).toHaveLength(4);
  const held = (id: string) => [...store.objects.keys()].filter(key => key.startsWith(`series/v1/gfs/${id}/`)).length;
  expect([held(OLDER), held(Z), held(A), held(B), held(C)]).toEqual([0, 0, 2, 3, 2]);
});

it('sweepWindSeries sweeps orphaned prefixes for a retired model with no live pointer while respecting the grace window', async () => {
  const store = new Store();
  seedSeriesCopy(store, 'retired-model', Z, { indexed: true, lastModified: OLD_TIME });
  seedSeriesCopy(store, 'retired-model', A, { indexed: false, lastModified: OLD_TIME });
  seedSeriesCopy(store, 'retired-model', B, { indexed: false, lastModified: RECENT_TIME });

  const outcome = await sweepWindSeries(store, 'retired-model', { now: SWEEP_NOW });
  expect(outcome).toEqual({
    model: 'retired-model',
    dryRun: false,
    observedAt: new Date(SWEEP_NOW).toISOString(),
    graceMs: SERIES_SWEEP_GRACE_MS,
    latestBuildId: null,
    kept: [],
    skippedActive: [B],
    eligible: { builds: [Z, A], objects: 5, bytes: 16 },
    deleted: 5
  });
  expect(store.deletedBatches).toEqual([
    [`series/v1/retired-model/${Z}/index.json`],
    expect.arrayContaining([
      `series/v1/retired-model/${Z}/fine/0/0.idx`,
      `series/v1/retired-model/${Z}/fine/0/0-0.bin`,
      `series/v1/retired-model/${A}/fine/0/0.idx`,
      `series/v1/retired-model/${A}/fine/0/0-0.bin`
    ])
  ]);
  expect([...store.objects.keys()].filter(key => key.startsWith('series/v1/retired-model/'))).toEqual([
    `series/v1/retired-model/${B}/fine/0/0.idx`,
    `series/v1/retired-model/${B}/fine/0/0-0.bin`
  ]);
});

it('sweepWindSeries preserves active copies across concurrent publication, pointer creation, and pointer disappearance', async () => {
  const held = (store: Store, id: string) => [...store.objects.keys()].filter(key => key.startsWith(`series/v1/gfs/${id}/`)).length;

  // Concurrent forward publication B -> D during listing.
  const forward = new Store();
  setPointer(forward, 'gfs', B, [B, A]);
  for (const id of [Z, A, B, D]) seedSeriesCopy(forward, 'gfs', id, { indexed: true, lastModified: OLD_TIME });
  forward.onList = () => setPointer(forward, 'gfs', D, [D, B, A]);
  const forwardOutcome = await sweepWindSeries(forward, 'gfs', { now: SWEEP_NOW });
  expect(forwardOutcome).toMatchObject({ latestBuildId: D, kept: [A, B, D], eligible: { builds: [Z], objects: 3 }, deleted: 3 });
  expect([held(forward, Z), held(forward, A), held(forward, B), held(forward, D)]).toEqual([0, 3, 3, 3]);
  expect(forward.deletedBatches[0]).toEqual([`series/v1/gfs/${Z}/index.json`]);

  // Pointer created mid-sweep (null -> B): newly active build is preserved.
  const created = new Store();
  seedSeriesCopy(created, 'gfs', Z, { indexed: true, lastModified: OLD_TIME });
  seedSeriesCopy(created, 'gfs', B, { indexed: true, lastModified: OLD_TIME });
  created.onList = () => setPointer(created, 'gfs', B, [B]);
  const createdOutcome = await sweepWindSeries(created, 'gfs', { now: SWEEP_NOW });
  expect(createdOutcome).toMatchObject({ latestBuildId: B, kept: [B], eligible: { builds: [Z], objects: 3 }, deleted: 3 });
  expect([held(created, Z), held(created, B)]).toEqual([0, 3]);

  // Pointer disappears mid-sweep (B -> null): skips deletion.
  const removed = new Store();
  setPointer(removed, 'gfs', B, [B, A]);
  seedSeriesCopy(removed, 'gfs', Z, { indexed: true, lastModified: OLD_TIME });
  seedSeriesCopy(removed, 'gfs', B, { indexed: true, lastModified: OLD_TIME });
  removed.onList = () => { removed.objects.delete('catalog/gfs/latest.json'); };
  const removedOutcome = await sweepWindSeries(removed, 'gfs', { now: SWEEP_NOW });
  expect(removedOutcome).toMatchObject({ latestBuildId: null, eligible: { builds: [], objects: 0, bytes: 0 }, deleted: 0 });
  expect(removed.deletedBatches).toEqual([]);
  expect([held(removed, Z), held(removed, B)]).toEqual([3, 3]);
});

it('sweepWindSeries preserves active latestBuildId across steady-state and concurrent rollbacks', async () => {
  const held = (store: Store, id: string) => [...store.objects.keys()].filter(key => key.startsWith(`series/v1/gfs/${id}/`)).length;

  // Steady-state rollback: latestBuildId is A with C and B retained -> keeps A and C, sweeps old B and Z.
  const steady = new Store();
  setPointer(steady, 'gfs', A, [C, B, A]);
  for (const id of [Z, A, B, C]) seedSeriesCopy(steady, 'gfs', id, { indexed: true, lastModified: OLD_TIME });
  const steadyOutcome = await sweepWindSeries(steady, 'gfs', { now: SWEEP_NOW });
  expect(steadyOutcome).toMatchObject({ latestBuildId: A, kept: [A, C], eligible: { builds: [Z, B], objects: 6 }, deleted: 6 });
  expect([held(steady, Z), held(steady, A), held(steady, B), held(steady, C)]).toEqual([0, 3, 0, 3]);
  expect(steady.deletedBatches[0]).toEqual(expect.arrayContaining([`series/v1/gfs/${Z}/index.json`, `series/v1/gfs/${B}/index.json`]));
  expect(steady.deletedBatches[0]).toHaveLength(2);
  expect(steady.deletedBatches[1]).toHaveLength(4);

  // Concurrent rollback C -> A during listing: preserves C, B, and A; sweeps only Z with index.json first.
  const concurrent = new Store();
  setPointer(concurrent, 'gfs', C, [C, B, A]);
  for (const id of [Z, A, B, C]) seedSeriesCopy(concurrent, 'gfs', id, { indexed: true, lastModified: OLD_TIME });
  concurrent.onList = () => setPointer(concurrent, 'gfs', A, [C, B, A]);
  const concurrentOutcome = await sweepWindSeries(concurrent, 'gfs', { now: SWEEP_NOW });
  expect(concurrentOutcome).toMatchObject({ latestBuildId: A, kept: [A, B, C], eligible: { builds: [Z], objects: 3 }, deleted: 3 });
  expect([held(concurrent, Z), held(concurrent, A), held(concurrent, B), held(concurrent, C)]).toEqual([0, 3, 3, 3]);
  expect(concurrent.deletedBatches[0]).toEqual([`series/v1/gfs/${Z}/index.json`]);
  expect(concurrent.deletedBatches[1]).toHaveLength(2);
});

it('sweepWindSeries rejects invalid model slugs and negative grace windows', async () => {
  const store = new Store();
  await expect(sweepWindSeries(store, '../other')).rejects.toThrow('Invalid model ID');
  await expect(sweepWindSeries(store, 'GFS')).rejects.toThrow('Invalid model ID');
  await expect(sweepWindSeries(store, 'gfs', { graceMs: -1 })).rejects.toThrow('Invalid grace window');
  await expect(sweepWindSeries(store, 'gfs', { graceMs: Number.NaN })).rejects.toThrow('Invalid grace window');
});

it('ignores nested index.json files, leaves payloads intact on index delete failure, and converges after phase-boundary abort', async () => {
  const root = seriesPrefix('gfs', '');
  expect(isTopLevelIndexedCopyIndex(root, `${root}${Z}/index.json`, 'index.json')).toBe(true);
  expect(isTopLevelIndexedCopyIndex(root, `${root}${Z}/fine/index.json`, 'index.json')).toBe(false);
  expect(isTopLevelIndexedCopyIndex(root, `${root}index.json`, 'index.json')).toBe(false);
  expect(isTopLevelIndexedCopyIndex(root, `${root}/index.json`, 'index.json')).toBe(false);

  // A nested fine/index.json on the requested build never counts as a published top-level index.
  const store = new Store();
  publish(store, A);
  store.set(`${seriesPrefix('gfs', A)}/fine/index.json`, Uint8Array.of(9));
  // Retired build Z has both a top-level index and a nested index-like file plus payload parts.
  store.set(`${seriesPrefix('gfs', Z)}/index.json`, Uint8Array.of(1));
  store.set(`${seriesPrefix('gfs', Z)}/fine/index.json`, Uint8Array.of(2));
  store.set(`${seriesPrefix('gfs', Z)}/fine/0/0-0.bin`, Uint8Array.of(3));
  // Unrelated prefixes must never be touched.
  const otherModel = `${seriesPrefix('icon-eu', Z)}/index.json`;
  const otherCopy = routeWeatherKey(routeWeatherPrefix('gfs', Z));
  store.set(otherModel, Uint8Array.of(4));
  store.set(otherCopy, Uint8Array.of(5));

  // Failed index delete leaves all payload parts (including nested index-like file) intact.
  const failingStore = new Store();
  for (const [k, v] of store.objects) failingStore.objects.set(k, { ...v });
  failingStore.delete = async keys => {
    failingStore.deletedBatches.push([...keys]);
    throw new Error('index delete failed');
  };
  await expect(writeWindSeries(failingStore, 'gfs')).rejects.toThrow('index delete failed');
  expect(failingStore.deletedBatches).toEqual([[`${seriesPrefix('gfs', Z)}/index.json`]]);
  expect(failingStore.bytes(`${seriesPrefix('gfs', A)}/index.json`)).toBeDefined();
  expect(failingStore.bytes(`${seriesPrefix('gfs', Z)}/index.json`)).toBeDefined();
  expect(failingStore.bytes(`${seriesPrefix('gfs', Z)}/fine/index.json`)).toBeDefined();
  expect(failingStore.bytes(`${seriesPrefix('gfs', Z)}/fine/0/0-0.bin`)).toBeDefined();

  // Abort between deletion phases removes only the top-level index; retry removes remaining parts and nested file.
  const abortController = new AbortController();
  const baseDelete = store.delete.bind(store);
  store.delete = async keys => {
    await baseDelete(keys);
    if (keys.includes(`${seriesPrefix('gfs', Z)}/index.json`)) abortController.abort(new Error('interrupted'));
  };
  await expect(writeWindSeries(store, 'gfs', { signal: abortController.signal })).rejects.toThrow('interrupted');
  expect(store.deletedBatches).toEqual([[`${seriesPrefix('gfs', Z)}/index.json`]]);
  expect(store.bytes(`${seriesPrefix('gfs', A)}/index.json`)).toBeDefined();
  expect(store.bytes(`${seriesPrefix('gfs', Z)}/index.json`)).toBeUndefined();
  expect(store.bytes(`${seriesPrefix('gfs', Z)}/fine/index.json`)).toBeDefined();
  expect(store.bytes(`${seriesPrefix('gfs', Z)}/fine/0/0-0.bin`)).toBeDefined();

  // Pre-aborted signal deletes nothing.
  store.delete = baseDelete;
  store.deletedBatches = [];
  await expect(writeWindSeries(store, 'gfs', { signal: AbortSignal.abort(new Error('already aborted')) })).rejects.toThrow('already aborted');
  expect(store.deletedBatches).toEqual([]);

  // Retry converges and removes remaining payload parts (including nested fine/index.json) without touching unrelated prefixes.
  expect(await writeWindSeries(store, 'gfs')).toMatchObject({ status: 'present', buildId: A, deleted: 2 });
  expect(store.deletedBatches).toEqual([expect.arrayContaining([`${seriesPrefix('gfs', Z)}/fine/index.json`, `${seriesPrefix('gfs', Z)}/fine/0/0-0.bin`])]);
  expect(store.bytes(`${seriesPrefix('gfs', Z)}/fine/index.json`)).toBeUndefined();
  expect(store.bytes(`${seriesPrefix('gfs', Z)}/fine/0/0-0.bin`)).toBeUndefined();
  expect(store.bytes(otherModel)).toBeDefined();
  expect(store.bytes(otherCopy)).toBeDefined();
});

it('writeWindSeries newly written backfill protects changed latest and retires unrelated builds index-first', async () => {
  const store = new Store();
  publish(store, A);
  const rootA = store.bytes(`builds/gfs/${A}/map-data.json`)!;
  const entry = (id: string) => ({
    buildId: id, manifestKey: `builds/gfs/${id}/manifest.json`, cycle: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-09T00:00:00.000Z',
    ...(id === A ? { mapData: { sha256: sha(rootA), bytes: rootA.length } } : {})
  });
  store.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: B, retained: [D, C, B, A].map(entry) }));
  for (const id of [Z, B, C, D]) {
    store.set(`${seriesPrefix('gfs', id)}/index.json`, Uint8Array.of(1));
    store.set(`${seriesPrefix('gfs', id)}/fine/0/0-0.bin`, Uint8Array.of(2));
  }
  let switched = false;
  store.afterPut = key => {
    if (switched || !key.startsWith(`${seriesPrefix('gfs', A)}/`)) return;
    switched = true;
    store.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: D, retained: [D, C, B, A].map(entry) }));
  };
  expect(await writeWindSeries(store, 'gfs', { buildId: A })).toMatchObject({ status: 'written', buildId: A, deleted: 2 });
  const surviving = [Z, A, B, C, D].filter(id => store.bytes(`${seriesPrefix('gfs', id)}/index.json`) !== undefined);
  expect(surviving).toEqual([A, B, C, D]);
  expect(store.deletedBatches).toEqual([[`${seriesPrefix('gfs', Z)}/index.json`], [`${seriesPrefix('gfs', Z)}/fine/0/0-0.bin`]]);
});

it('sweepWindSeries treats nested index.json as a payload part, preserves payloads on index delete failure, and keeps dry-run parity', async () => {
  const store = new Store();
  setPointer(store, 'gfs', A, [C, B, A]);
  for (const id of [A, C]) seedSeriesCopy(store, 'gfs', id, { indexed: true, lastModified: OLD_TIME });
  seedSeriesCopy(store, 'gfs', Z, { indexed: true, lastModified: OLD_TIME });
  store.set(`series/v1/gfs/${Z}/fine/index.json`, Uint8Array.of(9), { lastModified: OLD_TIME });
  const unrelated = `series/v1/icon-eu/${Z}/index.json`;
  store.set(unrelated, Uint8Array.of(8), { lastModified: OLD_TIME });

  const snapshot = new Map(store.objects);
  const dry = await sweepWindSeries(store, 'gfs', { dryRun: true, now: SWEEP_NOW });
  expect(dry).toMatchObject({ dryRun: true, kept: [A, C], eligible: { builds: [Z], objects: 4 }, deleted: 0 });
  expect(store.objects).toEqual(snapshot);

  const failing = new Store();
  for (const [k, v] of store.objects) failing.objects.set(k, { ...v });
  failing.delete = async keys => {
    failing.deletedBatches.push([...keys]);
    throw new Error('sweep index delete failed');
  };
  await expect(sweepWindSeries(failing, 'gfs', { now: SWEEP_NOW })).rejects.toThrow('sweep index delete failed');
  expect(failing.deletedBatches).toEqual([[`series/v1/gfs/${Z}/index.json`]]);
  expect(failing.bytes(`series/v1/gfs/${Z}/fine/index.json`)).toBeDefined();
  expect(failing.bytes(`series/v1/gfs/${Z}/fine/0/0-0.bin`)).toBeDefined();

  const live = await sweepWindSeries(store, 'gfs', { now: SWEEP_NOW });
  expect(live).toEqual({ ...dry, dryRun: false, deleted: 4 });
  expect(store.deletedBatches).toEqual([
    [`series/v1/gfs/${Z}/index.json`],
    expect.arrayContaining([
      `series/v1/gfs/${Z}/fine/index.json`,
      `series/v1/gfs/${Z}/fine/0/0.idx`,
      `series/v1/gfs/${Z}/fine/0/0-0.bin`
    ])
  ]);
  expect(store.deletedBatches[1]).toHaveLength(3);
  expect(store.bytes(unrelated)).toBeDefined();
});
