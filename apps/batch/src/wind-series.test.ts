import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { seriesPrefix, windSeriesSchema } from '@av/contracts/wind-series';
import { TerrainTestStorage } from '../../../tests/terrain-fixtures.js';
import { seriesKept, writeWindSeries } from './wind-series.js';

// Two chunks a part, so a three-chunk page splits; lift windows are half as long as fine's.
vi.mock('@av/contracts/wind-series', async importOriginal => ({ ...await importOriginal<typeof import('@av/contracts/wind-series')>(), seriesPartSlots: () => 2, seriesWindow: (chunkBytes: number) => chunkBytes === 4 ? 6 : 12 }));

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
class Store extends TerrainTestStorage {
  metadata = new Map<string, Record<string, string>>();
  deletedBatches: string[][] = [];
  onPut?: (key: string) => void;
  override async head(key: string) { const item = await super.head(key); return item ? { ...item, metadata: this.metadata.get(key) } : null; }
  override async put(key: string, bytes: Uint8Array, condition: { ifMatch?: string; ifNoneMatch?: '*' }, _type?: string, _md5?: string, metadata?: Record<string, string>) {
    await super.put(key, bytes, condition);
    if (metadata) this.metadata.set(key, metadata);
    this.onPut?.(key);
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
      store.objects.set(`${prefix}/map-data/f${frame}/${kind}-${page}.bin`, bytes);
      return { sha256: sha(bytes), bytes: bytes.length, indexSha256: 'a'.repeat(64), count };
    }));
    const descriptor = { version: 5, frame: `f${frame}`, levels: 1, tileSize: 1, fineTileSize: 64, wind: shards[2], fine: shards[0], lift: [{ stride: 2, shards: shards[1] }] };
    change?.(frame, descriptor);
    const bytes = json(descriptor);
    store.objects.set(`${prefix}/map-data/f${frame}.json`, bytes);
    return { id: `f${frame}`, sha256: sha(bytes), bytes: bytes.length };
  });
  const root = json({ version: 1, model: 'gfs', buildId, frames });
  store.objects.set(`${prefix}/map-data.json`, root);
  const entry = (id: string) => ({ buildId: id, manifestKey: `builds/gfs/${id}/manifest.json`, cycle: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-09T00:00:00.000Z',
    ...(id === buildId ? { mapData: { sha256: sha(root), bytes: root.length } } : {}) });
  store.objects.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: buildId, retained: [buildId, ...retained].map(entry) }));
}
const Z = '20261130T180000Z-z', A = '20261201T000000Z-a', B = '20261201T060000Z-b', C = '20261201T120000Z-c', D = '20261201T180000Z-d';

it.each([14, 24])('stores every chunk but native wind with a window of frames side by side, under digests the index names: %i frames', async frameCount => {
  const store = new Store();
  publish(store, A, [], frameCount);
  const outcome = await writeWindSeries(store, 'gfs'), prefix = seriesPrefix('gfs', A), copied = [...store.objects].filter(([key]) => key.startsWith(prefix));
  // Fine in two windows of page 0 (2 parts) and page 1 (1 part), lift in windows of six (1 part), each page with its digests; and the index.
  const objects = 10 + 2 * Math.ceil(frameCount / 6) + 1;
  expect(outcome).toEqual({ status: 'written', buildId: A, objects, bytes: copied.reduce((sum, [, bytes]) => sum + bytes.length, 0), deleted: 0 });
  expect(copied).toHaveLength(objects);
  const index = windSeriesSchema.parse(JSON.parse(Buffer.from(store.objects.get(`${prefix}/index.json`)!).toString()));
  expect(index).toMatchObject({ frames: Array.from({ length: frameCount }, (_, frame) => `f${frame}`) });
  expect(index.kinds.map(kind => [kind.kind, kind.chunkBytes, kind.window, kind.slots, kind.pages.map(page => page.count)])).toEqual([['fine', 8, 12, 2, [3, 2]], ['lift-2', 4, 6, 2, [2]]]);
  for (const [k, { kind, chunkBytes, slots, pages, window: size }] of index.kinds.entries()) for (const [p, page] of pages.entries()) {
    expect(page.windows).toHaveLength(Math.ceil(frameCount / size));
    for (const [w, window] of page.windows.entries()) {
      const held = Math.min(size, frameCount - w * size), digests = store.objects.get(`${prefix}/${kind}/${w}/${p}.idx`)!;
      expect(digests).toHaveLength(page.count * 32);
      expect(sha(digests)).toBe(window.indexSha256);
      expect(window.parts.map(part => part.bytes / (held * chunkBytes))).toEqual(page.count === 3 ? [2, 1] : [2]);
      for (const [i, part] of window.parts.entries()) {
        const key = `${prefix}/${kind}/${w}/${p}-${i}.bin`, object = store.objects.get(key)!;
        expect({ sha256: sha(object), bytes: object.length }).toEqual(part);
        expect(store.metadata.get(key)).toEqual({ sha256: part.sha256 });
      }
      // Each chunk as a reader finds it: its part, then its frames in order, under its digest.
      for (let chunk = 0; chunk < page.count; chunk++) {
        const part = store.objects.get(`${prefix}/${kind}/${w}/${p}-${Math.floor(chunk / slots)}.bin`)!, cells = part.subarray(chunk % slots * held * chunkBytes, (chunk % slots + 1) * held * chunkBytes);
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
  store.objects.set(`${seriesPrefix('gfs', B)}/index.json`, Uint8Array.of(1));
  expect(await writeWindSeries(store, 'gfs')).toMatchObject({ status: 'present', deleted: 1 });
});

it('carries on from what a stopped run left, and writes no index over a published object that changed', async () => {
  const store = new Store(), prefix = seriesPrefix('gfs', A);
  publish(store, A);
  await writeWindSeries(store, 'gfs');
  const whole = new Map(store.objects);
  for (const key of [`${prefix}/index.json`, `${prefix}/fine/1/0-1.bin`, `${prefix}/lift-2/2/0.idx`]) store.objects.delete(key);
  expect(await writeWindSeries(store, 'gfs')).toMatchObject({ status: 'written', objects: 17 });
  expect(store.objects).toEqual(whole);
  // An object that is not the build's bytes is never replaced or indexed.
  store.objects.delete(`${prefix}/index.json`);
  store.objects.get(`${prefix}/fine/0/0-0.bin`)![0]! ^= 1;
  await expect(writeWindSeries(store, 'gfs')).rejects.toThrow('hash mismatch');
  expect(store.objects.has(`${prefix}/index.json`)).toBe(false);

  const changed = new Store();
  publish(changed, A);
  changed.objects.get(`builds/gfs/${A}/map-data/f13/fine-0.bin`)![0]! ^= 1;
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
  none.objects.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: A, retained: [{ buildId: A, manifestKey: 'm', cycle: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-09T00:00:00.000Z' }] }));
  expect(await writeWindSeries(none, 'gfs')).toMatchObject({ status: 'unavailable', reason: 'build has no map data' });
  expect([...none.objects.keys(), ...differing.objects.keys()].some(key => key.startsWith('series/'))).toBe(false);
  expect(await writeWindSeries(new Store(), 'gfs')).toMatchObject({ status: 'unavailable', reason: 'no published build' });
});

it('copies a named retained build, keeps the latest other retained id, and deletes nothing for an unknown id', async () => {
  const store = new Store();
  publish(store, A);
  publish(store, C, [B, A]);
  const root = store.objects.get(`builds/gfs/${A}/map-data.json`)!;
  const pointer = JSON.parse(new TextDecoder().decode(store.objects.get('catalog/gfs/latest.json')!)) as { retained: { buildId: string; mapData?: { sha256: string; bytes: number } }[] };
  pointer.retained.find(item => item.buildId === A)!.mapData = { sha256: sha(root), bytes: root.length };
  store.objects.set('catalog/gfs/latest.json', json(pointer));
  store.objects.set(`${seriesPrefix('gfs', B)}/index.json`, Uint8Array.of(1));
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
  const rootB = store.objects.get(`builds/gfs/${B}/map-data.json`)!;
  const entry = (id: string) => ({
    buildId: id, manifestKey: `builds/gfs/${id}/manifest.json`, cycle: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-09T00:00:00.000Z',
    ...(id === B ? { mapData: { sha256: sha(rootB), bytes: rootB.length } } : {})
  });
  const pointer = { version: 1 as const, model: 'gfs' as const, latestBuildId: A, retained: [A, B, C].map(entry) };
  expect(seriesKept(pointer, B)).toEqual(new Set([A, B, C]));
  store.objects.set('catalog/gfs/latest.json', json(pointer));
  store.objects.set(`${seriesPrefix('gfs', Z)}/index.json`, Uint8Array.of(1));
  store.objects.set(`${seriesPrefix('gfs', Z)}/fine/0/0-0.bin`, Uint8Array.of(2));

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
    store.objects.set(`${seriesPrefix('gfs', id)}/index.json`, Uint8Array.of(1));
    store.objects.set(`${seriesPrefix('gfs', id)}/fine/0/0.idx`, Uint8Array.of(2));
    store.objects.set(`${seriesPrefix('gfs', id)}/fine/0/0-0.bin`, Uint8Array.of(3));
  };
  const held = (store: Store, id: string) => [...store.objects.keys()].filter(key => key.startsWith(`${seriesPrefix('gfs', id)}/`)).length;

  // Forward publication B -> D during copy(B).
  const forward = new Store();
  publish(forward, B, [A]);
  seedSeries(forward, Z);
  let mutated = false;
  forward.onPut = key => {
    if (mutated || !key.startsWith(`${seriesPrefix('gfs', B)}/`)) return;
    mutated = true;
    forward.objects.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: D, retained: [D, B, A].map(entry) }));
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
  rollback.onPut = key => {
    if (mutated || !key.startsWith(`${seriesPrefix('gfs', C)}/`)) return;
    mutated = true;
    rollback.objects.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: A, retained: [C, B, A].map(entry) }));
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
  removed.onPut = key => {
    if (mutated || !key.startsWith(`${seriesPrefix('gfs', B)}/`)) return;
    mutated = true;
    removed.objects.delete('catalog/gfs/latest.json');
  };
  expect(await writeWindSeries(removed, 'gfs')).toMatchObject({ status: 'written', buildId: B, deleted: 0 });
  expect([held(removed, Z), held(removed, B)]).toEqual([3, 17]);
  expect(removed.deletedBatches).toEqual([]);
});
