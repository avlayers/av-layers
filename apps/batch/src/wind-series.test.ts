import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { seriesPrefix, windSeriesSchema } from '@av/contracts/wind-series';
import { TerrainTestStorage } from '../../../tests/terrain-fixtures.js';
import { writeWindSeries } from './wind-series.js';

// Two chunks a part, so a three-chunk page splits.
vi.mock('@av/contracts/wind-series', async importOriginal => ({ ...await importOriginal<typeof import('@av/contracts/wind-series')>(), seriesPartSlots: () => 2 }));

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
class Store extends TerrainTestStorage {
  metadata = new Map<string, Record<string, string>>();
  override async head(key: string) { const item = await super.head(key); return item ? { ...item, metadata: this.metadata.get(key) } : null; }
  override async put(key: string, bytes: Uint8Array, condition: { ifMatch?: string; ifNoneMatch?: '*' }, _type?: string, _md5?: string, metadata?: Record<string, string>) {
    await super.put(key, bytes, condition);
    if (metadata) this.metadata.set(key, metadata);
  }
}
const FRAMES = 14, KINDS = [{ kind: 'fine', chunkBytes: 8, counts: [3] }, { kind: 'lift-2', chunkBytes: 4, counts: [2] }, { kind: 'wind', chunkBytes: 6, counts: [1] }];
/** The byte every chunk of a frame is filled with, so a copied cell names its source. */
const fill = (kind: number, frame: number, chunk: number) => kind * 64 + frame * 4 + chunk;

/** Publishes `buildId` as the model's latest build with synthetic map data. */
function publish(store: Store, buildId: string, retained: string[] = [], change?: (frame: number, descriptor: Record<string, unknown>) => void) {
  const prefix = `builds/gfs/${buildId}`, frames = Array.from({ length: FRAMES }, (_, frame) => {
    const shards = KINDS.map(({ kind, chunkBytes, counts }, k) => counts.map((count, page) => {
      const bytes = new Uint8Array(count * chunkBytes).map((_, i) => fill(k, frame, Math.floor(i / chunkBytes)));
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
const A = '20261201T000000Z-a', B = '20261201T060000Z-b', C = '20261201T120000Z-c';

it('stores every chunk but native wind with a window of frames side by side, under digests the index names', async () => {
  const store = new Store();
  publish(store, A);
  const outcome = await writeWindSeries(store, 'gfs'), prefix = seriesPrefix('gfs', A);
  // fine: 2 windows × (2 parts + digests); lift: 2 windows × (1 part + digests); the index.
  expect(outcome).toMatchObject({ status: 'written', buildId: A, objects: 11, deleted: 0 });
  const index = windSeriesSchema.parse(JSON.parse(Buffer.from(store.objects.get(`${prefix}/index.json`)!).toString()));
  expect(index.frames).toHaveLength(FRAMES);
  expect(index.kinds.map(kind => [kind.kind, kind.chunkBytes, kind.pages.map(page => page.count)])).toEqual([['fine', 8, [3]], ['lift-2', 4, [2]]]);
  for (const [k, { kind, chunkBytes, pages }] of index.kinds.entries()) for (const [w, window] of pages[0]!.windows.entries()) {
    const held = w ? FRAMES - 12 : 12, bytes = Buffer.concat(window.parts.map((part, i) => {
      const object = store.objects.get(`${prefix}/${kind}/${w}/0-${i}.bin`)!;
      expect({ sha256: sha(object), bytes: object.length }).toEqual(part);
      expect(store.metadata.get(`${prefix}/${kind}/${w}/0-${i}.bin`)).toEqual({ sha256: part.sha256 });
      return object;
    }));
    expect(window.parts.map(part => part.bytes / (held * chunkBytes))).toEqual(kind === 'fine' ? [2, 1] : [2]);
    // Chunk-major, then frame: each cell is its source chunk.
    expect([...bytes]).toEqual(Array.from({ length: bytes.length }, (_, i) => fill(k, w * 12 + Math.floor(i / chunkBytes) % held, Math.floor(i / (chunkBytes * held)))));
    const digests = store.objects.get(`${prefix}/${kind}/${w}/0.idx`)!;
    expect(sha(digests)).toBe(window.indexSha256);
    expect(Buffer.from(digests.subarray(32, 64)).toString('hex')).toBe(sha(bytes.subarray(held * chunkBytes, 2 * held * chunkBytes)));
  }
  expect([...store.objects.keys()].some(key => key.startsWith(prefix) && key.includes('wind'))).toBe(false);
  // A second run finds the copy whole and reads no map data.
  store.gets = [];
  expect(await writeWindSeries(store, 'gfs')).toMatchObject({ status: 'present', objects: 0 });
  expect(store.gets).toEqual(['catalog/gfs/latest.json']);
});

it('keeps the copies of the latest build and the retained one before it', async () => {
  const store = new Store();
  for (const [id, retained] of [[A, []], [B, [A]], [C, [B, A]]] as const) { publish(store, id, [...retained]); await writeWindSeries(store, 'gfs'); }
  const held = (id: string) => [...store.objects.keys()].filter(key => key.startsWith(`${seriesPrefix('gfs', id)}/`)).length;
  expect([held(A), held(B), held(C)]).toEqual([0, 11, 11]);
  // Rolled back to A, with C still retained: A is copied, C is the build before it, B goes.
  publish(store, A, [C, B]);
  expect(await writeWindSeries(store, 'gfs')).toMatchObject({ status: 'written', deleted: 11 });
  expect([held(A), held(B), held(C)]).toEqual([11, 0, 11]);
});

it('replaces what a failed attempt left, and writes nothing over a published object that changed', async () => {
  const store = new Store(), prefix = seriesPrefix('gfs', A);
  publish(store, A);
  store.objects.set(`${prefix}/fine/0/0-0.bin`, Uint8Array.of(1));
  store.objects.set(`${prefix}/stray`, Uint8Array.of(1));
  await writeWindSeries(store, 'gfs');
  expect(store.objects.has(`${prefix}/stray`)).toBe(false);
  expect(store.objects.get(`${prefix}/fine/0/0-0.bin`)).toHaveLength(2 * 12 * 8);

  const changed = new Store();
  publish(changed, A);
  changed.objects.get(`builds/gfs/${A}/map-data/f13/fine-0.bin`)![0]! ^= 1;
  await expect(writeWindSeries(changed, 'gfs')).rejects.toThrow('Published object missing or changed');
  expect(changed.objects.has(`${prefix}/index.json`)).toBe(false);
});

it('writes no copy of a build without map data or whose frames differ in layout', async () => {
  const differing = new Store();
  publish(differing, A, [], (frame, descriptor) => { if (frame === 3) (descriptor.lift as Array<{ shards: Array<{ count: number }> }>)[0]!.shards[0]!.count = 1; });
  expect(await writeWindSeries(differing, 'gfs')).toMatchObject({ status: 'unavailable', reason: 'frame layouts differ' });
  const none = new Store();
  publish(none, A);
  none.objects.set('catalog/gfs/latest.json', json({ version: 1, model: 'gfs', latestBuildId: A, retained: [{ buildId: A, manifestKey: 'm', cycle: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-09T00:00:00.000Z' }] }));
  expect(await writeWindSeries(none, 'gfs')).toMatchObject({ status: 'unavailable', reason: 'build has no map data' });
  expect([...none.objects.keys(), ...differing.objects.keys()].some(key => key.startsWith('series/'))).toBe(false);
  expect(await writeWindSeries(new Store(), 'gfs')).toMatchObject({ status: 'unavailable', reason: 'no published build' });
});
