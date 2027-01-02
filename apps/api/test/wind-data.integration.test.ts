import { waitFor } from '~tests/wait-for.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { modelPointerSchema, storedModelPointerSchema, type ManifestV5 } from '@av/contracts';
import { STATUS_OUTSIDE } from '@av/contracts/layers';
import { decodePackedWindChunk } from '@av/records/wind';
import { WIND_HEADER_BYTES, WIND_VECTOR_BYTES, windColumnBytes, FINE_CELL, FINE_CELL_OUTPUT, WIND_FINE_TILE_SIZE, windFrameLayout, frameLayoutSchema, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE, WIND_FINE_CELL_BYTES, WIND_FRAME_VERSION, WIND_OVERVIEW_CHUNK_BYTES, WIND_OVERVIEW_MODES } from '@av/contracts/wind-data';
import { OFFLINE_PRODUCT } from '@av/contracts/fixture-product';
import { createApp } from '../src/index';
import * as windData from '../src/wind-data';
import { frameLayout, windChunk, windFrame } from '../src/wind-data';
import { binaryRead, inFlightAllocationBytes, reserveAllocation, reserveOptionalAllocation } from '../src/resources';
import { apiRequest, bodyOf, encodeJson, gate, limiter, r2Object, requestMetrics, waitContext, workerEnv } from './api-env';

type Local = { root: string; manifest: ManifestV5; dispose(): Promise<void> };
type Numeric = { reference: { bytes: number; sha256: string }; objects: Array<{ key: string; sha256: string; bytes: number }> };
let fixture: { copy(): Promise<Local>; dispose(): Promise<void> };
let local: Local;
let numeric: Numeric;
beforeAll(async () => {
  const fixturePath = '../../../scripts/fixtures/offline-preview.js', dataPath = '../../batch/src/wind-data.js';
  const fixtureModule = await import(fixturePath) as { offlinePreviewFixture(): Promise<typeof fixture> };
  const dataModule = await import(dataPath) as { localWindData(root: string, manifest: ManifestV5): Promise<Numeric> };
  fixture = await fixtureModule.offlinePreviewFixture(); local = await fixture.copy(); numeric = await dataModule.localWindData(local.root, local.manifest);
});
afterAll(async () => { await local.dispose(); await fixture.dispose(); });
const ctx = { waitUntil() {} }, signal = new AbortController().signal;
const firstFrame = () => local.manifest.frames[0]!.id;
type Context = Parameters<typeof windChunk>[6];
/** `windChunk` for the first frame of the local build. */
const chunkOf = (source: R2Bucket, kind: string, tile: number, retained: Parameters<typeof windChunk>[2] = entry(), context: Context = ctx, abort = signal) =>
  windChunk(source, local.manifest, retained, firstFrame(), kind, tile, context, abort);
/** `windFrame` for the first frame of the local build. */
const frameOf = (source: R2Bucket, retained: Parameters<typeof windFrame>[2] = entry()) => windFrame(source, local.manifest, retained, firstFrame(), ctx, signal);

function entry() { return { buildId: local.manifest.buildId, manifestKey: `builds/gfs/${local.manifest.buildId}/manifest.json`, cycle: local.manifest.cycle, expiresAt: local.manifest.expiresAt, mapData: numeric.reference }; }
function bucket(corrupt?: string) {
  const reads: Array<{ key: string; length?: number }> = [];
  const get = async (key: string, options?: { range?: { offset: number; length: number } }) => {
    reads.push({ key, length: options?.range?.length });
    const ref = numeric.objects.find(object => object.key === key);
    if (!ref) return null;
    const file = await readFile(join(local.root, key)), range = options?.range;
    const bytes = Uint8Array.from(range ? file.subarray(range.offset, range.offset + range.length) : file);
    if (key.endsWith(corrupt ?? '\0')) bytes[0] ^= 1;
    return { size: file.length, ...(range ? { range } : {}), customMetadata: { sha256: ref.sha256 }, body: bodyOf(bytes) };
  };
  return { reads, get, bucket: { get } as unknown as R2Bucket };
}

type Store = ReturnType<typeof bucket>;
type StoredObject = NonNullable<Awaited<ReturnType<Store['get']>>>;
/** A bucket over `store` whose objects pass through `wrap(object, key, isRange)`. */
const through = (store: Store, wrap: (object: StoredObject, key: string, range: boolean) => unknown) => ({ get: async (...args: Parameters<Store['get']>) => {
  const object = await store.get(...args);
  return object ? wrap(object, args[0], Boolean(args[1]?.range)) : object;
} }) as unknown as R2Bucket;
/** `object` whose body is released to the reader only after `release`. */
const heldBody = (object: StoredObject, release: Promise<void>, done = () => {}) => ({ ...object, body: new ReadableStream<Uint8Array>({ async start(controller) {
  await release;
  const reader = object.body.getReader();
  try { for (;;) { const next = await reader.read(); if (next.done) break; controller.enqueue(next.value); } controller.close(); }
  finally { reader.releaseLock(); done(); }
} }) });
/** `object` with its first byte flipped. */
const flipped = async (object: StoredObject) => {
  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
  bytes[0] ^= 1;
  return { ...object, body: bodyOf(bytes) };
};
const rangeReads = (store: Store) => store.reads.filter(read => read.length);

it('keeps mapData in stored pointers and projects the public v5 pointer unchanged', () => {
  const old = { version: 1, model: 'gfs', latestBuildId: local.manifest.buildId, retained: [{ ...entry(), mapData: undefined }] };
  const newer = { ...old, retained: [entry()] };
  expect(storedModelPointerSchema.parse(old).retained[0].mapData).toBeUndefined();
  expect(storedModelPointerSchema.parse(newer).retained[0].mapData).toEqual(numeric.reference);
  expect(modelPointerSchema.parse(newer)).toEqual(modelPointerSchema.parse(old));
});

it('serves authenticated bounded chunks and rejects absent references and bad digests', async () => {
  const frame = local.manifest.frames[0].id, store = bucket();
  const result = await frameOf(store.bucket);
  expect(result.descriptor.frame).toBe(frame);
  expect(result.descriptor.version).toBe(WIND_FRAME_VERSION);
  expect((await chunkOf(store.bucket, 'fine', 0)).length).toBe(64 * 64 * WIND_FINE_CELL_BYTES);
  expect((await chunkOf(store.bucket, 'wind', 0)).length).toBeLessThanOrEqual(256 * 1024);
  expect(rangeReads(store).every(read => read.length! <= 256 * 1024)).toBe(true);
  await expect(frameOf(store.bucket, { ...entry(), mapData: undefined })).rejects.toMatchObject({ status: 409 });
  await expect(chunkOf(bucket('wind-0.bin').bucket, 'wind', 0)).rejects.toMatchObject({ status: 503 });
  await expect(chunkOf(bucket('wind-0.idx').bucket, 'wind', 0)).rejects.toMatchObject({ status: 503 });
  await expect(frameOf(bucket('map-data.json').bucket)).rejects.toMatchObject({ status: 503 });
});

it('serves one checksum-free layout for a build whose frames share it', async () => {
  const store = bucket(), frames = local.manifest.frames.slice(0, local.manifest.mapFrameCount ?? local.manifest.frames.length);
  expect(frames.length).toBeGreaterThan(1);
  const layoutBytes = await frameLayout(store.bucket, local.manifest, entry(), ctx, signal);
  const layoutReads = store.reads.slice();
  const layout = frameLayoutSchema.parse(JSON.parse(new TextDecoder().decode(layoutBytes)));
  for (const frame of frames) expect(windFrameLayout((await windFrame(store.bucket, local.manifest, entry(), frame.id, ctx, signal)).descriptor)).toEqual(layout);
  expect(JSON.stringify(layout)).not.toMatch(/sha256|"frame"/);
  expect(numeric.objects.some(object => object.key.endsWith('/map-data/layout.json'))).toBe(true);
  // One root + one layout payload; no per-frame descriptor fan-out.
  expect(layoutReads.filter(read => read.key.endsWith('/map-data.json'))).toHaveLength(1);
  expect(layoutReads.filter(read => read.key.endsWith('/map-data/layout.json'))).toHaveLength(1);
  expect(layoutReads.filter(read => /\/map-data\/[^/]+\.json$/.test(read.key) && !read.key.endsWith('/layout.json'))).toHaveLength(0);
  await expect(frameLayout(store.bucket, local.manifest, { ...entry(), mapData: undefined }, ctx, signal)).rejects.toMatchObject({ status: 409 });
});

it('returns 404 for heterogeneous layouts', async () => {
  const rootKey = numeric.objects.find(object => object.key.endsWith('/map-data.json'))!.key;
  const root = JSON.parse(new TextDecoder().decode(await readFile(join(local.root, rootKey)))) as { frames: unknown[] };
  const objects = numeric.objects.filter(object => !object.key.endsWith('/map-data/layout.json') && !object.key.endsWith('/map-data.json'));
  const body = new TextEncoder().encode(JSON.stringify({ ...root, layout: 'heterogeneous' }));
  const { createHash } = await import('node:crypto');
  const mapData = { bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') };
  const get = async (key: string, options?: { range?: { offset: number; length: number } }) => {
    if (key === rootKey) return { size: mapData.bytes, customMetadata: { sha256: mapData.sha256 }, body: bodyOf(body) };
    const ref = objects.find(object => object.key === key);
    if (!ref) return null;
    const file = await readFile(join(local.root, key));
    const range = options?.range, bytes = Uint8Array.from(range ? file.subarray(range.offset, range.offset + range.length) : file);
    return { size: file.length, ...(range ? { range } : {}), customMetadata: { sha256: ref.sha256 }, body: bodyOf(bytes) };
  };
  await expect(frameLayout({ get } as unknown as R2Bucket, { ...local.manifest, mapData }, { ...entry(), mapData }, ctx, signal))
    .rejects.toMatchObject({ status: 404, code: 'unknown-resource' });
});

it('rechecks frame order when the layout reuses a root parsed for a frame', async () => {
  const store = bucket(), frames = [...local.manifest.frames];
  await frameOf(store.bucket);
  const parseSpy = vi.spyOn(JSON, 'parse');
  try {
    [frames[0], frames[1]] = [frames[1]!, frames[0]!];
    await expect(frameLayout(store.bucket, { ...local.manifest, frames }, entry(), ctx, signal))
      .rejects.toMatchObject({ status: 503, code: 'publication-invalid', message: 'Wind descriptor identity mismatch' });
    expect(parseSpy).not.toHaveBeenCalled();
  } finally { parseSpy.mockRestore(); }
  await frameLayout(store.bucket, local.manifest, entry(), ctx, signal);
  expect(store.reads.filter(read => read.key.endsWith('/map-data.json'))).toHaveLength(1);
});

it('binds shared layouts to the manifest and rechecks expiry after reading', async () => {
  const store = bucket(), retained = entry();
  const mismatched = { ...local.manifest, mapData: { ...numeric.reference, sha256: '0'.repeat(64) } };
  await expect(frameLayout(store.bucket, mismatched, retained, ctx, signal)).rejects.toMatchObject({ status: 503, code: 'publication-invalid' });
  expect(store.reads).toHaveLength(0);
  const now = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  retained.expiresAt = new Date(now + 1000).toISOString();
  const shared = through(store, (object, key) => {
    if (key.endsWith('/layout.json')) clock.mockReturnValue(now + 1001);
    return object;
  });
  try {
    await expect(frameLayout(shared, local.manifest, retained, ctx, signal)).rejects.toMatchObject({ status: 404 });
    clock.mockReturnValue(now);
    await frameLayout(store.bucket, local.manifest, retained, ctx, signal);
    const aborted = AbortSignal.abort();
    await expect(frameLayout(store.bucket, local.manifest, retained, ctx, aborted)).rejects.toMatchObject({ name: 'AbortError' });
    clock.mockReturnValue(now + 1001);
    await expect(frameLayout(store.bucket, local.manifest, retained, ctx, signal)).rejects.toMatchObject({ status: 404 });
  } finally { clock.mockRestore(); }
});

it('serves verified overview ranges and rejects unknown levels without reading payloads', async () => {
  const store = bucket();
  const result = await frameOf(store.bucket);
  expect(result.descriptor.overview?.[0].stride).toBe(2);
  const chunk = await chunkOf(store.bucket, 'overview-2', 0);
  expect(chunk.length).toBe(WIND_OVERVIEW_CHUNK_BYTES);
  expect(rangeReads(store)).toEqual([expect.objectContaining({ key: expect.stringMatching(/overview-2-0\.bin$/), length: chunk.length })]);
  // The last height's chunk sits past the first height's tiles in the same level.
  const last = result.descriptor.overview![0].shards.reduce((total, shard) => total + shard.count, 0) - 1;
  expect(last).toBeGreaterThanOrEqual(WIND_OVERVIEW_MODES - 1);
  const lift = await chunkOf(store.bucket, 'overview-2', last);
  expect(lift.length).toBe(WIND_OVERVIEW_CHUNK_BYTES);
  expect(Buffer.compare(lift, chunk)).not.toBe(0);
  await expect(chunkOf(store.bucket, 'overview-2', last + 1)).rejects.toMatchObject({ status: 404 });
  const reads = store.reads.length;
  for (const [kind, tile] of [['overview-3', 0], ['overview-2', 1_000_000], ['unknown', 0]] as const) {
    await expect(chunkOf(store.bucket, kind, tile)).rejects.toMatchObject({ status: 404, code: 'unknown-resource' });
  }
  expect(store.reads).toHaveLength(reads);
  for (const suffix of ['overview-2-0.bin', 'overview-2-0.idx']) {
    await expect(chunkOf(bucket(suffix).bucket, 'overview-2', 0)).rejects.toMatchObject({ status: 503, code: 'publication-invalid' });
  }
});

it('serves verified lift levels and rejects strides the frame does not list', async () => {
  const store = bucket();
  const { descriptor } = await frameOf(store.bucket);
  expect(descriptor.lift[0]?.stride).toBe(2);
  const chunk = await chunkOf(store.bucket, 'lift-2', 0);
  expect(chunk.length).toBe(LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES);
  expect(rangeReads(store)).toEqual([expect.objectContaining({ key: expect.stringMatching(/lift-2-0\.bin$/), length: chunk.length })]);
  await expect(chunkOf(store.bucket, 'lift-3', 0)).rejects.toMatchObject({ status: 404, code: 'unknown-resource' });
  await expect(chunkOf(bucket('lift-2-0.bin').bucket, 'lift-2', 0)).rejects.toMatchObject({ status: 503, code: 'publication-invalid' });
});

it('does not return a chunk after retained expiry', async () => {
  const original = local.manifest.expiresAt, retained = entry();
  try {
    retained.expiresAt = new Date(Date.now() - 1).toISOString();
    await expect(chunkOf(bucket().bucket, 'fine', 0, retained)).rejects.toMatchObject({ status: 404 });
  } finally { local.manifest.expiresAt = original; }
});

it('rechecks expiry after a range finishes and refuses warm metadata after expiry', async () => {
  const now = Date.now(), retained = { ...entry(), expiresAt: new Date(now + 1000).toISOString() }, store = bucket();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  let expireOnRange = false;
  const shared = through(store, (object, _key, range) => { if (expireOnRange && range) clock.mockReturnValue(now + 1001); return object; });
  try {
    await frameOf(shared, retained);
    expireOnRange = true;
    await expect(chunkOf(shared, 'wind', 0, retained)).rejects.toMatchObject({ status: 404 });
    const reads = store.reads.length;
    await expect(frameOf(shared, retained)).rejects.toMatchObject({ status: 404 });
    expect(store.reads).toHaveLength(reads);
  } finally { clock.mockRestore(); }
});

it('coalesces cold reads and keeps cached and shared bytes private', async () => {
  const store = bucket(), held = gate();
  const shared = { get: async (...args: Parameters<typeof store.get>) => { await held.released; return store.get(...args); } } as unknown as R2Bucket;
  const pending = Array.from({ length: 24 }, () => chunkOf(shared, 'wind', 0));
  held.release();
  const chunks = await Promise.all(pending);
  expect(store.reads).toHaveLength(4);
  expect(chunks.every(bytes => bytes[0] === chunks[0]![0])).toBe(true);
  chunks[0]![0] ^= 1;
  expect(chunks[0]![0]).not.toBe(chunks[1]![0]);
  const descriptor = await frameOf(shared);
  descriptor.bytes[0] ^= 1;
  expect((await frameOf(shared)).bytes[0]).not.toBe(descriptor.bytes[0]);
  await chunkOf(shared, 'wind', 0);
  expect(store.reads).toHaveLength(5);
  await expect(frameOf(shared, { ...entry(), mapData: { ...numeric.reference, sha256: '0'.repeat(64) } }))
    .rejects.toMatchObject({ status: 503, code: 'publication-invalid' });
});

it('shares the binary read budget and drops canceled queued wind reads', async () => {
  const store = bucket(), held = gate();
  let active = 0, peak = 0, holding = false;
  const enter = () => { active++; peak = Math.max(peak, active); };
  const shared = through(store, (object, _key, range) => {
    if (!holding || !range) return object;
    enter();
    return heldBody(object, held.released, () => { active--; });
  });
  await chunkOf(shared, 'wind', 0);
  await chunkOf(shared, 'fine', 0);
  holding = true;
  const occupied = Array.from({ length: 31 }, (_, i) => binaryRead(shared, `other-${i}`, async () => {
    enter();
    try { await held.released; return Uint8Array.of(1); } finally { active--; }
  }, ctx));
  const canceled = new AbortController(), canceledOwner = new AbortController();
  const pending = Array.from({ length: 12 }, (_, i) => chunkOf(shared, 'wind', 0, entry(), ctx, i === 0 ? canceledOwner.signal : signal));
  const queueContext = { waitUntil: vi.fn() };
  const queued = chunkOf(shared, 'fine', 0, entry(), queueContext, canceled.signal);
  const results = Promise.allSettled([...occupied, ...pending, queued]);
  try {
    await waitFor(() => expect(active).toBe(32));
    await waitFor(() => expect(queueContext.waitUntil).toHaveBeenCalledOnce());
    canceled.abort(new Error('canceled queued chunk'));
    canceledOwner.abort(new Error('canceled waiter'));
    await expect(queued).rejects.toThrow('canceled queued chunk');
    await expect(pending[0]).rejects.toThrow('canceled waiter');
  } finally { held.release(); }
  const settled = await results;
  expect(settled.slice(0, 31).every(result => result.status === 'fulfilled')).toBe(true);
  expect(settled.slice(32, 43).every(result => result.status === 'fulfilled')).toBe(true);
  expect(peak).toBe(32);
  expect(rangeReads(store)).toHaveLength(3);
});

it('applies the owner deadline to stalled wind bodies and permits a retry', async () => {
  const store = bucket(), started = gate(), cancel = vi.fn();
  let stall = false;
  const shared = through(store, (object, _key, range) => {
    if (!stall || !range) return object;
    void object.body.cancel();
    return { ...object, body: new ReadableStream<Uint8Array>({ start() { started.open(); }, cancel }) };
  });
  await chunkOf(shared, 'wind', 0);
  stall = true;
  vi.useFakeTimers();
  try {
    const failure = expect(chunkOf(shared, 'wind', 0)).rejects.toThrow('deadline');
    await started.opened;
    await vi.advanceTimersByTimeAsync(15_001);
    await failure;
    expect(cancel).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
  stall = false;
  expect((await chunkOf(shared, 'wind', 0)).length).toBeGreaterThan(0);
});

it('rejects excess coalesced wind waiters during a burst', async () => {
  const store = bucket(), held = gate();
  let holding = false;
  const shared = through(store, (object, _key, range) => holding && range ? heldBody(object, held.released) : object);
  await chunkOf(shared, 'wind', 0);
  holding = true;
  const metrics = requestMetrics(), context = { waitUntil() {}, metrics };
  const results = Promise.allSettled(Array.from({ length: 206 }, () => chunkOf(shared, 'wind', 0, entry(), context)));
  try { await waitFor(() => expect(metrics.coalesced).toBe(191)); } finally { held.release(); }
  const settled = await results, rejected = settled.filter(result => result.status === 'rejected');
  expect(settled.filter(result => result.status === 'fulfilled')).toHaveLength(192);
  expect(rejected).toHaveLength(14);
  expect(rejected.every(result => result.status === 'rejected' && /waiters/.test(String(result.reason)))).toBe(true);
  expect(rangeReads(store)).toHaveLength(2);
});

it('retries failed digest verification and isolates different references', async () => {
  const store = bucket();
  let corrupt = true;
  const shared = through(store, (object, key) => corrupt && key.endsWith('map-data.json') ? flipped(object) : object);
  await expect(frameOf(shared)).rejects.toMatchObject({ status: 503, code: 'publication-invalid' });
  corrupt = false;
  await expect(frameOf(shared)).resolves.toHaveProperty('descriptor.frame', firstFrame());
  expect(store.reads.filter(read => read.key.endsWith('map-data.json'))).toHaveLength(2);
  await expect(frameOf(shared, { ...entry(), mapData: { ...numeric.reference, bytes: numeric.reference.bytes + 1 } }))
    .rejects.toMatchObject({ status: 503, code: 'publication-invalid' });
});

it('does not cache a corrupt chunk or its verification error', async () => {
  const store = bucket();
  let corrupt = true;
  const shared = through(store, (object, _key, range) => corrupt && range ? flipped(object) : object);
  await expect(chunkOf(shared, 'wind', 0)).rejects.toMatchObject({ status: 503, code: 'publication-invalid' });
  corrupt = false;
  await expect(chunkOf(shared, 'wind', 0)).resolves.toBeInstanceOf(Uint8Array);
  expect(rangeReads(store)).toHaveLength(2);
});

/** An app over the local build whose bucket also serves its pointer and manifest. */
function serving(store = bucket()) {
  const model = local.manifest.model, pointerKey = `catalog/${model}/latest.json`, manifestKey = entry().manifestKey;
  const pointer = { version: 1, model, latestBuildId: local.manifest.buildId, retained: [entry()] };
  const get = vi.fn(async (key: string, options?: { range?: { offset: number; length: number } }) => key !== pointerKey && key !== manifestKey
    ? store.get(key, options) : r2Object(encodeJson(key === pointerKey ? pointer : local.manifest)));
  return { get, app: createApp({ products: { [model]: OFFLINE_PRODUCT } }), runs: `/v1/models/${model}/runs/${local.manifest.buildId}` };
}

it('limits distinct numeric requests after a normal viewport load', async () => {
  const { get, app, runs } = serving(), counts = new Map<string, number>();
  const numericLimiter = { limit: vi.fn(async ({ key }: { key: string }) => {
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return { success: counts.get(key)! <= 130 };
  }) };
  const env = workerEnv({ get }, { NUMERIC_RATE_LIMITER: numericLimiter, AV_RESPONSE_CACHE: 'off' });
  const call = (suffix: string, ip = '192.0.2.1') => app.fetch(apiRequest(`${runs}/data/${firstFrame()}${suffix}`, {}, { ip }), env, ctx);
  for (const suffix of ['', '/wind/0', '/fine/0', '/overview-2/0']) {
    const result = await call(suffix);
    expect(result.status, await result.clone().text()).toBe(200);
    await result.arrayBuffer();
  }
  const chunk = vi.spyOn(windData, 'windChunk').mockResolvedValue(Uint8Array.of(1));
  try {
    for (let tile = 1; tile <= 126; tile++) {
      const result = await call(`/wind/${tile}`);
      expect(result.status).toBe(200);
      await result.arrayBuffer();
    }
    const reads = get.mock.calls.length, denied = await call('/wind/128');
    expect(denied.status).toBe(429);
    expect(await denied.json()).toEqual({ type: 'urn:windy-av:rate-limit-exceeded', title: 'rate-limit-exceeded', status: 429, detail: 'Numeric request rate exceeded' });
    expect(denied.headers.get('cache-control')).toBe('no-store');
    expect(get).toHaveBeenCalledTimes(reads);
    expect(chunk).toHaveBeenCalledTimes(126);
    expect((await call('', '192.0.2.2')).status).toBe(200);
    expect(numericLimiter.limit.mock.calls.every(([options]) => /^192\.0\.2\.[12]$/.test(options.key))).toBe(true);
  } finally { chunk.mockRestore(); }
});

it('fails numeric requests closed when the limiter or client IP is unavailable', async () => {
  const app = createApp(), path = '/v1/models/gfs/runs/build/data/f001', admit = limiter();
  const env = workerEnv(bucket().bucket, { SAMPLE_RATE_LIMITER: admit, NUMERIC_RATE_LIMITER: admit });
  const call = (headers: HeadersInit, bindings = env) => app.fetch(new Request(`https://api.test${path}`, { headers }), bindings, ctx);
  expect((await call({ 'x-forwarded-for': '192.0.2.1' })).status).toBe(503);
  expect((await call({ 'cf-connecting-ip': 'invalid' })).status).toBe(503);
  expect((await call({ 'cf-connecting-ip': '192.0.2.1' }, { ...env, NUMERIC_RATE_LIMITER: undefined })).status).toBe(503);
  expect(admit.limit).not.toHaveBeenCalled();
  expect((await call({ 'cf-connecting-ip': '192.0.2.1' }, { ...env, NUMERIC_RATE_LIMITER: { limit: vi.fn(async () => { throw new Error('private'); }) } })).status).toBe(503);
});

it('verifies and budgets the original wind and fine data before serving compact singles or mixed packs', async () => {
  const callFrom = (store: Store) => {
    const { get, app, runs } = serving(store);
    const env = workerEnv({ get }, { NUMERIC_RATE_LIMITER: limiter(), AV_RESPONSE_CACHE: 'off' });
    return (suffix: string) => app.fetch(apiRequest(`${runs}/data/${firstFrame()}/${suffix}`, {}, { ip: '192.0.2.10' }), env, ctx);
  };
  const store = bucket(), call = callFrom(store);
  const [full, surface, tol] = await Promise.all(['wind/0', 'wind-surface/0', 'wind-tol/0'].map(call));
  for (const result of [full, surface, tol]) {
    expect(result.status).toBe(200);
    expect(result.headers.get('content-encoding')).toBe('gzip');
  }
  expect(new Set([full, surface, tol].map(r => r.headers.get('etag'))).size).toBe(3);
  const raw = new Uint8Array(await full.arrayBuffer()), low = new Uint8Array(await surface.arrayBuffer()), top = new Uint8Array(await tol.arrayBuffer());
  const { count, levels } = decodePackedWindChunk(raw);
  expect(decodePackedWindChunk(low, true).count).toBe(count);
  expect(decodePackedWindChunk(top)).toMatchObject({ count, levels });
  for (let i = 0; i < count; i++) {
    const start = WIND_HEADER_BYTES + i * windColumnBytes(levels), offset = WIND_HEADER_BYTES + i * WIND_VECTOR_BYTES;
    expect(low.subarray(offset, offset + WIND_VECTOR_BYTES)).toEqual(raw.subarray(start, start + WIND_VECTOR_BYTES));
    expect(top.subarray(start, start + WIND_VECTOR_BYTES)).toEqual(raw.subarray(start, start + WIND_VECTOR_BYTES));
  }
  const clipped = await call('wind-tol-0012/0');
  expect(clipped.status).toBe(200);
  expect(clipped.headers.get('etag')).not.toBe(tol.headers.get('etag'));
  const subset = new Uint8Array(await clipped.arrayBuffer());
  expect(decodePackedWindChunk(subset)).toMatchObject({ count, levels });
  expect(new Uint8Array(await (await call('pack?spans=wind-tol-0012:0')).arrayBuffer())).toEqual(subset);
  for (const suffix of ['0303', '0321', '4011', '000']) expect((await call(`wind-tol-${suffix}/0`)).status).toBe(400);
  const fine = new Uint8Array(await (await call('fine-top/0')).arrayBuffer());
  store.reads.length = 0;
  const mixed = await call('pack?spans=wind-surface:0,fine-top:0,wind-tol:0,wind:0,wind-surface:0');
  expect(new Uint8Array(await mixed.arrayBuffer())).toEqual(Uint8Array.from([...low, ...fine, ...top, ...raw, ...low]));
  expect(rangeReads(store).filter(read => read.key.endsWith('fine-0.bin'))).toHaveLength(1);
  for (const kind of ['wind-surface', 'wind-tol']) {
    expect((await callFrom(bucket('wind-0.bin'))(`${kind}/0`)).status).toBe(503);
    const source = bucket();
    await expect(windData.windPack(source.bucket, local.manifest, entry(), firstFrame(), [{ kind: 'wind', name: kind, start: 0, count: 1 }],
      raw.length + (kind === 'wind-tol' ? WIND_FINE_TILE_SIZE ** 2 * WIND_FINE_CELL_BYTES : 0) - 1, ctx, signal)).rejects.toMatchObject({ status: 400 });
    expect(rangeReads(source)).toHaveLength(0);
  }
  expect((await callFrom(bucket('fine-0.bin'))('wind-tol/0')).status).toBe(503);
});

it('sets edge cache revalidation on frame descriptors and validates multi-tile chunk spans', async () => {
  const { get, app, runs } = serving(), base = `${runs}/data/${firstFrame()}`;
  const env = workerEnv({ get }, { NUMERIC_RATE_LIMITER: limiter(), AV_RESPONSE_CACHE: 'off' });
  const call = (path: string, ip: string | null = '192.0.2.10') => app.fetch(apiRequest(path, {}, { ip }), env, ctx);
  const latestRes = await call(`/v1/models/${local.manifest.model}/latest?expand=manifest`, null);
  expect(latestRes.status).toBe(200);
  expect(((await latestRes.json()) as { manifest: ManifestV5 }).manifest.mapData).toEqual(numeric.reference);
  const runRes = await call(runs, null);
  expect(runRes.status).toBe(200);
  expect(((await runRes.json()) as ManifestV5).mapData).toEqual(numeric.reference);
  const frameRes = await call(base);
  expect(frameRes.status).toBe(200);
  expect(frameRes.headers.get('cloudflare-cdn-cache-control')).toContain('must-revalidate');
  expect(frameRes.headers.get('etag')).toBeTruthy();
  const spanRes = await call(`${base}/wind/0-0`);
  expect(spanRes.status).toBe(200);
  // Chunks leave marked for compression on send; the descriptor and errors do not.
  expect(spanRes.headers.get('content-encoding')).toBe('gzip');
  expect(spanRes.headers.get('vary')).toContain('Accept-Encoding');
  expect(spanRes.headers.has('content-length')).toBe(false);
  expect(frameRes.headers.has('content-encoding')).toBe(false);
  const badSpan = await call(`${base}/wind/2-1`);
  expect(badSpan.status).toBe(400);
  expect(badSpan.headers.has('content-encoding')).toBe(false);
  const liftRes = await call(`${base}/lift-2/0`);
  expect(liftRes.status).toBe(200);
  expect((await liftRes.arrayBuffer()).byteLength).toBe(LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES);
  // A frame pack is its spans, verified and joined in the order asked.
  const windBytes = new Uint8Array(await spanRes.arrayBuffer()), liftBytes = new Uint8Array(await (await call(`${base}/lift-2/0`)).arrayBuffer());
  const packRes = await call(`${base}/pack?spans=lift-2:0,wind:0-0`);
  expect(packRes.status, await packRes.clone().text()).toBe(200);
  expect(packRes.headers.get('content-encoding')).toBe('gzip');
  expect(new Uint8Array(await packRes.arrayBuffer())).toEqual(Uint8Array.from([...liftBytes, ...windBytes]));
  const fine = new Uint8Array(await (await call(`${base}/fine/0`)).arrayBuffer());
  const cells = WIND_FINE_TILE_SIZE ** 2;
  const top = Uint8Array.from({ length: cells * 3 }, (_, i) => {
    if (i < cells * 2) return fine[cells * FINE_CELL.liftMsl + i]!;
    const j = i - cells * 2;
    return fine[cells * FINE_CELL.packed + j]! & FINE_CELL_OUTPUT ? fine[cells * FINE_CELL.mslFlags + j]! : STATUS_OUTSIDE;
  });
  expect(new Uint8Array(await (await call(`${base}/fine-top/0`)).arrayBuffer())).toEqual(top);
  const mixed = await call(`${base}/pack?spans=wind:0,fine-top:0,lift-2:0,fine-top:0,fine:0`);
  expect(new Uint8Array(await mixed.arrayBuffer())).toEqual(Uint8Array.from([...windBytes, ...top, ...liftBytes, ...top, ...fine]));
  const tooMuch = Array.from({ length: 13 }, () => 'fine-top:0').join();
  expect((await call(`${base}/pack?spans=${tooMuch}`)).status).toBe(400);
  for (const spans of ['', 'wind', 'wind:2-1', 'lifts-2:0', 'wind:0;fine:0', Array.from({ length: 33 }, () => 'wind:0').join()]) expect((await call(`${base}/pack?spans=${spans}`)).status, spans).toBe(400);
  expect((await call(`${base}/pack`)).status).toBe(400);
  expect((await call(`${base}/pack?spans=wind:0&x=1`)).status).toBe(400);
  // Spans of one shard that lie apart are joined as asked, in either order, and a repeated chunk repeats.
  const one = async (tile: number) => { const res = await call(`${base}/overview-2/${tile}`); expect(res.status, `overview ${tile}`).toBe(200); return [...new Uint8Array(await res.arrayBuffer())]; };
  const apart = await call(`${base}/pack?spans=overview-2:0,overview-2:2-3,overview-2:1,overview-2:1`);
  expect(apart.status, await apart.clone().text()).toBe(200);
  expect(new Uint8Array(await apart.arrayBuffer())).toEqual(Uint8Array.from([...await one(0), ...await one(2), ...await one(3), ...await one(1), ...await one(1)]));
  // Tiles 0 and 2 to 3 came in one read of the shard, and each lone tile in its own.
  const fresh = serving(), ranges = fresh.get.mock.calls;
  expect((await fresh.app.fetch(apiRequest(`${base}/pack?spans=overview-2:0,overview-2:2-3,overview-2:1`, {}, { ip: '192.0.2.10' }), workerEnv({ get: fresh.get }, { NUMERIC_RATE_LIMITER: limiter(), AV_RESPONSE_CACHE: 'off' }), ctx)).status).toBe(200);
  expect(ranges.filter(([key, options]) => String(key).endsWith('overview-2-0.bin') && options?.range).length).toBe(2);
  // Kinds in turn are each read alone and joined as asked.
  const turn = await call(`${base}/pack?spans=overview-2:1,lift-2:0,overview-2:0`);
  expect(new Uint8Array(await turn.arrayBuffer())).toEqual(Uint8Array.from([...await one(1), ...liftBytes, ...await one(0)]));
  // An absent chunk fails the whole pack.
  expect((await call(`${base}/pack?spans=wind:0,wind:511`)).status).toBe(404);
  for (const path of [`${base}/lift-02/0`, `${base}/lift-0/0`, `${base}/lifts-2/0`, `${base}/wind/511-512`, `${runs}/data/${'f'.repeat(129)}`]) {
    expect((await call(path)).status).toBe(400);
  }
});

it('reuses cached parsed root and frame descriptors across chunk requests without reparsing JSON', async () => {
  const store = bucket();
  await chunkOf(store.bucket, 'wind', 0);
  const parseSpy = vi.spyOn(JSON, 'parse');
  try {
    await chunkOf(store.bucket, 'fine', 0);
    await chunkOf(store.bucket, 'overview-2', 0);
    await frameOf(store.bucket);
    expect(parseSpy).not.toHaveBeenCalled();
  } finally { parseSpy.mockRestore(); }
});

it('serves bounded frame packs with exact range reads and handles checksum failure, abort, and cold fallback', async () => {
  const base = `/v1/models/${local.manifest.model}/runs/${local.manifest.buildId}/data/${firstFrame()}`;
  const querySpans = 'lift-2:0,overview-2:0,overview-2:2-3,overview-2:1,overview-2:1,wind:0-0';

  // Ground truth: read each span alone and concatenate in request order.
  const ground = serving();
  const groundEnv = workerEnv({ get: ground.get }, { NUMERIC_RATE_LIMITER: limiter(), AV_RESPONSE_CACHE: 'off' });
  const single = async (path: string) => {
    const res = await ground.app.fetch(apiRequest(`${base}/${path}`, {}, { ip: '192.0.2.20' }), groundEnv, ctx);
    expect(res.status, path).toBe(200);
    return new Uint8Array(await res.arrayBuffer());
  };
  const parts = await Promise.all(['lift-2/0', 'overview-2/0', 'overview-2/2-3', 'overview-2/1', 'overview-2/1', 'wind/0-0'].map(single));
  const expected = Uint8Array.from(parts.flatMap(part => [...part]));

  // 1. Cold pack request: exact ordered bytes, exact R2 range reads (5 planned groups; the two concurrent identical
  //    `overview-2:1` groups coalesce in `binaryRead` into 1 R2 range read -> 4 R2 range reads total), all <= 256 KiB.
  const cold = serving();
  const coldEnv = workerEnv({ get: cold.get }, { NUMERIC_RATE_LIMITER: limiter(), AV_RESPONSE_CACHE: 'off' });
  const packRes = await cold.app.fetch(apiRequest(`${base}/pack?spans=${querySpans}`, {}, { ip: '192.0.2.20' }), coldEnv, ctx);
  expect(packRes.status).toBe(200);
  expect(Number(packRes.headers.get('x-av-coalesced'))).toBeGreaterThanOrEqual(1);
  expect(new Uint8Array(await packRes.arrayBuffer())).toEqual(expected);
  const packRanges = cold.get.mock.calls
    .filter(([, options]) => Boolean(options?.range))
    .map(([key, options]) => ({ key: String(key).split('/').at(-1)!, offset: options!.range!.offset, length: options!.range!.length }));
  expect(packRanges).toHaveLength(4);
  expect(packRanges.every(range => range.length <= 256 * 1024)).toBe(true);
  expect(packRanges.sort((a, b) => a.key.localeCompare(b.key) || a.offset - b.offset || a.length - b.length)).toEqual([
    { key: 'lift-2-0.bin', offset: 0, length: parts[0]!.length },
    { key: 'overview-2-0.bin', offset: 0, length: 4 * WIND_OVERVIEW_CHUNK_BYTES },
    { key: 'overview-2-0.bin', offset: WIND_OVERVIEW_CHUNK_BYTES, length: WIND_OVERVIEW_CHUNK_BYTES },
    { key: 'wind-0.bin', offset: 0, length: parts[5]!.length }
  ]);

  // 2. Checksum failure on a joined pack range read: 503 publication-invalid, uncached, then clean recovery.
  let corrupt = true;
  const faultStore = bucket();
  const faultApi = serving({
    ...faultStore,
    get: async (key: string, options?: { range?: { offset: number; length: number } }) => {
      const object = await faultStore.get(key, options);
      return object && corrupt && key.endsWith('overview-2-0.bin') && options?.range?.length === 4 * WIND_OVERVIEW_CHUNK_BYTES
        ? flipped(object) : object;
    }
  });
  const faultEnv = workerEnv({ get: faultApi.get }, { NUMERIC_RATE_LIMITER: limiter(), AV_RESPONSE_CACHE: 'off' });
  const failed = await faultApi.app.fetch(apiRequest(`${base}/pack?spans=${querySpans}`, {}, { ip: '192.0.2.20' }), faultEnv, ctx);
  expect(failed.status).toBe(503);
  expect(failed.headers.get('cache-control')).toBe('no-store');
  expect(await failed.json()).toMatchObject({ title: 'publication-invalid' });
  corrupt = false;
  const recovered = await faultApi.app.fetch(apiRequest(`${base}/pack?spans=${querySpans}`, {}, { ip: '192.0.2.20' }), faultEnv, ctx);
  expect(recovered.status).toBe(200);
  expect(new Uint8Array(await recovered.arrayBuffer())).toEqual(expected);

  // 3. Request abort mid-pack range read: 499 immediately, followed by clean recovery on a new request.
  const abortStore = bucket(), held = gate();
  let hold = true;
  const abortApi = serving({
    ...abortStore,
    get: async (key: string, options?: { range?: { offset: number; length: number } }) => {
      const object = await abortStore.get(key, options);
      if (object && hold && key.endsWith('overview-2-0.bin') && options?.range) {
        hold = false;
        held.open();
        return heldBody(object, held.released);
      }
      return object;
    }
  });
  const abortEnv = workerEnv({ get: abortApi.get }, { NUMERIC_RATE_LIMITER: limiter(), AV_RESPONSE_CACHE: 'off' });
  const ctrl = new AbortController(), wait = waitContext();
  const pending = abortApi.app.fetch(apiRequest(`${base}/pack?spans=${querySpans}`, { signal: ctrl.signal }, { ip: '192.0.2.20' }), abortEnv, wait.ctx as never);
  await held.opened;
  ctrl.abort(new Error('pack-aborted'));
  const aborted = await pending;
  expect(aborted.status).toBe(499);
  held.release();
  await wait.settle();
  const afterAbort = await abortApi.app.fetch(apiRequest(`${base}/pack?spans=${querySpans}`, {}, { ip: '192.0.2.20' }), abortEnv, ctx);
  expect(afterAbort.status).toBe(200);
  expect(new Uint8Array(await afterAbort.arrayBuffer())).toEqual(expected);

  // 4. Cold fallback: an absent chunk fails the pack with 404 before any `.bin` range read, allowing span-by-span fallback.
  const missing = serving();
  const missingEnv = workerEnv({ get: missing.get }, { NUMERIC_RATE_LIMITER: limiter(), AV_RESPONSE_CACHE: 'off' });
  const missRes = await missing.app.fetch(apiRequest(`${base}/pack?spans=wind:0,wind:511`, {}, { ip: '192.0.2.20' }), missingEnv, ctx);
  expect(missRes.status).toBe(404);
  expect(missing.get.mock.calls.filter(([, options]) => Boolean(options?.range))).toHaveLength(0);
  const fallbackRes = await missing.app.fetch(apiRequest(`${base}/wind/0`, {}, { ip: '192.0.2.20' }), missingEnv, ctx);
  expect(fallbackRes.status).toBe(200);
  expect(new Uint8Array(await fallbackRes.arrayBuffer())).toEqual(parts[5]!);
  expect(missing.get.mock.calls.filter(([, options]) => Boolean(options?.range))).toHaveLength(1);
});
it('overlaps both cold TOL ranges with their indexes and waits for both digests', async () => {
  const store = bucket(), held = gate();
  const shared = through(store, (object, key) => key.endsWith('.idx') ? heldBody(object, held.released) : object);
  let finished = false;
  const pending = windData.windPack(shared, local.manifest, entry(), firstFrame(), [{ kind: 'wind', name: 'wind-tol', start: 0, count: 1 }],
    512 * 1024, ctx, signal).then(result => { finished = true; return result; });
  try {
    await waitFor(() => expect(rangeReads(store)).toHaveLength(2));
    expect(finished).toBe(false);
  } finally { held.release(); }
  expect(decodePackedWindChunk(await pending).count).toBeGreaterThan(0);
});

it('overlaps the native wind index with its range and waits for both before returning bytes', async () => {
  const store = bucket(), held = gate(), canceled = new AbortController();
  const shared = through(store, (object, key) => key.endsWith('wind-0.idx') ? heldBody(object, held.released) : object);
  const waits: Promise<unknown>[] = [];
  const track = { waitUntil(work: Promise<unknown>) { waits.push(work); } };
  await frameOf(shared);
  const firstWaiter = chunkOf(shared, 'wind', 0, entry(), track, canceled.signal);
  let finished = false;
  const pending = chunkOf(shared, 'wind', 0).then(chunk => { finished = true; return chunk; });
  try {
    await waitFor(() => expect(rangeReads(store)).toHaveLength(1));
    // Let the range owner finish before the last reader joins. The index is still held.
    await Promise.race(waits);
    const metrics = requestMetrics();
    const late = chunkOf(shared, 'wind', 0, entry(), { ...ctx, metrics });
    await waitFor(() => expect(metrics.coalesced).toBe(1));
    canceled.abort();
    await expect(firstWaiter).rejects.toMatchObject({ name: 'AbortError' });
    expect(finished).toBe(false);
    held.release();
    expect(await late).toEqual(await pending);
  } finally { held.release(); }
  const first = await pending;
  expect(first).toEqual(await chunkOf(shared, 'wind', 0));
  expect(store.reads).toHaveLength(5);
});

it('keeps an early wind range private when the index fails and lets another reader retry', async () => {
  const store = bucket(), held = gate();
  let broken = true;
  const shared = through(store, async (object, key) => {
    if (!broken || !key.endsWith('wind-0.idx')) return object;
    await held.released;
    return flipped(object);
  });
  const work: Promise<unknown>[] = [];
  const read = expect(chunkOf(shared, 'wind', 0, entry(), { waitUntil(task) { work.push(task); } }))
    .rejects.toMatchObject({ code: 'publication-invalid' });
  try { await waitFor(() => expect(rangeReads(store)).toHaveLength(1)); } finally { held.release(); }
  await read;
  await Promise.all(work);
  broken = false;
  expect((await chunkOf(shared, 'wind', 0)).length).toBeGreaterThan(0);
  expect(rangeReads(store)).toHaveLength(2);
});

it('skips the range on a missing index when the optional memory share is full', async () => {
  const store = bucket();
  const shared = through(store, (object, key) => key.endsWith('wind-0.idx') ? null : object);
  const release = reserveOptionalAllocation(8 * 1024 * 1024)!;
  try {
    await expect(chunkOf(shared, 'wind', 0)).rejects.toMatchObject({ code: 'publication-incomplete' });
    expect(rangeReads(store)).toHaveLength(0);
  } finally { release(); }
});

it('keeps enough space for the wind body when only one range fits', async () => {
  const store = bucket();
  await frameOf(store.bucket);
  const bytes = (await chunkOf(bucket().bucket, 'wind', 0)).length;
  const before = inFlightAllocationBytes();
  const release = reserveAllocation(32 * 1024 * 1024 - before - Math.ceil(bytes * 1.5));
  try { expect(await chunkOf(store.bucket, 'wind', 0)).toHaveLength(bytes); }
  finally { release(); }
  expect(inFlightAllocationBytes()).toBe(before);
});

it('abandons both queued reads when the last cold wind caller leaves', async () => {
  const store = bucket(), held = gate(), cancel = new AbortController();
  await frameOf(store.bucket);
  const occupied = Array.from({ length: 32 }, (_, i) => binaryRead(store.bucket, `held-${i}`, async () => {
    await held.released;
    return Uint8Array.of(1);
  }, ctx));
  const work: Promise<unknown>[] = [];
  const pending = chunkOf(store.bucket, 'wind', 0, entry(), { waitUntil(task) { work.push(task); } }, cancel.signal);
  try {
    await waitFor(() => expect(work.length).toBeGreaterThan(0));
    cancel.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  } finally { held.release(); }
  await Promise.all([...occupied, ...work]);
  expect(store.reads).toHaveLength(2);
  expect(await chunkOf(store.bucket, 'wind', 0)).toHaveLength(rangeReads(store)[0]!.length!);
});
