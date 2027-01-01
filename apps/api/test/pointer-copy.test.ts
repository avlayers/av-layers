import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { pointerCopyResponse, sharedPointer } from '../src/pointer-copy';
import { admit, pointer, pointerCacheState } from '../src/publication';
import { storedBytesHeaders } from '../src/storage-cache';
import { apiRequest, pointerCopies, requestMetrics, waitContext, workerEnv, type MemoryCache } from './api-env';
import { NOW, createV5Fixture } from './v5-fixture';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); vi.setSystemTime(NOW); vi.stubGlobal('caches', { default: undefined as unknown as MemoryCache }); });
afterEach(() => { vi.useRealTimers(); });

const context = (pointerCopy?: Fetcher) => ({ waitUntil() {}, metrics: requestMetrics(), pointerCopy });
const pointerReads = (fixture: ReturnType<typeof createV5Fixture>) => fixture.get.mock.calls.filter(([key]) => key === 'catalog/gfs/latest.json').length;
/** The stored pointer bytes of a fixture, read outside the fixture under test. */
async function storedPointer() {
  const answer = await pointerCopyResponse(createV5Fixture().bucket, '/models/gfs');
  return new Uint8Array(await answer.arrayBuffer());
}
/** A loopback that answers `respond()` and records the signal it was given. */
function copiesAnswering(respond: () => Response | Promise<Response>) {
  const signals: AbortSignal[] = [];
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => { signals.push(init!.signal!); return respond(); });
  return { copies: { fetch } as unknown as Fetcher, fetch, signals };
}
async function copyOf(bytes: Uint8Array, until: number, digest?: string) {
  const headers = await storedBytesHeaders(bytes, until, digest);
  return () => new Response(bytes.slice(), { headers });
}

it('answers the stored pointer for the shared cache, until 15 s after its read began', async () => {
  const fixture = createV5Fixture();
  const answer = await pointerCopyResponse(fixture.bucket, '/models/gfs');
  expect(answer.status).toBe(200);
  expect(answer.headers.get('cloudflare-cdn-cache-control')).toBe('max-age=10, must-revalidate');
  expect(answer.headers.get('x-av-until')).toBe(String(NOW + 15_000));
  expect(answer.headers.has('etag')).toBe(false);
  const none = await pointerCopyResponse(fixture.bucket, '/models/none');
  expect([none.status, none.headers.get('x-av-pointer'), none.headers.get('cloudflare-cdn-cache-control')]).toEqual([404, 'none', 'no-store']);
  expect((await pointerCopyResponse(fixture.bucket, '/other')).status).toBe(400);
});

it('admits from the shared copy in a cold isolate, no longer than the copy lives', async () => {
  const source = createV5Fixture(), copies = pointerCopies(source.bucket);
  await pointer(source.bucket, 'gfs', false, context(copies));
  vi.setSystemTime(NOW + 5_000);
  const cold = createV5Fixture();
  const shared = await pointer(cold.bucket, 'gfs', false, context(copies));
  expect(pointerReads(cold)).toBe(0);
  expect(pointerCacheState(shared)).toMatchObject({ until: NOW + 15_000 });
  expect(copies.fetch).toHaveBeenCalledTimes(2);
  expect(pointerReads(source)).toBe(1);
});

it.each([
  ['expired', 0, undefined],
  ['from a clock far ahead', 16_000, undefined],
  ['corrupt', 15_000, 'f'.repeat(64)]
])('reads R2 at once when the shared copy is %s', async (_, lifetime, digest) => {
  const { copies } = copiesAnswering(await copyOf(await storedPointer(), NOW + lifetime, digest));
  const fixture = createV5Fixture();
  await pointer(fixture.bucket, 'gfs', false, context(copies));
  expect(pointerReads(fixture)).toBe(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('reads R2 for a copy of another model, a failed loopback or an unmarked 404', async () => {
  const bytes = new TextEncoder().encode(new TextDecoder().decode(await storedPointer()).replace('"model":"gfs"', '"model":"rrfs"'));
  for (const respond of [await copyOf(bytes, NOW + 15_000), () => new Response(null, { status: 500 }), () => new Response(null, { status: 404 })]) {
    const { copies } = copiesAnswering(respond), fixture = createV5Fixture();
    await pointer(fixture.bucket, 'gfs', false, context(copies));
    expect(pointerReads(fixture)).toBe(1);
  }
});

it('takes a marked 404 as no publication, without an R2 read', async () => {
  const { copies } = copiesAnswering(() => new Response(null, { status: 404, headers: { 'x-av-pointer': 'none' } }));
  const fixture = createV5Fixture();
  await expect(pointer(fixture.bucket, 'gfs', false, context(copies))).rejects.toMatchObject({ status: 503, code: 'publication-unavailable' });
  expect(pointerReads(fixture)).toBe(0);
});

it('reads R2 as well once the copy is 40 ms late, and cancels the copy when R2 answers first', async () => {
  const { copies, signals } = copiesAnswering(() => new Promise<Response>(() => {}));
  const fixture = createV5Fixture();
  const pending = pointer(fixture.bucket, 'gfs', false, context(copies));
  await vi.advanceTimersByTimeAsync(39);
  expect(pointerReads(fixture)).toBe(0);
  await vi.advanceTimersByTimeAsync(1);
  expect((await pending).latestBuildId).toBe(fixture.buildId);
  expect(pointerReads(fixture)).toBe(1);
  expect(signals[0]!.aborted).toBe(true);
});

it('discards a late R2 read when the copy answers first', async () => {
  const respond = await copyOf(await storedPointer(), NOW + 15_000);
  let answer!: (response: Response) => void, release!: () => void;
  const { copies } = copiesAnswering(() => new Promise<Response>(resolve => { answer = resolve; }));
  const fixture = createV5Fixture(), read = fixture.get.getMockImplementation()!, held = new Promise<void>(resolve => { release = resolve; });
  let cancelled = false;
  fixture.get.mockImplementation(async (key, options) => {
    const object = (await read(key, options))!;
    await held;
    return { ...object, body: new ReadableStream({ cancel() { cancelled = true; } }) };
  });
  const pending = pointer(fixture.bucket, 'gfs', false, context(copies));
  await vi.advanceTimersByTimeAsync(40);
  expect(pointerReads(fixture)).toBe(1);
  answer(respond());
  expect(pointerCacheState(await pending)).toMatchObject({ until: NOW + 15_000 });
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(cancelled).toBe(true);
});

it('reads R2 for a membership refresh past the shared copy, and without a loopback', async () => {
  const old = createV5Fixture(), copies = pointerCopies(old.bucket);
  await pointer(old.bucket, 'gfs', false, context(copies));
  vi.setSystemTime(NOW + 2000);
  const next = createV5Fixture({ buildId: '20261101T000000Z-00000000-0000-0000-0000-000000000002' });
  expect((await admit(next.bucket, 'gfs', next.buildId, context(copies))).buildId).toBe(next.buildId);
  expect(pointerReads(next)).toBe(1);
  const direct = createV5Fixture();
  await pointer(direct.bucket, 'gfs', false, context());
  expect(pointerReads(direct)).toBe(1);
});

it('stops when the caller aborts, though the loopback ignores it', async () => {
  const { copies } = copiesAnswering(() => new Promise<Response>(() => {}));
  const controller = new AbortController(), direct = vi.fn(async () => 'r2');
  const pending = sharedPointer(copies, 'gfs', direct, controller.signal, () => {});
  const settled = expect(pending).rejects.toBe('gone');
  await vi.advanceTimersByTimeAsync(10);
  controller.abort('gone');
  await settled;
  await vi.advanceTimersByTimeAsync(100);
  expect(direct).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('skips the shared copy with AV_RESPONSE_CACHE=off', async () => {
  const fixture = createV5Fixture(), copies = pointerCopies(fixture.bucket), owners = waitContext(copies);
  const answer = await fixture.app.fetch(apiRequest('/v1/models/gfs/latest'), workerEnv(fixture.bucket, { AV_RESPONSE_CACHE: 'off' }), owners.ctx);
  expect(answer.status).toBe(200);
  await owners.settle();
  expect(copies.fetch).not.toHaveBeenCalled();
  expect(pointerReads(fixture)).toBe(1);
});
