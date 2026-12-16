import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { ManifestV5 } from '@av/contracts';
import { OFFLINE_PRODUCT } from '@av/contracts/fixture-product';
import { seriesPlaneBytes, seriesPrefix, untransposeSeriesWindow, windSeriesLayoutSchema } from '@av/contracts/wind-series';
import { createApp } from '../src/index';
import { apiRequest, bodyOf, encodeJson, limiter, workerEnv } from './api-env';

// The fixture build holds two frames and a dozen overview chunks: windows of one frame and parts of five chunks give it
// two windows and three parts.
// A second copy is written with windows of three: one short window holding both frames of a chunk.
const sizes = vi.hoisted(() => ({ window: 1 }));
vi.mock('@av/contracts/wind-series', async importOriginal => ({ ...await importOriginal<typeof import('@av/contracts/wind-series')>(), seriesPartSlots: () => 5, seriesWindow: () => sizes.window }));

type Local = { root: string; manifest: ManifestV5; dispose(): Promise<void> };
type Stored = { objects: Map<string, Uint8Array>; metadata: Map<string, Record<string, string>> };
let fixture: { copy(): Promise<Local>; dispose(): Promise<void> }, local: Local, stored: Stored, wide: Stored, prefix: string;
beforeAll(async () => {
  const fixturePath = '../../../scripts/fixtures/offline-preview.js', dataPath = '../../batch/src/wind-data.js', seriesPath = '../../batch/src/wind-series.js', storePath = '../../../tests/terrain-fixtures.js';
  fixture = await (await import(fixturePath) as { offlinePreviewFixture(): Promise<typeof fixture> }).offlinePreviewFixture();
  local = await fixture.copy();
  const numeric = await (await import(dataPath) as { localWindData(root: string, manifest: ManifestV5): Promise<{ reference: { bytes: number; sha256: string }; objects: Array<{ key: string; sha256: string }> }> }).localWindData(local.root, local.manifest);
  const { TerrainTestStorage } = await import(storePath) as { TerrainTestStorage: new () => { objects: Map<string, Uint8Array>; head(key: string): Promise<object | null>; put(key: string, bytes: Uint8Array, condition: object): Promise<void> } };
  // The published build as the batch store holds it, with the metadata uploads carry.
  const metadata = new Map<string, Record<string, string>>(), store = new (class extends TerrainTestStorage {
    override async head(key: string) { const item = await super.head(key); return item ? { ...item, metadata: metadata.get(key) } : null; }
    override async put(key: string, bytes: Uint8Array, condition: object, _type?: string, _md5?: string, meta?: Record<string, string>) { await super.put(key, bytes, condition); if (meta) metadata.set(key, meta); }
  })();
  const { model, buildId, cycle, expiresAt } = local.manifest, manifestKey = `builds/${model}/${buildId}/manifest.json`;
  for (const { key, sha256 } of numeric.objects) { store.objects.set(key, new Uint8Array(await readFile(join(local.root, key)))); metadata.set(key, { sha256 }); }
  store.objects.set(`catalog/${model}/latest.json`, encodeJson({ version: 1, model, latestBuildId: buildId, retained: [{ buildId, manifestKey, cycle, expiresAt, mapData: numeric.reference }] }));
  store.objects.set(manifestKey, encodeJson(local.manifest));
  const { writeWindSeries } = await import(seriesPath) as { writeWindSeries(store: unknown, model: string): Promise<{ status: string }> };
  expect(await writeWindSeries(store, model)).toMatchObject({ status: 'written' });
  stored = { objects: new Map(store.objects), metadata: new Map(metadata) };
  prefix = seriesPrefix(model, buildId);
  for (const key of store.objects.keys()) if (key.startsWith('series/')) store.objects.delete(key);
  sizes.window = 3;
  expect(await writeWindSeries(store, model)).toMatchObject({ status: 'written' });
  wide = { objects: store.objects, metadata };
}, 120_000);
afterAll(async () => { await local?.dispose(); await fixture?.dispose(); });

/** An API over the stored objects, `changed` applied to each object read. */
function serving(objects = stored.objects, changed?: (key: string, bytes: Uint8Array) => Uint8Array, metadata = stored.metadata) {
  const get = vi.fn(async (key: string, options?: { range?: { offset: number; length: number } }) => {
    const file = objects.get(key), range = options?.range;
    if (!file) return null;
    const bytes = Uint8Array.from(range ? file.subarray(range.offset, range.offset + range.length) : file);
    return { size: file.length, ...(range ? { range } : {}), customMetadata: metadata.get(key), body: bodyOf(changed?.(key, bytes) ?? bytes) };
  });
  const app = createApp({ products: { [local.manifest.model]: OFFLINE_PRODUCT } }), env = workerEnv({ get }, { NUMERIC_RATE_LIMITER: limiter(), AV_RESPONSE_CACHE: 'off' });
  const runs = `/v1/models/${local.manifest.model}/runs/${local.manifest.buildId}`;
  return { get, call: (path: string) => app.fetch(apiRequest(`${runs}${path}`, {}, { ip: '192.0.2.10' }), env, { waitUntil() {} } as never) };
}
const bytesOf = async (res: Response) => { expect(res.status, await res.clone().text()).toBe(200); return new Uint8Array(await res.arrayBuffer()); };

it('serves a chunk of the series copy as the frames a download would read one by one', async () => {
  const { call, get } = serving(), layout = windSeriesLayoutSchema.parse(await (await call('/series')).json());
  expect(layout.frames).toEqual(local.manifest.frames.map(frame => frame.id));
  for (const { kind, chunkBytes, chunks, window: size } of layout.kinds) for (const chunk of new Set([0, chunks - 1])) {
    const windows = Math.ceil(layout.frames.length / size), series: number[] = [], frames: number[] = [];
    for (let window = 0; window < windows; window++) series.push(...await bytesOf(await call(`/series/pack?runs=${kind}:${window}:${chunk}`)));
    for (const frame of layout.frames) frames.push(...await bytesOf(await call(`/data/${frame}/${kind}/${chunk}`)));
    expect(series.length, kind).toBe(layout.frames.length * chunkBytes);
    expect(series, kind).toEqual(frames);
  }
  expect(layout.kinds.map(kind => kind.kind)).toEqual(expect.arrayContaining(['fine', 'lift-2', 'overview-2']));
  expect(layout.kinds.some(kind => kind.kind === 'wind')).toBe(false);
  const res = await call('/series/pack?runs=fine:0:0');
  expect(res.headers.get('content-encoding')).toBe('gzip');
  expect(res.headers.get('cloudflare-cdn-cache-control')).toContain('must-revalidate');
  expect(get.mock.calls.some(([key]) => key.startsWith(`${prefix}/`) && key.includes('wind'))).toBe(false);
});

it('serves a short window as the frames it holds', async () => {
  const { call } = serving(wide.objects, undefined, wide.metadata), layout = windSeriesLayoutSchema.parse(await (await call('/series')).json());
  expect(layout.frames.length).toBeLessThan(3);
  for (const { kind, window, chunks } of layout.kinds) {
    expect(window).toBe(3);
    const frames: number[] = [];
    for (const chunk of [0, chunks - 1]) for (const frame of layout.frames) frames.push(...await bytesOf(await call(`/data/${frame}/${kind}/${chunk}`)));
    expect([...await bytesOf(await call(`/series/pack?runs=${kind}:0:0,${kind}:0:${chunks - 1}`))], kind).toEqual(frames);
    expect((await call(`/series/pack?runs=${kind}:1:0`)).status).toBe(404);
  }
});

it('serves plane order as a lossless transpose of the stored window', async () => {
  const { call } = serving(wide.objects, undefined, wide.metadata), layout = windSeriesLayoutSchema.parse(await (await call('/series')).json());
  for (const kind of layout.kinds) {
    const frame = await bytesOf(await call(`/series/pack?runs=${kind.kind}:0:0`));
    const named = await bytesOf(await call(`/series/pack?runs=${kind.kind}:0:0&order=frame`));
    const planeRes = await call(`/series/pack?runs=${kind.kind}:0:0&order=plane`);
    const plane = await bytesOf(planeRes);
    expect([...named], kind.kind).toEqual([...frame]);
    const frames = frame.length / kind.chunkBytes, planes = seriesPlaneBytes(kind.kind);
    expect([...(planes ? untransposeSeriesWindow(plane, frames, planes) : plane)], kind.kind).toEqual([...frame]);
    expect((await call(`/series/pack?runs=${kind.kind}:0:0&order=frame`)).headers.get('etag')).toBe((await call(`/series/pack?runs=${kind.kind}:0:0`)).headers.get('etag'));
    expect(planeRes.headers.get('etag')).not.toBe((await call(`/series/pack?runs=${kind.kind}:0:0`)).headers.get('etag'));
  }
  expect((await call('/series/pack?runs=fine:0:0&order=cell')).status).toBe(400);
});

it('joins runs in the order asked, one range read a run', async () => {
  const { call, get } = serving(), layout = windSeriesLayoutSchema.parse(await (await call('/series')).json());
  const overview = layout.kinds.find(kind => kind.kind === 'overview-2')!;
  expect(overview.chunks).toBeGreaterThanOrEqual(4);
  const one = async (chunk: number) => [...await bytesOf(await call(`/series/pack?runs=overview-2:0:${chunk}`))];
  const parts = [await one(2), await one(3), await one(0), await one(0)];
  get.mockClear();
  expect([...await bytesOf(await call('/series/pack?runs=overview-2:0:2-3,overview-2:0:0,overview-2:0:0'))]).toEqual(parts.flat());
  // Chunks 2 to 3 in one read; the repeated chunk is read once and shared.
  const ranges = () => get.mock.calls.filter(([key, options]) => key.endsWith('.bin') && options?.range).map(([key, options]) => `${key.split('/').at(-1)} ${options!.range!.offset / parts[0]!.length}+${options!.range!.length / parts[0]!.length}`).sort();
  expect(ranges()).toEqual(['0-0.bin 0+1', '0-0.bin 2+2']);
  // A run across part objects is a read of each, in the second window as in the first.
  const across = [await one(3), await one(4), await one(5), await one(11)];
  expect([...await bytesOf(await call('/series/pack?runs=overview-2:0:3-5,overview-2:0:11'))]).toEqual(across.flat());
  get.mockClear();
  const later = await bytesOf(await call('/series/pack?runs=overview-2:1:3-5,overview-2:1:11'));
  expect(ranges()).toEqual(['0-0.bin 3+2', '0-1.bin 0+1', '0-2.bin 1+1']);
  expect(get.mock.calls.every(([key]) => !key.startsWith('series/') || key.includes('/overview-2/1/'))).toBe(true);
  // Kinds and windows in turn, joined as asked.
  const lift = async (window: number) => [...await bytesOf(await call(`/series/pack?runs=lift-2:${window}:0`))];
  expect([...await bytesOf(await call('/series/pack?runs=lift-2:1:0,overview-2:0:3,lift-2:0:0'))]).toEqual([await lift(1), across[0]!, await lift(0)].flat());
  const frame = async (chunk: number) => [...await bytesOf(await call(`/data/${layout.frames[1]}/overview-2/${chunk}`))];
  expect([...later]).toEqual([await frame(3), await frame(4), await frame(5), await frame(11)].flat());
});

it('refuses requests it cannot name and answers 404 for what the copy lacks', async () => {
  const { call } = serving(), layout = windSeriesLayoutSchema.parse(await (await call('/series')).json()), fine = layout.kinds.find(kind => kind.kind === 'fine')!;
  for (const runs of ['wind:0:0', 'fines:0:0', 'fine:00:0', 'fine:1000:0', 'fine:x:0', 'fine:0', '', 'fine:0:1-0', 'fine:0:0-512', 'fine:0:0;lift-2:0:0', 'fine:0:0&x=1', Array.from({ length: 33 }, () => 'fine:0:0').join()]) expect((await call(`/series/pack?runs=${runs}`)).status, runs).toBe(400);
  for (const path of ['/series/pack', '/series?x=1']) expect((await call(path)).status, path).toBe(400);
  for (const runs of [`fine:0:${fine.chunks}`, `fine:${Math.ceil(layout.frames.length / fine.window)}:0`, 'lift-3:0:0', 'fine:0:0,lift-3:0:0']) expect((await call(`/series/pack?runs=${runs}`)).status, runs).toBe(404);
  // More than a frame pack may hold.
  const most = Math.floor(512 * 1024 / (Math.min(fine.window, layout.frames.length) * fine.chunkBytes));
  if (fine.chunks > most) expect((await call(`/series/pack?runs=fine:0:0-${most}`)).status).toBe(400);
});

it('answers 404 without a copy, after a copy is removed, and 503 for a copy that is not the build\'s', async () => {
  const without = new Map([...stored.objects].filter(([key]) => !key.startsWith('series/')));
  for (const path of ['/series', '/series/pack?runs=fine:0:0']) {
    const res = await serving(without).call(path);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ title: 'unknown-resource' });
    expect(res.headers.get('cache-control')).toBe('no-store');
  }
  // The index was read, then the copy went: parts and digests answer as absent.
  const going = new Map(stored.objects), live = serving(going);
  expect((await live.call('/series')).status).toBe(200);
  expect((await live.call('/series/pack?runs=overview-2:0:0')).status).toBe(200);
  for (const key of going.keys()) if (key.startsWith('series/')) going.delete(key);
  // A part whose digests this isolate still holds, and a kind it never read.
  expect((await live.call('/series/pack?runs=overview-2:0:1')).status).toBe(404);
  expect((await live.call('/series/pack?runs=lift-2:0:0')).status).toBe(404);

  expect((await serving(stored.objects, (key, bytes) => { if (key.endsWith('fine/0/0-0.bin')) bytes[0]! ^= 1; return bytes; }).call('/series/pack?runs=fine:0:0')).status).toBe(503);
  expect((await serving(stored.objects, (key, bytes) => { if (key.endsWith('fine/0/0.idx')) bytes[0]! ^= 1; return bytes; }).call('/series/pack?runs=fine:0:0')).status).toBe(503);
  const other = new Map(stored.objects), index = JSON.parse(Buffer.from(other.get(`${prefix}/index.json`)!).toString()) as { mapData: { sha256: string }; kinds: Array<{ kind: string; pages: unknown[] }> };
  index.mapData.sha256 = 'b'.repeat(64);
  other.set(`${prefix}/index.json`, encodeJson(index));
  expect((await serving(other).call('/series')).status).toBe(503);

  // Serves a large v6 series index whose structural tokens exceed the 8,192 default metadata cap.
  const large = new Map(stored.objects), largeIndex = JSON.parse(Buffer.from(large.get(`${prefix}/index.json`)!).toString()) as { kinds: Array<{ kind: string; pages: unknown[] }> };
  const sampleOverview = largeIndex.kinds.find(kind => kind.kind === 'overview-2')!;
  while (JSON.stringify(largeIndex).replace(/"[^"]*"/g, '').replace(/[^[\]{},:]/g, '').length <= 9_000) {
    sampleOverview.pages.push(sampleOverview.pages[0]!);
  }
  large.set(`${prefix}/index.json`, encodeJson(largeIndex));
  expect((await serving(large).call('/series')).status).toBe(200);
});
