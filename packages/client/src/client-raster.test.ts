import { afterEach, expect, it, vi } from 'vitest';
import { createRasterTileProtocol, createSourceRasterTileProtocol } from './client-raster';
import { createForecastRequestScheduler } from './client-request-scheduler';
import { createPreparationBudget, type PreparationBudget } from './client-preparation-budget';
import { streamResponse, untilAbort } from '../../../tests/client-fetch';

const base = 'https://api.test', MiB = 1024 * 1024, aborted = { name: 'AbortError' };
const RIFF = [82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80];
const tile = (x = 0) => `${base}/tiles/gfs/build/usable-lift-msl/f003/7/${x}/50.webp`;
const cached = { 'content-type': 'image/webp', 'cache-control': 'public, max-age=100' };
/** A cacheable WebP response; `data` defaults to the 12-byte RIFF header. */
const webp = (headers: Record<string, string> = {}, data: Uint8Array<ArrayBuffer> = Uint8Array.from(RIFF)) => new Response(data, { headers: { ...cached, ...headers } });
const sized = () => webp({ 'content-length': '12' });
/** A streamed WebP response the test feeds through `stream`. */
const streamedWebp = (headers: Record<string, string> = cached) => streamResponse({ headers });
const disposals: Array<() => void> = [];
function setup(options: Parameters<typeof createRasterTileProtocol>[1]) { const protocol = createRasterTileProtocol(base, options); disposals.push(protocol.dispose); return protocol; }
function setupSources(options: Parameters<typeof createSourceRasterTileProtocol>[1]) { const protocol = createSourceRasterTileProtocol(base, options); disposals.push(protocol.dispose); return protocol; }
/** A source protocol on a fresh scheduler; both are disposed after the test. */
function scheduled(fetchImpl: typeof fetch, budget?: PreparationBudget, schedulerOptions: Parameters<typeof createForecastRequestScheduler>[0] = {}, options: Parameters<typeof createSourceRasterTileProtocol>[1] = {}) {
  const scheduler = createForecastRequestScheduler({ fetchImpl, ...schedulerOptions });
  const protocol = setupSources({ request: spec => scheduler.request(spec), ...(budget ? { budget } : {}), ...options });
  disposals.push(scheduler.dispose);
  return { scheduler, protocol };
}
type Protocol = { load: ReturnType<typeof createRasterTileProtocol>['load']; url(url: string): string };
const load = (protocol: Protocol, x = 0, controller = new AbortController()) => protocol.load({ url: protocol.url(tile(x)) }, controller);
afterEach(() => { for (const dispose of disposals.splice(0)) dispose(); vi.useRealTimers(); vi.restoreAllMocks(); });
function heldFetch() {
  const finish: Array<(response: Response) => void> = [];
  const fetchImpl = vi.fn<typeof fetch>((_url, init) => new Promise((resolve, reject) => {
    const abort = () => reject(init!.signal!.reason);
    init!.signal!.addEventListener('abort', abort, { once: true });
    finish.push(response => { init!.signal!.removeEventListener('abort', abort); resolve(response); });
  }));
  return { fetchImpl, finish };
}

it('admits two active requests, drains queued tiles, and preserves cache metadata', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setup({ fetchImpl, maxActive: 2 });
  const pending = Array.from({ length: 5 }, (_, i) => load(protocol, i));
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  for (let i = 0; i < pending.length; i++) {
    finish[i](webp());
    await vi.waitFor(() => expect(fetchImpl.mock.calls.length).toBe(Math.min(i + 3, 5)));
  }
  for (const result of await Promise.all(pending)) expect(result.cacheControl).toBe('public, max-age=100');
});
it('honors custom active and queued limits and drains the admitted queue', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setup({ fetchImpl, maxActive: 3, maxQueued: 1 });
  const pending = Array.from({ length: 4 }, (_, i) => load(protocol, i));
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  await expect(load(protocol, 4)).rejects.toThrow('queue is full');
  for (let i = 0; i < pending.length; i++) { finish[i](webp()); await pending[i]; }
  expect(fetchImpl).toHaveBeenCalledTimes(4);
});
it.each([{ maxActive: 0 }, { maxActive: 33 }, { maxActive: 1.5 }, { maxActive: NaN }, { maxQueued: 0 }, { maxQueued: 513 }, { maxQueued: 1.5 }, { maxQueued: Infinity }])('rejects invalid raster admission limits: %j', options => {
  expect(() => createRasterTileProtocol(base, options)).toThrow('Invalid raster request');
});
it('bounds admission and disposes both queued and active requests without starting queued work', async () => {
  const { fetchImpl } = heldFetch(), protocol = setup({ fetchImpl, maxActive: 2 });
  const promises = Array.from({ length: 67 }, (_, i) => load(protocol, i)), outcomes = Promise.allSettled(promises);
  await expect(promises[66]).rejects.toThrow('queue is full');
  protocol.dispose();
  const settled = await outcomes;
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(settled.every(item => item.status === 'rejected')).toBe(true);
  await expect(load(protocol)).rejects.toMatchObject(aborted);
});
it('removes a cancelled queued request before it can consume a network slot', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setup({ fetchImpl, maxActive: 2 });
  const controllers = Array.from({ length: 3 }, () => new AbortController()), pending = controllers.map((c, i) => load(protocol, i, c));
  const cancelled = expect(pending[2]).rejects.toMatchObject(aborted);
  controllers[2].abort(); await cancelled;
  finish[0](webp()); finish[1](webp()); await Promise.all(pending.slice(0, 2));
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});
it('retries transient failures finitely and never substitutes an empty successful tile', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('busy', { status: 503 })).mockRejectedValueOnce(new TypeError('network')).mockResolvedValueOnce(webp());
  const protocol = setup({ fetchImpl, retryDelayMs: 0 });
  expect((await load(protocol)).data.byteLength).toBe(12);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  protocol.evictBuild();
  fetchImpl.mockReset().mockImplementation(async () => new Response('busy', { status: 503 }));
  await expect(load(protocol)).rejects.toThrow('HTTP 503');
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  fetchImpl.mockReset().mockResolvedValue(new Response('missing', { status: 404 }));
  await expect(load(protocol)).rejects.toThrow('HTTP 404');
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
it('enforces the total deadline during body consumption and cancels the stalled stream', async () => {
  vi.useFakeTimers(); const cancel = vi.fn();
  const protocol = setup({ fetchImpl: vi.fn(async () => new Response(new ReadableStream({ cancel }), { headers: { 'content-type': 'image/webp' } })), timeoutMs: 10 });
  const pending = expect(load(protocol)).rejects.toMatchObject({ name: 'TimeoutError' });
  await vi.advanceTimersByTimeAsync(11); await pending; expect(cancel).toHaveBeenCalled();
});
it('caches a 200 after the caller leaves and still aborts before headers', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setup({ fetchImpl, maxActive: 1 });
  const early = new AbortController(), rejected = expect(load(protocol, 0, early)).rejects.toMatchObject(aborted);
  early.abort(); await rejected;
  expect(fetchImpl.mock.calls[0]![1]!.signal!.aborted).toBe(true);
  const body = streamedWebp();
  fetchImpl.mockImplementationOnce(async () => body.response);
  const late = new AbortController(), left = expect(load(protocol, 1, late)).rejects.toMatchObject(aborted);
  finish[0]?.(webp());
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
  late.abort(); await left;
  body.stream.enqueue(Uint8Array.from(RIFF)); body.stream.close();
  await vi.waitFor(() => expect(protocol.stats().cachedTiles).toBe(1));
  await load(protocol, 1);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});
it('cancels retry backoff on disposal and does not make another request', async () => {
  vi.useFakeTimers(); const fetchImpl = vi.fn<typeof fetch>(async () => new Response('busy', { status: 503 })), protocol = setup({ fetchImpl });
  const pending = expect(load(protocol)).rejects.toMatchObject(aborted);
  await vi.advanceTimersByTimeAsync(1); protocol.dispose(); await pending;
  await vi.advanceTimersByTimeAsync(1000); expect(fetchImpl).toHaveBeenCalledTimes(1);
});
it.each(['https://other.test/tiles/gfs/build/layer/f003/0/0/0.webp', 'https://api.test/v1/catalog', `${tile()}?bypass=1`, `${tile()}#fragment`, 'https://user@api.test/tiles/gfs/build/layer/f003/0/0/0.webp'])('rejects an untrusted or non-tile URL before fetching: %s', url => {
  const fetchImpl = vi.fn<typeof fetch>(), protocol = setup({ fetchImpl });
  expect(() => protocol.url(url)).toThrow(); expect(fetchImpl).not.toHaveBeenCalled();
});
it('rejects oversized and corrupt bodies without retries', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(new Uint8Array(MiB + 1), { headers: { 'content-type': 'image/webp' } })), protocol = setup({ fetchImpl });
  await expect(load(protocol)).rejects.toThrow('byte budget');
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  fetchImpl.mockResolvedValue(new Response('not an image', { headers: { 'content-type': 'image/webp' } }));
  await expect(load(protocol)).rejects.toThrow('Invalid WebP');
});
it('returns independent cached buffers and expires entries at the pinned build deadline', async () => {
  vi.useFakeTimers(); vi.setSystemTime(10_000);
  const fetchImpl = vi.fn<typeof fetch>(async () => webp()), protocol = setup({ fetchImpl });
  protocol.setBuildExpiry('build', 10_100);
  const first = await load(protocol);
  new Uint8Array(first.data)[0] = 0;
  const second = await load(protocol);
  expect(new Uint8Array(second.data)[0]).toBe(82);
  expect(second.data).not.toBe(first.data);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(protocol.stats()).toMatchObject({ cacheHits: 1, cachedBytes: 12, cachedTiles: 1 });
  await vi.advanceTimersByTimeAsync(101);
  expect(protocol.stats().cachedBytes).toBe(0);
  await expect(load(protocol)).rejects.toMatchObject(aborted);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
it.each([true, false])('preserves cached bytes after the map transfers a delivered tile buffer (length header=%s)', async lengthHeader => {
  const fetchImpl = vi.fn<typeof fetch>(async () => lengthHeader ? sized() : webp()), protocol = setup({ fetchImpl });
  const first = await load(protocol), transferred = structuredClone(first.data, { transfer: [first.data] });
  expect(first.data.byteLength).toBe(0);
  expect(transferred.byteLength).toBe(12);
  expect(new Uint8Array((await load(protocol)).data)).toEqual(new Uint8Array(transferred));
  expect(fetchImpl).toHaveBeenCalledOnce();
});
it('coalesces prefetch and interactive consumers while cancelling them independently', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setup({ fetchImpl }), background = new AbortController();
  const prefetchAborted = expect(protocol.prefetch(tile(), background.signal)).rejects.toMatchObject(aborted);
  const interactive = load(protocol);
  background.abort(); await prefetchAborted;
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(fetchImpl.mock.calls[0][1]!.signal!.aborted).toBe(false);
  finish[0](webp());
  expect((await interactive).data.byteLength).toBe(12);
  expect(protocol.stats().coalesced).toBe(1);
});
it('dispatches newer interactive work ahead of prefetch and older interactive work', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setup({ fetchImpl, maxActive: 1 });
  const first = load(protocol, 0), background = protocol.prefetch(tile(1)), old = load(protocol, 2), newest = load(protocol, 3);
  finish[0](webp()); await first;
  expect(fetchImpl.mock.calls[1][0]).toBe(tile(3));
  finish[1](webp()); await newest;
  expect(fetchImpl.mock.calls[2][0]).toBe(tile(2));
  finish[2](webp()); await old;
  expect(fetchImpl.mock.calls[3][0]).toBe(tile(1));
  finish[3](webp()); await background;
});
it('promotes an already queued prefetch when an interactive consumer joins', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setup({ fetchImpl, maxActive: 1 });
  const first = load(protocol), background = protocol.prefetch(tile(1)), older = load(protocol, 2), promoted = load(protocol, 1);
  finish[0](webp()); await first;
  expect(fetchImpl.mock.calls[1][0]).toBe(tile(1));
  finish[1](webp()); await Promise.all([background, promoted]);
  finish[2](webp()); await older;
  expect(fetchImpl).toHaveBeenCalledTimes(3);
});
it('evicts the least-recently-used tile within payload and metadata memory', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => webp()), protocol = setup({ fetchImpl, maxCacheBytes: 1100 });
  await load(protocol, 0); await load(protocol, 1); await load(protocol, 0); await load(protocol, 2);
  expect(protocol.stats()).toMatchObject({ cachedBytes: 24, cachedTiles: 2, cacheHits: 1 });
  await load(protocol, 1);
  expect(fetchImpl).toHaveBeenCalledTimes(4);
  protocol.evictBuild('build');
  expect(protocol.stats()).toMatchObject({ cachedBytes: 0, cachedTiles: 0 });
});
it('accounts response Age and disables caching for no-store responses', async () => {
  vi.useFakeTimers(); vi.setSystemTime(100_000);
  const fetchImpl = vi.fn<typeof fetch>(async () => webp({ age: '99' })), protocol = setup({ fetchImpl });
  await protocol.prefetch(tile());
  expect(protocol.stats().cachedTiles).toBe(1);
  await vi.advanceTimersByTimeAsync(1001);
  expect(protocol.stats().cachedTiles).toBe(0);
  fetchImpl.mockImplementation(async () => webp({ 'cache-control': 'no-store' }));
  await protocol.prefetch(tile());
  expect(protocol.stats().cachedTiles).toBe(0);
});
it('supports twelve admitted requests and limits simultaneous prefetches', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setup({ fetchImpl, maxActive: 12, maxPrefetchActive: 2 });
  const background = Array.from({ length: 3 }, (_, i) => protocol.prefetch(tile(i)));
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  const foreground = Array.from({ length: 10 }, (_, i) => load(protocol, i + 3));
  expect(fetchImpl).toHaveBeenCalledTimes(12);
  for (const done of finish.slice()) done(webp());
  await Promise.all(foreground);
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(13));
  finish[12](webp()); await Promise.all(background);
});
it('admits interactive work by dropping queued background work when the queue is full', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setup({ fetchImpl, maxActive: 1, maxQueued: 1 });
  const active = load(protocol), background = expect(protocol.prefetch(tile(1))).rejects.toMatchObject(aborted), foreground = load(protocol, 2);
  await background;
  finish[0](webp()); await active;
  expect(fetchImpl.mock.calls[1][0]).toBe(tile(2));
  finish[1](webp()); await foreground;
});
it('expires active and queued work at the build deadline', async () => {
  vi.useFakeTimers(); vi.setSystemTime(10_000);
  const { fetchImpl } = heldFetch(), protocol = setup({ fetchImpl, maxActive: 1 });
  protocol.setBuildExpiry('build', 10_010);
  const outcomes = Promise.allSettled([0, 1].map(x => load(protocol, x)));
  await vi.advanceTimersByTimeAsync(11);
  expect((await outcomes).every(result => result.status === 'rejected')).toBe(true);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
it('aborts an initial consumer independently and returns distinct coalesced buffers', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setup({ fetchImpl }), initial = new AbortController();
  const cancelled = expect(load(protocol, 0, initial)).rejects.toMatchObject(aborted);
  const next = load(protocol), last = load(protocol);
  initial.abort(); await cancelled;
  expect(fetchImpl.mock.calls[0][1]!.signal!.aborted).toBe(false);
  finish[0](webp());
  const [a, b] = await Promise.all([next, last]);
  expect(a.data).not.toBe(b.data);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it('reserves interactive slots under a configured prefetch cap', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setup({ fetchImpl, maxPrefetchActive: 2 });
  const background = Array.from({ length: 4 }, (_, index) => protocol.prefetch(tile(index)));
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  const foreground = load(protocol, 4);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  for (const done of finish.splice(0)) done(webp());
  await foreground;
  expect(fetchImpl).toHaveBeenCalledTimes(5);
  for (const done of finish.splice(0)) done(webp());
  await Promise.all(background);
});

it('drops expired cache entries before a newer tile can evict a live one', async () => {
  vi.useFakeTimers(); vi.setSystemTime(100_000);
  const fetchImpl = vi.fn<typeof fetch>(async url => String(url).endsWith('/1/50.webp') ? webp({ 'cache-control': 'public, max-age=1' }) : webp());
  const protocol = setup({ fetchImpl, maxCacheBytes: 1100 });
  await load(protocol, 0); await load(protocol, 1);
  await vi.advanceTimersByTimeAsync(1500);
  await load(protocol, 2); await load(protocol, 0);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
});

it('defaults to twenty-four interactive fetches and queues further tiles', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setup({ fetchImpl });
  const requests = Array.from({ length: 25 }, (_, i) => load(protocol, i)), outcomes = Promise.allSettled(requests);
  try {
    expect(fetchImpl).toHaveBeenCalledTimes(24);
    for (const done of finish.slice()) done(webp());
    await Promise.all(requests.slice(0, 24));
    expect(fetchImpl).toHaveBeenCalledTimes(25);
    finish[24](webp()); await requests[24];
  } finally { protocol.dispose(); await outcomes; }
});

it('charges long tile URLs and headers against cache admission for small blank tiles', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => webp()), protocol = setup({ fetchImpl, maxCacheBytes: 1024 });
  const longUrl = protocol.url(`${base}/tiles/gfs/${'b'.repeat(128)}/${'l'.repeat(128)}/${'f'.repeat(128)}/0/0/0.webp`);
  await protocol.load({ url: longUrl }, new AbortController()); await protocol.load({ url: longUrl }, new AbortController());
  expect(protocol.stats()).toMatchObject({ cachedBytes: 0, cachedTiles: 0 });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  fetchImpl.mockImplementation(async () => webp({ 'cache-control': `public, max-age=100, extension=${'h'.repeat(1024)}` }));
  await protocol.prefetch(tile());
  expect(protocol.stats().cachedTiles).toBe(0);
});

it('preserves the queued prefetch being promoted when the subscriber budget is full', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setup({ fetchImpl, maxActive: 1, maxQueued: 2 });
  const active = load(protocol), target = protocol.prefetch(tile(1)).then(() => true, () => false);
  const unrelated = expect(protocol.prefetch(tile(2))).rejects.toMatchObject(aborted), promoted = load(protocol, 1);
  await unrelated;
  finish[0](webp()); await active;
  expect(fetchImpl.mock.calls[1][0]).toBe(tile(1));
  finish[1](webp()); await promoted;
  expect(await target).toBe(true);
  expect(protocol.stats().coalesced).toBe(1);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});
it('bounds queued prefetches even when the prefetch lane cannot dispatch', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setup({ fetchImpl, maxActive: 2, maxQueued: 1, maxPrefetchActive: 0 });
  const background = protocol.prefetch(tile());
  await expect(protocol.prefetch(tile(1))).rejects.toThrow('queue is full');
  expect(fetchImpl).not.toHaveBeenCalled();
  const promoted = load(protocol);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  finish[0](webp()); await Promise.all([background, promoted]);
});

it('keeps prepared map sources in the background lane and promotes them without refetching', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setupSources({ fetchImpl, maxActive: 4, maxPrefetchActive: 2 }), source = protocol.createSource(false);
  const prepared = Array.from({ length: 4 }, (_, i) => protocol.load({ url: source.url(tile(i)) }, new AbortController()));
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  const interactive = load(protocol, 4);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  source.setInteractive(true);
  expect(fetchImpl).toHaveBeenCalledTimes(4);
  for (const done of finish.slice()) done(webp());
  await interactive;
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(5));
  finish[4](webp()); await Promise.all(prepared);
  expect(new Set(fetchImpl.mock.calls.map(([url]) => url)).size).toBe(5);
});

it('delivers owned buffers for background map loads and preserves the byte cache after transfer', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => webp()), protocol = setupSources({ fetchImpl });
  const source = protocol.createSource(false), loadSource = () => protocol.load({ url: source.url(tile()) }, new AbortController());
  const first = await loadSource();
  structuredClone(first.data, { transfer: [first.data] });
  expect(first.data.byteLength).toBe(0);
  const again = await loadSource();
  expect(again.data.byteLength).toBe(12);
  structuredClone(again.data, { transfer: [again.data] });
  expect((await load(protocol)).data.byteLength).toBe(12);
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it('disposes a source without cancelling shared tiles or starting its queued work', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setupSources({ fetchImpl, maxActive: 1 });
  const source = protocol.createSource(false), target = protocol.createSource(true);
  const outcomes = Promise.allSettled([0, 1, 2].map(x => protocol.load({ url: source.url(tile(x)) }, new AbortController()))), staleUrl = source.url(tile(3));
  const visible = protocol.load({ url: target.url(tile(0)) }, new AbortController());
  expect(fetchImpl).toHaveBeenCalledOnce();
  source.dispose();
  expect((await outcomes).every(result => result.status === 'rejected')).toBe(true);
  expect(fetchImpl.mock.calls[0][1]!.signal!.aborted).toBe(false);
  finish[0](webp()); await visible;
  expect(fetchImpl).toHaveBeenCalledOnce();
  await expect(protocol.load({ url: staleUrl }, new AbortController())).rejects.toMatchObject(aborted);
  expect(() => source.url(tile())).toThrow();
  source.dispose();
});

it('limits retained source handles and releases them for the next selection', async () => {
  const protocol = setupSources({ fetchImpl: vi.fn<typeof fetch>(async () => webp()) });
  const first = protocol.createSource(true), second = protocol.createSource(false);
  expect(() => protocol.createSource(false)).toThrow('source limit');
  first.dispose();
  const url = protocol.createSource(false).url(tile());
  second.dispose(); protocol.dispose();
  await expect(protocol.load({ url }, new AbortController())).rejects.toMatchObject(aborted);
  expect(() => protocol.createSource(false)).toThrow();
});

it('bounds the expanded source window while preserving background admission', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setupSources({ fetchImpl, maxSources: 4, maxPrefetchActive: 2 });
  const sources = Array.from({ length: 4 }, (_, index) => protocol.createSource(index === 0));
  expect(() => protocol.createSource(false)).toThrow('source limit');
  const pending = sources.map((source, index) => protocol.load({ url: source.url(tile(index)) }, new AbortController()));
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  finish[0](webp()); await pending[0];
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  finish[1](webp()); await pending[1];
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(4));
  finish[2](webp()); finish[3](webp()); await Promise.all(pending);
  sources[1].dispose();
  expect(() => protocol.createSource(false)).not.toThrow();
  expect(() => protocol.createSource(false)).toThrow('source limit');
});

it.each([1, 5, 2.5, Infinity])('rejects an unsupported source window: %s', maxSources => {
  expect(() => createSourceRasterTileProtocol(base, { maxSources })).toThrow('Invalid raster source limit');
});

it('demotes queued source work while allowing the current admitted read to settle', async () => {
  const { fetchImpl, finish } = heldFetch(), protocol = setupSources({ fetchImpl, maxActive: 1, maxPrefetchActive: 0 }), source = protocol.createSource(true);
  const active = protocol.load({ url: source.url(tile()) }, new AbortController()), queued = protocol.load({ url: source.url(tile(1)) }, new AbortController());
  source.setInteractive(false);
  finish[0](webp()); await active;
  expect(fetchImpl).toHaveBeenCalledOnce();
  source.setInteractive(true);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  finish[1](webp()); await queued;
});

it('promotes the physical request when a queued source becomes interactive', async () => {
  let tileFetches = 0;
  const pending: Array<{ url: string; resolve: (response: Response) => void }> = [];
  const scheduler = createForecastRequestScheduler({
    maxActive: 8, maxInFlightBytes: 4 * MiB, maxBackgroundActive: 6, maxBackgroundBytes: 32 * 1024,
    fetchImpl: vi.fn<typeof fetch>(input => new Promise<Response>(resolve => {
      const url = String(input);
      if (url.includes('/tiles/')) tileFetches++;
      pending.push({ url, resolve });
    }))
  });
  const winds = [1, 2].map(i => scheduler.request({ url: `${base}/wind/${i}`, priority: 'background', kind: 'wind', maxResponseBytes: MiB }));
  winds.forEach(handle => handle.response.catch(() => {}));
  await vi.waitFor(() => expect(scheduler.detail().backgroundActive).toBe(2));
  const protocol = setupSources({ request: spec => scheduler.request(spec), maxActive: 2, maxSources: 2 }), source = protocol.createSource(false);
  const pendingTile = protocol.load({ url: source.url(tile(0)) }, new AbortController());
  await vi.waitFor(() => expect(scheduler.stats().queued).toBe(1));
  expect(tileFetches).toBe(0);
  source.setInteractive(true);
  await vi.waitFor(() => expect(tileFetches).toBe(1));
  pending.find(entry => entry.url.includes('/tiles/'))!.resolve(webp());
  await expect(pendingTile).resolves.toMatchObject({ data: expect.any(ArrayBuffer) });
  winds.forEach(handle => handle.cancel());
  for (const entry of pending) if (!entry.url.includes('/tiles/')) entry.resolve(new Response(null));
  await Promise.allSettled(winds.map(handle => handle.settled));
  scheduler.dispose();
});

it.each([
  { name: 'supports %i raster requests without a hidden per-source cap', limits: [16, 24, 32] },
  { name: 'defaults to twenty background requests from one source', limits: [undefined] }
].flatMap(({ name, limits }) => limits.map(limit => [limit ? name.replace('%i', String(limit)) : name, limit] as const)))('%s', async (_name, limit) => {
  const { fetchImpl, finish } = heldFetch();
  const protocol = setupSources(limit ? { fetchImpl, maxActive: limit, maxPrefetchActive: limit - 4 } : { fetchImpl }), source = protocol.createSource(false);
  const count = limit ? limit - 4 : 20;
  const outcomes = Promise.allSettled(Array.from({ length: count }, (_, i) => protocol.load({ url: source.url(tile(i)) }, new AbortController())));
  try {
    expect(fetchImpl).toHaveBeenCalledTimes(count);
    finish.forEach(done => done(webp()));
    expect((await outcomes).every(result => result.status === 'fulfilled')).toBe(true);
  } finally { protocol.dispose(); await outcomes; }
});

it.each(['queued', 'active', 'body'] as const)('immediately promotes the shared physical raster handle when an interactive consumer joins at %s', async phase => {
  let resolveTile!: (response: Response) => void;
  const fetchImpl = vi.fn<typeof fetch>((input, init) => String(input).includes('/hold') ? untilAbort(init) : new Promise((resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
    resolveTile = resolve;
  }));
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: phase === 'queued' ? 1 : 2, maxInFlightBytes: 4 * MiB, maxBackgroundBytes: 2 * MiB });
  const hold = phase === 'queued' ? scheduler.request({ url: `${base}/hold`, priority: 'foreground', kind: 'wind', maxResponseBytes: 1024 }) : undefined;
  void hold?.response.catch(() => {});
  const handles: ReturnType<typeof scheduler.request>[] = [], promote = vi.fn();
  const protocol = setupSources({ maxActive: 2, request: spec => {
    const handle = scheduler.request(spec), original = handle.promote;
    handles.push(handle);
    handle.promote = () => { promote(); original(); };
    return handle;
  } });
  const prepared = protocol.load({ url: protocol.createSource(false).url(tile()) }, new AbortController()), body = streamedWebp();
  void prepared.catch(() => {});
  let selected: Promise<unknown> | undefined;
  try {
    expect(handles).toHaveLength(1);
    const promise = handles[0].response;
    if (phase === 'body') { resolveTile(body.response); await promise; }
    selected = load(protocol);
    void selected.catch(() => {});
    expect(promote).toHaveBeenCalledOnce();
    expect(handles).toHaveLength(1);
    expect(handles[0].response).toBe(promise);
    if (hold) { hold.cancel(); await hold.settled; }
    if (phase !== 'body') resolveTile(webp());
    else { body.stream.enqueue(Uint8Array.from(RIFF)); body.stream.close(); }
    const [background, foreground] = await Promise.all([prepared, selected]);
    expect(background).toMatchObject({ data: expect.any(ArrayBuffer) });
    expect(foreground).toMatchObject({ data: expect.any(ArrayBuffer) });
    expect(fetchImpl.mock.calls.filter(([url]) => String(url).includes('/tiles/'))).toHaveLength(1);
  } finally {
    protocol.dispose(); scheduler.dispose();
    await Promise.allSettled([prepared, ...(selected ? [selected] : []), ...(hold ? [hold.response] : [])]);
    await Promise.all(handles.map(handle => handle.settled));
  }
});

it('keeps a complete scheduler-backed tile after its only consumer leaves during the body', async () => {
  const body = streamedWebp(), fetchImpl = vi.fn<typeof fetch>(async () => body.response), { protocol } = scheduled(fetchImpl);
  const controller = new AbortController(), rejected = expect(protocol.load({ url: protocol.createSource(false).url(tile()) }, controller)).rejects.toMatchObject(aborted);
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
  await Promise.resolve();
  controller.abort(); await rejected;
  body.stream.enqueue(Uint8Array.from(RIFF)); body.stream.close();
  await vi.waitFor(() => expect(protocol.stats().cachedTiles).toBe(1));
  expect(new Uint8Array((await load(protocol)).data)[0]).toBe(82);
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it('preserves raster redirect policy and Accept on the scheduler-backed request', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => webp()), { protocol } = scheduled(fetchImpl);
  await load(protocol);
  const init = fetchImpl.mock.calls[0][1]!;
  expect(init.redirect).toBe('error');
  expect(new Headers(init.headers).get('accept')).toBe('image/webp');
});

it('rejects a redirected scheduler-backed raster request', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => init?.redirect === 'error' ? new Response(null, { status: 302, headers: { location: 'https://other.test/tile.webp' } }) : webp());
  const { protocol } = scheduled(fetchImpl, undefined, {}, { retryDelayMs: 0 });
  await expect(load(protocol)).rejects.toThrow();
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it('retries a promoted raster as foreground while the selected gate is active', async () => {
  let resolveFirst!: (response: Response) => void;
  const fetchImpl = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; })).mockImplementationOnce(async () => webp());
  const { scheduler, protocol } = scheduled(fetchImpl, undefined, {}, { retryDelayMs: 0 });
  const handle = protocol.requestTile(tile(), { priority: 'background' }), outcome = Promise.allSettled([handle.response]);
  try {
    await vi.waitFor(() => expect(resolveFirst).toBeDefined());
    handle.promote(); scheduler.setForegroundPending(1, true);
    resolveFirst(new Response(null, { status: 503 }));
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    const result = await handle.response;
    expect(result.data.byteLength).toBe(12); result.release();
  } finally { protocol.dispose(); scheduler.dispose(); await outcome; }
});

it('charges cached and delivered bytes separately and recovers after release', async () => {
  const budget = createPreparationBudget(24), fetchImpl = vi.fn<typeof fetch>(async () => sized()), { protocol } = scheduled(fetchImpl, budget);
  const first = await protocol.requestTile(tile(), { priority: 'background' }).response;
  expect(budget.snapshot()).toEqual({ 'raster-compressed': 12, 'raster-delivered': 12 });
  await expect(protocol.requestTile(tile()).response).rejects.toThrow('Raster delivery budget exhausted');
  expect(fetchImpl).toHaveBeenCalledOnce();
  first.release(); first.release();
  expect(budget.used).toBe(0);
  const second = await protocol.requestTile(tile()).response;
  expect(new Uint8Array(second.data)).toEqual(new Uint8Array(first.data));
  expect(budget.used).toBe(24);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  protocol.evictBuild();
  expect(budget.snapshot()).toEqual({ 'raster-delivered': 12 });
  second.release();
  expect(budget.used).toBe(0);
});

it('evicts unreferenced compressed cache entries when the shared budget fills', async () => {
  const budget = createPreparationBudget(36), fetchImpl = vi.fn<typeof fetch>(async () => sized()), { protocol } = scheduled(fetchImpl, budget);
  for (let i = 0; i < 3; i++) {
    const result = await protocol.requestTile(tile(i)).response;
    expect(budget.used).toBeLessThanOrEqual(36);
    result.release();
  }
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  expect(protocol.stats().cachedTiles).toBe(2);
  protocol.evictBuild();
  expect(budget.used).toBe(0);
});

it('releases raster body reservation after invalid data and retries after budget pressure', async () => {
  const budget = createPreparationBudget(24), blocker = budget.reserve('other', 13)!;
  const fetchImpl = vi.fn<typeof fetch>(async () => sized()), { protocol } = scheduled(fetchImpl, budget);
  try {
    await expect(protocol.requestTile(tile()).response).rejects.toThrow('budget exhausted');
    expect(budget.snapshot()).toEqual({ other: 13 });
    blocker.release();
    fetchImpl.mockImplementationOnce(async () => new Response(new Uint8Array(12), { headers: { 'content-type': 'image/webp', 'content-length': '12' } }));
    await expect(protocol.requestTile(tile()).response).rejects.toThrow('Invalid WebP');
    expect(budget.used).toBe(0);
    (await protocol.requestTile(tile()).response).release(); protocol.evictBuild();
    expect(budget.used).toBe(0);
  } finally { blocker.release(); }
});

it('promotes one per-tile handle and cancels one consumer without cancelling the shared transfer', async () => {
  const { fetchImpl, finish } = heldFetch(), physical: ReturnType<ReturnType<typeof createForecastRequestScheduler>['request']>[] = [];
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 4 });
  const protocol = setupSources({ request: spec => { const handle = scheduler.request(spec); physical.push(handle); return handle; } });
  const first = protocol.requestTile(tile(), { priority: 'background' }), second = protocol.requestTile(tile(), { priority: 'background' });
  const cancelled = expect(first.response).rejects.toMatchObject(aborted);
  try {
    const original = physical[0].response;
    second.promote(); second.promote();
    expect(scheduler.detail().backgroundActive).toBe(0);
    expect(physical).toHaveLength(1);
    expect(physical[0].response).toBe(original);
    first.cancel(); await cancelled;
    expect(fetchImpl.mock.calls[0][1]!.signal!.aborted).toBe(false);
    finish[0](webp());
    const result = await second.response;
    expect(result.data.byteLength).toBe(12);
    result.release();
    expect(fetchImpl).toHaveBeenCalledOnce();
  } finally { protocol.dispose(); scheduler.dispose(); await Promise.allSettled([first.response, second.response]); }
});

it('charges fallback response and compressed buffers until the response body settles', async () => {
  const budget = createPreparationBudget(2 * MiB), { fetchImpl, finish } = heldFetch(), protocol = setupSources({ fetchImpl, budget });
  const handle = protocol.requestTile(tile()), body = streamedWebp({ ...cached, 'content-length': '12' });
  try {
    expect(budget.snapshot()).toEqual({ response: MiB });
    finish[0](body.response);
    await vi.waitFor(() => expect(budget.snapshot()).toEqual({ response: MiB, 'raster-compressed': 12 }));
    body.stream.enqueue(Uint8Array.from(RIFF)); body.stream.close();
    const result = await handle.response;
    expect(budget.snapshot()).toEqual({ 'raster-compressed': 12, 'raster-delivered': 12 });
    result.release(); protocol.evictBuild();
    expect(budget.used).toBe(0);
  } finally { protocol.dispose(); await Promise.allSettled([handle.response]); }
});

it('settles the scheduler and releases the reader and budget when raster allocation fails', async () => {
  const budget = createPreparationBudget(4 * MiB), failedResponse = sized();
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(failedResponse).mockResolvedValueOnce(sized());
  const { scheduler, protocol } = scheduled(fetchImpl, budget, { budget, maxActive: 1 });
  let failed = false;
  vi.stubGlobal('Uint8Array', new Proxy(globalThis.Uint8Array, { construct(target, args, newTarget) {
    if (!failed && args[0] === 12) { failed = true; throw new RangeError('allocation failed'); }
    return Reflect.construct(target, args, newTarget);
  } }));
  try {
    await expect(protocol.requestTile(tile()).response).rejects.toThrow('allocation failed');
    expect(failed).toBe(true);
    await vi.waitFor(() => expect(scheduler.stats()).toEqual({ active: 0, queued: 0 }));
    expect(failedResponse.body?.locked).toBe(false);
    expect(budget.used).toBe(0);
    (await protocol.requestTile(tile(1)).response).release(); protocol.evictBuild();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(budget.used).toBe(0);
  } finally { vi.unstubAllGlobals(); }
});

function watchedBudget(limit: number) {
  const budget = createPreparationBudget(limit), peaks: number[] = [], reserve = budget.reserve.bind(budget);
  budget.reserve = (category, bytes, priority) => { const lease = reserve(category, bytes, priority); peaks.push(budget.used); return lease; };
  return { budget, peaks };
}
/** A `bytes`-long body that starts with a valid RIFF header. */
const bigWebp = (bytes: number) => { const data = new Uint8Array(bytes); data.set(RIFF); return data; };

it.each([true, false])('streams a valid 40 KiB tile when the declared length is %s', async declared => {
  const data = bigWebp(40 * 1024);
  const protocol = setup({ fetchImpl: vi.fn(async () => webp(declared ? { 'content-length': String(data.length) } : {}, data)) });
  expect((await load(protocol)).data.byteLength).toBe(data.length);
  expect(protocol.stats()).toMatchObject({ cachedBytes: data.length, cachedTiles: 1 });
});

it('reserves the next raster capacity while the previous buffer is still held', async () => {
  const { budget, peaks } = watchedBudget(4 * MiB), body = streamedWebp();
  const protocol = setupSources({ fetchImpl: vi.fn(async () => body.response), budget }), handle = protocol.requestTile(tile());
  await vi.waitFor(() => expect(budget.snapshot()['raster-compressed']).toBe(16 * 1024));
  body.stream.enqueue(bigWebp(20 * 1024));
  await vi.waitFor(() => expect(budget.snapshot()['raster-compressed']).toBe(32 * 1024));
  body.stream.enqueue(bigWebp(20 * 1024));
  await vi.waitFor(() => expect(budget.snapshot()['raster-compressed']).toBe(64 * 1024));
  body.stream.close();
  const result = await handle.response, deltas = peaks.map(value => value - MiB);
  expect(deltas).toContain(48 * 1024);
  expect(deltas).toContain(96 * 1024);
  expect(deltas).toContain(104 * 1024);
  result.release(); protocol.evictBuild();
  expect(budget.used).toBe(0);
});

it('aborts a background stream that cannot reserve growth capacity', async () => {
  const budget = createPreparationBudget(40 * 1024), data = bigWebp(40 * 1024);
  const scheduler = createForecastRequestScheduler({ fetchImpl: vi.fn(async () => new Response(data, { headers: { 'content-type': 'image/webp' } })), budget, maxActive: 4 });
  disposals.push(scheduler.dispose);
  await expect(setup({ request: spec => scheduler.request(spec), budget }).prefetch(tile())).rejects.toThrow('budget exhausted');
  expect(budget.used).toBe(0);
});

it('releases a partial raster reservation when the reader is cancelled mid-body', async () => {
  const budget = createPreparationBudget(4 * MiB), body = streamedWebp({ 'content-type': 'image/webp' });
  const protocol = setupSources({ fetchImpl: vi.fn(async () => body.response), budget }), handle = protocol.requestTile(tile());
  await vi.waitFor(() => expect(budget.snapshot()['raster-compressed']).toBe(16 * 1024));
  body.stream.enqueue(bigWebp(20 * 1024));
  await vi.waitFor(() => expect(budget.snapshot()['raster-compressed']).toBe(32 * 1024));
  protocol.dispose();
  await expect(handle.response).rejects.toMatchObject(aborted);
  await vi.waitFor(() => expect(budget.used).toBe(0));
});

/** A fetch whose first response carries `first` and later ones `rest`. */
const twoSizes = (first: Uint8Array<ArrayBuffer>, rest: Uint8Array<ArrayBuffer>) => { let calls = 0; return vi.fn<typeof fetch>(async () => webp({}, ++calls === 1 ? first : rest)); };

it('keeps reusable cached tiles when a small streamed tile fits the admission watermark', async () => {
  const data = bigWebp(200 * 1024), fetchImpl = vi.fn<typeof fetch>(async () => webp({}, data)), budget = createPreparationBudget(1_700_000);
  const { protocol } = scheduled(fetchImpl, budget, { budget, maxActive: 4 });
  for (let i = 0; i < 4; i++) await load(protocol, i);
  expect(protocol.stats()).toMatchObject({ cachedTiles: 4, cachedBytes: 4 * 200 * 1024 });
  await load(protocol, 9);
  expect(protocol.stats().cachedTiles).toBe(5);
  await load(protocol, 0);
  expect(fetchImpl).toHaveBeenCalledTimes(5);
});

it('keeps cached tiles when background admission cannot succeed after eviction', async () => {
  const data = bigWebp(200 * 1024), budget = createPreparationBudget(128 * MiB, { foregroundReserveBytes: 24 * MiB });
  const { scheduler, protocol } = scheduled(vi.fn(async () => webp({}, data)), budget, { budget, maxActive: 8 });
  await load(protocol, 0);
  expect(protocol.stats().cachedTiles).toBe(1);
  const blocker = budget.reserve('other', 105 * MiB)!, controller = new AbortController(), prefetch = protocol.prefetch(tile(9), controller.signal);
  await vi.waitFor(() => expect(scheduler.stats().queued).toBe(1));
  controller.abort();
  await expect(prefetch).rejects.toMatchObject(aborted);
  expect(protocol.stats().cachedTiles).toBe(1);
  blocker.release();
});

it('evicts a reusable tile when that makes admission possible', async () => {
  const tiny = bigWebp(12 * 1024), budget = createPreparationBudget(512 * 1024);
  const { protocol } = scheduled(twoSizes(bigWebp(64 * 1024), tiny), budget, { budget, maxActive: 4 });
  await load(protocol, 0);
  const blocker = budget.reserve('other', 440 * 1024)!;
  expect(budget.limit - budget.used).toBe(8 * 1024);
  const result = await protocol.requestTile(tile(1)).response;
  expect(result.data.byteLength).toBe(tiny.byteLength);
  result.release();
  expect(protocol.stats().cachedTiles).toBe(1);
  blocker.release();
});

it('reconsiders cache eviction for a queued request after capacity is released', async () => {
  const tiny = bigWebp(12 * 1024), budget = createPreparationBudget(512 * 1024);
  const { scheduler, protocol } = scheduled(twoSizes(bigWebp(8 * 1024), tiny), budget, { budget, maxActive: 4 });
  await load(protocol, 0);
  const blocker = budget.reserve('other', 500 * 1024)!;
  expect(budget.limit - budget.used).toBe(4 * 1024);
  const pending = protocol.requestTile(tile(1)).response;
  await vi.waitFor(() => expect(scheduler.stats().queued).toBe(1));
  blocker.resize(480 * 1024);
  const result = await pending;
  expect(result.data.byteLength).toBe(tiny.byteLength);
  result.release();
  expect(protocol.stats().cachedTiles).toBe(1);
  blocker.release();
});

it('releases the tile lease when the request aborts right after its body is read', async () => {
  const budget = createPreparationBudget(4 * MiB), protocol = setupSources({ fetchImpl: vi.fn(async () => webp()), budget });
  let disposed = false;
  // The compacted 12-byte lease exists once the body is read; abort on the next release, before the request settles.
  budget.onRelease(() => { if (!disposed && budget.snapshot()['raster-compressed'] === 12) { disposed = true; protocol.dispose(); } });
  await expect(protocol.requestTile(tile()).response).rejects.toMatchObject(aborted);
  expect(disposed).toBe(true);
  expect(budget.used).toBe(0);
});
