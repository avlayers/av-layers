import { waitFor } from '~tests/wait-for.js';
import { expect, it, vi } from 'vitest';
import { deferred, fetchInOrder, slowCancelResponse, streamResponse, untilAbort } from '~tests/client-fetch';
import { createPreparationBudget } from './client-preparation-budget';
import { createForecastRequestScheduler, createForecastFetch, type ForecastRequestHandle, type ForecastRequestSpec } from './client-request-scheduler';

const MiB = 1024 * 1024, url = (path: string) => `https://example.test/${path}`;
/** A foreground 1 KiB wind request for `path`. */
const spec = (path: string, extra: Partial<ForecastRequestSpec> = {}): ForecastRequestSpec =>
  ({ url: url(path), priority: 'foreground', kind: 'wind', maxResponseBytes: 1024, ...extra });
const low = { priority: 'low' } as RequestInit;
const aborted = { name: 'AbortError' };
const idle = { active: 0, queued: 0 };
const streams = (count: number, init?: ResponseInit) => Array.from({ length: count }, () => streamResponse(init));
const streamFetch = (items: { response: Response }[]) => fetchInOrder(items.map(item => item.response));
const read = async (response: Promise<Response>) => (await response).arrayBuffer();
async function teardown(scheduler: { dispose(): void }, ...handles: ForecastRequestHandle[]) {
  scheduler.dispose();
  await Promise.allSettled(handles.flatMap(handle => [handle.response, handle.settled]));
}

it('holds the launch slot through the body and cancels pending point work on disposal', async () => {
  const response = streamResponse(), fetchImpl = streamFetch([response]);
  const launch = createForecastFetch({ fetchImpl, maxActive: 1 });
  const active = (await launch.fetch(url('catalog'))).arrayBuffer();
  const queued = launch.fetch(url('model'));
  expect(fetchImpl).toHaveBeenCalledOnce();
  launch.dispose();
  await Promise.all([expect(active).rejects.toMatchObject(aborted), expect(queued).rejects.toMatchObject(aborted)]);
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it('shares six slots until mixed response bodies finish', async () => {
  const items = streams(12), fetchImpl = streamFetch(items);
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 6 });
  const requests = items.map((_, i) => scheduler.fetch(url(`${i % 2 ? 'raster' : 'numeric'}/${i}`)));
  expect(fetchImpl).toHaveBeenCalledTimes(6);
  const reads = (await Promise.all(requests.slice(0, 6))).map(response => response.arrayBuffer());
  expect(scheduler.stats()).toEqual({ active: 6, queued: 6 });
  for (let i = 0; i < 6; i++) {
    items[i].stream.enqueue(new Uint8Array([i])); items[i].stream.close();
    await reads[i];
    expect(fetchImpl).toHaveBeenCalledTimes(7 + i);
  }
  const remaining = (await Promise.all(requests.slice(6))).map(response => response.arrayBuffer());
  items.slice(6).forEach(item => item.stream.close());
  await Promise.all(remaining);
  expect(scheduler.stats()).toEqual(idle);
  scheduler.dispose();
});

it('removes queued aborts and keeps the caller abort reason', async () => {
  const first = streamResponse(), fetchImpl = vi.fn<typeof fetch>(async () => first.response);
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 1, maxQueued: 1 });
  const response = await scheduler.fetch(url('first'));
  const controller = new AbortController(), reason = new Error('deadline');
  const pending = scheduler.fetch(url('queued'), { signal: controller.signal });
  await expect(scheduler.fetch(url('full'))).rejects.toThrow('queue is full');
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
  expect(scheduler.stats()).toEqual({ active: 1, queued: 0 });
  await response.body!.cancel();
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  scheduler.dispose();
});

it('cancels the active body on abort and admits waiting work', async () => {
  const first = streamResponse(), scheduler = createForecastRequestScheduler({ fetchImpl: fetchInOrder([first.response, new Response('next')]), maxActive: 1 });
  const controller = new AbortController(), response = await scheduler.fetch(url('first'), { signal: controller.signal });
  const rejected = expect(response.text()).rejects.toMatchObject(aborted);
  const next = scheduler.fetch(url('next'));
  controller.abort();
  await rejected;
  expect(first.cancel).toHaveBeenCalledOnce();
  expect(await (await next).text()).toBe('next');
  expect(scheduler.stats()).toEqual(idle);
  scheduler.dispose();
});

it('disposes active and queued work without dispatching it', async () => {
  const first = streamResponse(), fetchImpl = vi.fn<typeof fetch>(async () => first.response);
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 1 });
  const response = await scheduler.fetch(url('first'));
  const rejected = expect(scheduler.fetch(url('queued'))).rejects.toMatchObject(aborted);
  scheduler.dispose();
  await rejected;
  await expect(response.text()).rejects.toMatchObject(aborted);
  await expect(scheduler.fetch(url('later'))).rejects.toMatchObject(aborted);
  expect(first.cancel).toHaveBeenCalledOnce();
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(scheduler.stats()).toEqual(idle);
});

it('prefers queued foreground requests over speculative requests', async () => {
  const first = streamResponse(), fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(first.response).mockImplementation(async () => new Response(null));
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 1 });
  const response = await scheduler.fetch(url('first'), low);
  const prefetch = scheduler.fetch(url('prefetch'), low);
  expect(scheduler.foregroundBusy()).toBe(false);
  const foreground = scheduler.fetch(url('foreground'));
  expect(scheduler.foregroundBusy()).toBe(true);
  await response.body!.cancel();
  await Promise.all([prefetch, foreground]);
  expect(fetchImpl.mock.calls.map(call => call[0])).toEqual([url('first'), url('foreground'), url('prefetch')]);
  expect(fetchImpl.mock.calls[1]![1]).not.toHaveProperty('priority');
  expect(fetchImpl.mock.calls[2]![1]).toMatchObject(low);
  scheduler.dispose();
});

it('sends a foreground estimate before queued speculative tiles and says when it leaves the queue', async () => {
  const first = streamResponse(), fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(first.response).mockImplementation(async () => new Response(null));
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 1 });
  const tile = (i: number) => scheduler.request(spec(`tile/${i}`, { priority: 'background', kind: 'raster' }));
  const head = tile(0), tiles = [1, 2, 3].map(tile), onStart = vi.fn();
  const response = await head.response;
  const estimate = scheduler.request(spec('route-estimate', { kind: 'json', onStart }));
  expect([estimate.started, onStart.mock.calls.length]).toEqual([false, 0]);
  await response.body!.cancel();
  await estimate.response;
  expect([estimate.started, onStart.mock.calls.length]).toEqual([true, 1]);
  expect(fetchImpl.mock.calls[1]![0]).toBe(url('route-estimate'));
  // A throwing callback fails its own request and frees the slot.
  const broken = scheduler.request(spec('broken', { onStart: () => { throw new Error('onStart'); } }));
  await expect(broken.response).rejects.toThrow('onStart');
  await scheduler.request(spec('after')).response;
  expect(fetchImpl).toHaveBeenLastCalledWith(url('after'), expect.anything());
  await teardown(scheduler, head, estimate, broken, ...tiles);
});

it('releases slots after fetch and body failures', async () => {
  const broken = streamResponse();
  const fetchImpl = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('network')).mockResolvedValueOnce(broken.response).mockResolvedValueOnce(new Response('ok'));
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 1 });
  await expect(scheduler.fetch(url('error'))).rejects.toThrow('network');
  const response = await scheduler.fetch(url('broken')), pending = scheduler.fetch(url('ok'));
  const reading = response.text();
  broken.stream.error(new Error('broken body'));
  await expect(reading).rejects.toThrow('broken body');
  expect(await (await pending).text()).toBe('ok');
  expect(scheduler.stats()).toEqual(idle);
  scheduler.dispose();
});

it('retains an aborted fetch slot until its late response releases the body', async () => {
  const late = streamResponse(), headers = deferred<Response>();
  let underlying!: AbortSignal;
  const fetchImpl = vi.fn<typeof fetch>().mockImplementationOnce((_input, init) => { underlying = init!.signal!; return headers.promise; }).mockResolvedValueOnce(new Response(null));
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 1 });
  const controller = new AbortController();
  const rejected = expect(scheduler.fetch(new Request(url('first'), { signal: controller.signal }))).rejects.toMatchObject(aborted);
  const next = scheduler.fetch(url('next'));
  controller.abort();
  await rejected;
  expect(underlying.aborted).toBe(true);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(scheduler.stats()).toEqual({ active: 1, queued: 1 });
  headers.resolve(late.response);
  await next;
  await waitFor(() => expect(late.cancel).toHaveBeenCalledOnce());
  expect(scheduler.stats()).toEqual(idle);
  scheduler.dispose();
});

it.each(['abort', 'cancel'] as const)('retains a streaming slot until asynchronous %s completes', async action => {
  const slow = slowCancelResponse(), fetchImpl = fetchInOrder([slow.response, new Response(null)]);
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 1 });
  const controller = new AbortController();
  const first = await scheduler.fetch(url('first'), { signal: controller.signal });
  const next = scheduler.fetch(url('next'));
  let cancelled: Promise<unknown>;
  if (action === 'abort') {
    cancelled = expect(first.text()).rejects.toMatchObject(aborted);
    controller.abort();
    await cancelled;
  } else cancelled = first.body!.cancel();
  expect(slow.cancel).toHaveBeenCalledOnce();
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(scheduler.stats()).toEqual({ active: 1, queued: 1 });
  slow.release();
  await cancelled; await next;
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(scheduler.stats()).toEqual(idle);
  scheduler.dispose();
});

it('evicts a queued speculative request to admit foreground work when the queue is full', async () => {
  const first = streamResponse(), fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(first.response).mockImplementation(async () => new Response('ok'));
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 1, maxQueued: 2 });
  const response = await scheduler.fetch(url('active'));
  const p1Rejected = expect(scheduler.fetch(url('prefetch-1'), low)).rejects.toMatchObject(aborted);
  const p2 = scheduler.fetch(url('prefetch-2'), low);
  await expect(scheduler.fetch(url('prefetch-3'), low)).rejects.toThrow('queue is full');
  const foreground = scheduler.fetch(url('foreground'));
  await p1Rejected;
  expect(scheduler.stats()).toEqual({ active: 1, queued: 2 });
  await response.body!.cancel();
  expect(await (await foreground).text()).toBe('ok');
  expect(await (await p2).text()).toBe('ok');
  expect(fetchImpl.mock.calls.map(call => call[0])).toEqual([url('active'), url('foreground'), url('prefetch-2')]);
  scheduler.dispose();
});

it('opens eight raster requests inside 4 MiB before their bodies finish', async () => {
  const items = streams(8, { headers: { 'content-length': '12', 'content-encoding': 'identity' } }), fetchImpl = streamFetch(items);
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 8, maxInFlightBytes: 4 * MiB });
  const requests = items.map((_, i) => scheduler.fetch(url(String(i))));
  await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(8));
  expect(scheduler.stats().queued).toBe(0);
  const bodies = requests.map(read);
  items.forEach(item => { item.stream.enqueue(new Uint8Array([1])); item.stream.close(); });
  await Promise.all(bodies);
  expect(scheduler.stats()).toEqual(idle);
  scheduler.dispose();
});

it('holds further raster requests once declared bodies reach 4 MiB', async () => {
  const items = streams(6, { headers: { 'content-length': String(MiB) } }), fetchImpl = streamFetch(items);
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 8, maxInFlightBytes: 4 * MiB });
  const requests = items.map((_, i) => scheduler.fetch(url(String(i))));
  await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(4));
  await Promise.resolve();
  expect(fetchImpl).toHaveBeenCalledTimes(4);
  expect(scheduler.stats()).toEqual({ active: 4, queued: 2 });
  items.slice(0, 4).forEach(item => item.stream.close());
  await Promise.all(requests.slice(0, 4).map(read));
  await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(6));
  items.slice(4).forEach(item => item.stream.close());
  await Promise.all(requests.slice(4).map(read));
  scheduler.dispose();
});

it('retains the slot until an aborted raster body settles', async () => {
  const item = streamResponse({ headers: { 'content-length': '12' } });
  const scheduler = createForecastRequestScheduler({ fetchImpl: vi.fn(async () => item.response), maxActive: 8, maxInFlightBytes: 4 * MiB });
  const response = await scheduler.fetch(url('tile'));
  expect(scheduler.stats()).toEqual({ active: 1, queued: 0 });
  const rejected = expect(response.arrayBuffer()).rejects.toMatchObject(aborted);
  scheduler.dispose();
  await rejected;
  expect(item.cancel).toHaveBeenCalledOnce();
  expect(item.stream).toBeDefined();
});

it.each([{ maxActive: 0 }, { maxActive: 33 }, { maxActive: 1.5 }, { maxQueued: -1 }, { maxQueued: 65 }, { maxInFlightBytes: 32 * MiB + 1 }])('rejects invalid limits: %j', options => {
  expect(() => createForecastRequestScheduler(options)).toThrow('Invalid forecast request limits');
});

it('bounds the queue when byte pressure stops dispatch below the concurrency limit', async () => {
  const items = streams(80, { headers: { 'content-length': String(MiB) } }), fetchImpl = streamFetch(items);
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 8, maxQueued: 64, maxInFlightBytes: 4 * MiB });
  const requests = items.map((_, i) => scheduler.fetch(url(String(i))).catch(() => undefined));
  await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(4));
  await Promise.resolve();
  expect(scheduler.stats()).toEqual({ active: 4, queued: 64 });
  scheduler.dispose();
  await Promise.all(requests);
});

it('still dispatches an immediately admissible request with zero queue capacity', async () => {
  const scheduler = createForecastRequestScheduler({ fetchImpl: vi.fn(async () => new Response(new Uint8Array(4))), maxQueued: 0, maxInFlightBytes: 4 * MiB });
  const response = await scheduler.fetch(url('now'));
  expect(response).toBeInstanceOf(Response);
  await response.arrayBuffer();
  expect(scheduler.stats()).toEqual(idle);
  scheduler.dispose();
});

it('keeps eight live bodies while headers arrive immediately', async () => {
  const items = streams(10, { headers: { 'content-length': '12', 'content-encoding': 'identity' } });
  const scheduler = createForecastRequestScheduler({ fetchImpl: streamFetch(items), maxActive: 8 });
  const requests = items.map((_, i) => scheduler.fetch(url(String(i))).catch(() => null));
  await waitFor(() => expect(scheduler.detail().live).toBe(8));
  expect(scheduler.stats()).toEqual({ active: 8, queued: 2 });
  const reader = (await requests[0])!.body!.getReader();
  items[0].stream.enqueue(new Uint8Array([1])); items[0].stream.close();
  await reader.read(); await reader.read();
  await waitFor(() => expect(scheduler.detail().live).toBe(8));
  expect(scheduler.stats()).toEqual({ active: 8, queued: 1 });
  for (const item of items) { try { item.stream.close(); } catch { /* already closed */ } }
  scheduler.dispose();
});

it('keeps speculative count and byte headroom while a full background queue admits the selected frame', async () => {
  const scheduler = createForecastRequestScheduler({ fetchImpl: streamFetch(streams(70)), maxActive: 8, maxInFlightBytes: 4 * MiB, maxQueued: 64 });
  const raster = { kind: 'raster', maxResponseBytes: MiB, initialReserveBytes: MiB } as const;
  const background = Array.from({ length: 68 }, (_, i) => scheduler.request({ ...spec(`bg/${i}`, raster), priority: 'background' }).response.catch(() => null));
  await waitFor(() => expect(scheduler.detail().backgroundActive).toBe(2));
  expect(scheduler.detail().backgroundBytes).toBeLessThanOrEqual(2 * MiB);
  expect(scheduler.stats()).toEqual({ active: 2, queued: 64 });
  const selected = scheduler.request(spec('selected', raster));
  await waitFor(() => expect(scheduler.stats().active).toBe(3));
  expect(scheduler.detail().live).toBeLessThanOrEqual(8);
  expect(scheduler.stats().active).toBe(3);
  scheduler.dispose();
  await Promise.all(background);
  await selected.settled;
  expect(scheduler.detail().bodyBytes).toBe(0);
});

it('reserves unknown, malformed and compressed lengths at the header watermark', async () => {
  const responses = ([{}, { 'content-length': '12x' }, { 'content-length': '10', 'content-encoding': 'gzip' }, { 'content-length': '12', 'content-encoding': 'identity' }] as Record<string, string>[])
    .map(headers => new Response(new ReadableStream<Uint8Array>({ start() {} }), { headers }));
  const scheduler = createForecastRequestScheduler({ fetchImpl: fetchInOrder(responses), maxActive: 8, maxInFlightBytes: 4 * MiB });
  const requests = [0, 1, 2, 3].map(i => scheduler.fetch(url(String(i))));
  await waitFor(() => expect(scheduler.detail().active).toBe(4));
  expect(scheduler.detail().bodyBytes).toBe(3 * MiB + 12);
  scheduler.dispose();
  await Promise.allSettled(requests);
});

it('rejects an oversized task and starts smaller runnable work past a non-fitting head', async () => {
  const first = deferred<Response>();
  const fetchImpl = vi.fn<typeof fetch>(input => String(input).includes('/large-1') ? first.promise : Promise.resolve(new Response(new Uint8Array(4))));
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 8, maxInFlightBytes: 4 * MiB });
  expect(() => scheduler.request(spec('too-big', { maxResponseBytes: 5 * MiB, exactResponseBytes: 5 * MiB }))).toThrow('exceeds its class bound');
  expect(() => scheduler.request(spec('big-bg', { priority: 'background', maxResponseBytes: 3 * MiB, exactResponseBytes: 3 * MiB }))).toThrow('exceeds its class bound');
  const large = scheduler.request(spec('large-1', { kind: 'raster', maxResponseBytes: 4 * MiB, exactResponseBytes: 3 * MiB }));
  const blocked = scheduler.request(spec('large-2', { kind: 'json', maxResponseBytes: 4 * MiB, exactResponseBytes: 3 * MiB }));
  const small = scheduler.request(spec('small', { kind: 'json', maxResponseBytes: 4 * MiB, exactResponseBytes: MiB }));
  await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
  expect(fetchImpl.mock.calls.map(call => call[0])).toEqual([url('large-1'), url('small')]);
  first.resolve(new Response(new Uint8Array(4)));
  await large.response; await small.response;
  await teardown(scheduler, large, blocked, small);
});

it('retains admission through a late response body cancellation', async () => {
  const slow = slowCancelResponse(), headers = deferred<Response>();
  const scheduler = createForecastRequestScheduler({ maxActive: 1, fetchImpl: vi.fn(() => headers.promise) });
  const handle = scheduler.request(spec('late', { kind: 'raster', maxResponseBytes: 4 * MiB }));
  handle.cancel(new DOMException('gone', 'AbortError'));
  await expect(handle.response).rejects.toMatchObject(aborted);
  let settled = false;
  void handle.settled.then(() => { settled = true; });
  expect(scheduler.stats()).toEqual({ active: 1, queued: 0 });
  headers.resolve(slow.response);
  await waitFor(() => expect(slow.cancel).toHaveBeenCalledOnce());
  expect(settled).toBe(false);
  expect(scheduler.detail().bodyBytes).toBe(16 * 1024);
  slow.release();
  await handle.settled;
  expect(settled).toBe(true);
  expect(scheduler.detail().bodyBytes).toBe(0);
  scheduler.dispose();
});

it('releases a streaming body once across repeated cancellation', async () => {
  const item = streamResponse(), scheduler = createForecastRequestScheduler({ maxActive: 1, fetchImpl: vi.fn(async () => item.response) });
  const handle = scheduler.request(spec('body', { maxResponseBytes: 4 * MiB }));
  const reader = (await handle.response).body!.getReader();
  item.stream.enqueue(new Uint8Array([1]));
  await reader.read();
  handle.cancel(); handle.cancel();
  await handle.settled;
  expect(scheduler.detail()).toMatchObject({ active: 0, queued: 0, bodyBytes: 0, backgroundBytes: 0 });
  scheduler.dispose();
});

it('promotes queued speculative work without a duplicate fetch', async () => {
  const first = deferred<Response>(), fetchImpl = vi.fn<typeof fetch>().mockReturnValueOnce(first.promise).mockImplementation(async () => new Response(null));
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 1 });
  const foreground = scheduler.fetch(url('foreground'));
  const background = scheduler.request(spec('promoted', { priority: 'background', preferBackground: true, kind: 'raster', maxResponseBytes: 2 * MiB }));
  expect(scheduler.stats()).toEqual({ active: 1, queued: 1 });
  background.promote(); background.promote();
  first.resolve(new Response(null));
  await foreground; await background.response;
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(fetchImpl.mock.calls[1]![1]).toMatchObject({ priority: 'high' });
  expect(scheduler.stats()).toEqual(idle);
  scheduler.dispose();
  await background.settled;
});

it('keeps a hidden encoding reservation conservative instead of trusting the wire length', async () => {
  const responses = ([{ 'content-length': '12' }, { 'content-length': '12', 'content-encoding': 'br' }] as Record<string, string>[]).map(headers => new Response(new ReadableStream<Uint8Array>({ start() {} }), { headers }));
  const scheduler = createForecastRequestScheduler({ fetchImpl: fetchInOrder(responses), maxActive: 4, maxInFlightBytes: 4 * MiB });
  const requests = [0, 1].map(i => scheduler.fetch(url(String(i))).catch(() => null));
  await waitFor(() => expect(scheduler.detail().active).toBe(2));
  expect(scheduler.detail().bodyBytes).toBe(2 * MiB);
  scheduler.dispose();
  await Promise.all(requests);
});

it('makes promotion after settlement a no-op and never releases background ownership twice', async () => {
  const headers = deferred<Response>();
  const scheduler = createForecastRequestScheduler({ maxActive: 4, maxBackgroundActive: 1, maxInFlightBytes: 4 * MiB, fetchImpl: vi.fn(() => headers.promise) });
  const background = scheduler.request(spec('bg', { priority: 'background', kind: 'raster' }));
  expect(scheduler.detail()).toMatchObject({ backgroundActive: 1, backgroundBytes: 1024 });
  headers.resolve(new Response(null));
  await background.response; await background.settled;
  expect(scheduler.detail()).toMatchObject({ backgroundActive: 0, backgroundBytes: 0, active: 0 });
  background.promote(); background.promote();
  expect(scheduler.detail()).toMatchObject({ backgroundActive: 0, backgroundBytes: 0, active: 0 });
  scheduler.dispose();
});

it('dispatches a small explicit request under a tiny byte ceiling', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null));
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 4, maxInFlightBytes: 64 * 1024, maxBackgroundBytes: 64 * 1024 });
  const handle = scheduler.request(spec('small', { kind: 'json' }));
  expect(await handle.response).toBeInstanceOf(Response);
  await handle.settled;
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(scheduler.detail().bodyBytes).toBe(0);
  scheduler.dispose();
});

it('reserves only the initial admission watermark before headers arrive', async () => {
  const scheduler = createForecastRequestScheduler({ fetchImpl: vi.fn(() => new Promise<Response>(() => {})), maxActive: 4, maxInFlightBytes: 4 * MiB });
  const handle = scheduler.request(spec('unknown', { kind: 'raster', maxResponseBytes: 3 * MiB }));
  await waitFor(() => expect(scheduler.detail().bodyBytes).toBe(16 * 1024));
  scheduler.dispose();
  await handle.response.catch(() => {});
});

it('rejects a body that exceeds its exact admitted size', async () => {
  const chunk = new Uint8Array(600), body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(chunk); controller.enqueue(chunk); } });
  const scheduler = createForecastRequestScheduler({ fetchImpl: vi.fn(async () => new Response(body)), maxActive: 4, maxInFlightBytes: 4 * MiB });
  const handle = scheduler.request(spec('exact', { maxResponseBytes: 4096, exactResponseBytes: 1024 }));
  await expect(read(handle.response)).rejects.toThrow('exceeds its admitted size');
  await handle.settled;
  expect(scheduler.detail()).toMatchObject({ active: 0, bodyBytes: 0 });
  scheduler.dispose();
});

it('admits a small background request under a tiny scheduler with reserved foreground headroom', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null));
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 4, maxInFlightBytes: 64 * 1024, maxBackgroundBytes: 32 * 1024, maxBackgroundActive: 2 });
  const handle = scheduler.request(spec('bg-small', { priority: 'background', kind: 'raster' }));
  expect(await handle.response).toBeInstanceOf(Response);
  await handle.settled;
  expect(fetchImpl).toHaveBeenCalledOnce();
  scheduler.dispose();
});

it.each([16, 24, 32])('admits all %i configured foreground slots and bounds the queue', async limit => {
  const fetchImpl = streamFetch(streams(limit));
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: limit, maxInFlightBytes: 32 * MiB, maxQueued: 1 });
  const handles = Array.from({ length: limit + 2 }, (_, i) => scheduler.request(spec(String(i), { kind: 'json' })));
  try {
    expect(fetchImpl).toHaveBeenCalledTimes(limit);
    expect(scheduler.stats()).toEqual({ active: limit, queued: 1 });
    await expect(handles[limit + 1].response).rejects.toThrow('queue is full');
  } finally { await teardown(scheduler, ...handles); }
});

it('defaults to twenty background bodies and reserves four starts and four MiB', async () => {
  const fetchImpl = streamFetch(streams(24)), scheduler = createForecastRequestScheduler({ fetchImpl });
  const handles = Array.from({ length: 21 }, (_, i) => scheduler.request(spec(`bg/${i}`, { priority: 'background', kind: 'raster', maxResponseBytes: MiB, initialReserveBytes: MiB })));
  handles.forEach(handle => void handle.response.catch(() => {}));
  try {
    expect(fetchImpl).toHaveBeenCalledTimes(20);
    expect(scheduler.detail()).toMatchObject({ active: 20, queued: 1, backgroundActive: 20, backgroundBytes: 20 * MiB, bodyBytes: 20 * MiB });
    for (let i = 0; i < 4; i++) handles.push(scheduler.request(spec(`fg/${i}`, { maxResponseBytes: MiB, exactResponseBytes: MiB })));
    handles.forEach(handle => void handle.response.catch(() => {}));
    expect(fetchImpl).toHaveBeenCalledTimes(24);
    expect(scheduler.detail()).toMatchObject({ active: 24, queued: 1, bodyBytes: 24 * MiB });
  } finally { await teardown(scheduler, ...handles); }
});

it('gives intent the next background slot after the foreground gate opens', async () => {
  const fetchImpl = streamFetch(streams(3));
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 4, maxBackgroundActive: 1 });
  scheduler.setForegroundPending(1, true);
  const walk = scheduler.request(spec('walk', { priority: 'background' }));
  const intent = scheduler.request(spec('intent', { priority: 'background', preferBackground: true }));
  const selected = scheduler.request(spec('selected'));
  try {
    expect(selected.started).toBe(true);
    expect(intent.started).toBe(false);
    scheduler.setForegroundPending(2, false);
    expect(intent.started).toBe(true);
    expect(walk.started).toBe(false);
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ priority: 'high' });
    expect(fetchImpl.mock.calls[1]![1]).toMatchObject(low);
    expect(scheduler.detail()).toMatchObject({ active: 2, backgroundActive: 1, queued: 1 });
  } finally { await teardown(scheduler, walk, intent, selected); }
});

it.each(['queued', 'active', 'body'] as const)('promotes the same %s handle and promise without a duplicate transfer', async phase => {
  const item = streamResponse(), headers = deferred<Response>();
  const fetchImpl = vi.fn<typeof fetch>((input, init) => String(input).endsWith('/hold') ? untilAbort(init) : headers.promise);
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 2, maxBackgroundActive: 1, maxInFlightBytes: 4 * MiB, maxBackgroundBytes: 2 * MiB });
  const background = { priority: 'background', maxResponseBytes: MiB } as const;
  const hold = phase === 'queued' ? [scheduler.request(spec('hold', background))] : [];
  const handle = scheduler.request(spec('target', background)), original = handle.response;
  [handle, ...hold].forEach(item => void item.response.catch(() => {}));
  try {
    if (phase === 'body') { headers.resolve(item.response); await handle.response; }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    handle.promote(); handle.promote();
    expect(handle.response).toBe(original);
    expect(fetchImpl).toHaveBeenCalledTimes(phase === 'queued' ? 2 : 1);
    expect(scheduler.detail().backgroundActive).toBe(phase === 'queued' ? 1 : 0);
    headers.resolve(item.response);
    const reading = (await original).arrayBuffer();
    item.stream.enqueue(new Uint8Array([1, 2])); item.stream.close();
    expect(Array.from(new Uint8Array(await reading))).toEqual([1, 2]);
    await handle.settled;
  } finally { await teardown(scheduler, handle, ...hold); }
});

it.each(['complete', 'cancel', 'failure'] as const)('pauses new background admission until selected %s releases its epoch', async outcome => {
  const items = streams(3), fetchImpl = streamFetch(items);
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 4, maxBackgroundActive: 2, maxInFlightBytes: 4 * MiB, maxBackgroundBytes: 2 * MiB });
  const first = scheduler.request(spec('first', { priority: 'background' })), handles = [first];
  void first.response.catch(() => {});
  try {
    const response = await first.response;
    scheduler.setForegroundPending(2, true);
    scheduler.setForegroundPending(1, false);
    const selected = scheduler.request(spec('selected'));
    handles.push(selected);
    const completion = (await selected.response).arrayBuffer().catch(() => undefined).finally(() => scheduler.setForegroundPending(2, false));
    const next = scheduler.request(spec('next', { priority: 'background' }));
    handles.push(next);
    void next.response.catch(() => {});
    const reading = response.arrayBuffer();
    items[0].stream.close(); await reading; await first.settled;
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(scheduler.stats()).toEqual({ active: 1, queued: 1 });
    if (outcome === 'complete') items[1].stream.close();
    else if (outcome === 'failure') items[1].stream.error(new Error('broken selected body'));
    else selected.cancel();
    await completion;
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const body = (await next.response).arrayBuffer(); items[2].stream.close(); await body;
    await next.settled;
  } finally { await teardown(scheduler, ...handles); }
});

it('releases queued and active reservations after cancellation', async () => {
  const fetchImpl = fetchInOrder([streamResponse().response, new Response(null)]);
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxActive: 2, maxBackgroundActive: 1, maxInFlightBytes: 4 * MiB, maxBackgroundBytes: MiB });
  const exact = { priority: 'background', maxResponseBytes: MiB, exactResponseBytes: MiB } as const;
  const active = scheduler.request(spec('active', exact)), queued = scheduler.request(spec('queued', exact));
  const queuedRejection = expect(queued.response).rejects.toMatchObject(aborted);
  try {
    await active.response;
    queued.cancel(); await queuedRejection; await queued.settled;
    expect(scheduler.detail()).toMatchObject({ active: 1, queued: 0, bodyBytes: MiB, backgroundBytes: MiB });
    active.cancel(); await active.settled;
    expect(scheduler.detail()).toMatchObject({ active: 0, queued: 0, bodyBytes: 0, backgroundBytes: 0, backgroundActive: 0 });
    const replacement = scheduler.request(spec('replacement', { priority: 'background', maxResponseBytes: MiB }));
    await replacement.response; await replacement.settled;
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  } finally { scheduler.dispose(); }
});

it.each(['declared', 'streamed'] as const)('accepts the exact response bound and rejects one byte beyond it (%s)', async mode => {
  const fetchImpl = vi.fn<typeof fetch>(async input => {
    const bytes = String(input).endsWith('/over') ? 1025 : 1024;
    return new Response(new Uint8Array(bytes), mode === 'declared' ? { headers: { 'content-length': String(bytes), 'content-encoding': 'identity' } } : undefined);
  });
  const scheduler = createForecastRequestScheduler({ fetchImpl, maxInFlightBytes: 4 * MiB });
  try {
    const exact = scheduler.request(spec('exact'));
    expect((await read(exact.response)).byteLength).toBe(1024);
    await exact.settled;
    const over = scheduler.request(spec('over'));
    await expect(read(over.response)).rejects.toThrow('exceeds its admitted size');
    await over.settled;
    expect(scheduler.detail()).toMatchObject({ active: 0, bodyBytes: 0 });
  } finally { scheduler.dispose(); }
});

it('passes explicit request security options to fetch', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null)), scheduler = createForecastRequestScheduler({ fetchImpl });
  const init = { signal: new AbortController().signal, redirect: 'error', headers: { accept: 'image/webp' }, credentials: 'omit' } as const;
  try {
    const handle = scheduler.request(spec('tile', { kind: 'raster', init }));
    await handle.response; await handle.settled;
    const sent = fetchImpl.mock.calls[0][1]!;
    expect(sent.redirect).toBe('error');
    expect(sent.credentials).toBe('omit');
    expect(new Headers(sent.headers).get('accept')).toBe('image/webp');
    expect(sent.signal).toBeDefined();
  } finally { scheduler.dispose(); }
});

it('propagates the caller signal from an explicit request to its physical transfer', async () => {
  const fetchImpl = vi.fn<typeof fetch>((_input, init) => untilAbort(init)), scheduler = createForecastRequestScheduler({ fetchImpl });
  const controller = new AbortController(), handle = scheduler.request(spec('tile', { kind: 'raster', init: { signal: controller.signal } }));
  const result = handle.response.then(() => 'resolved', () => 'rejected');
  try {
    controller.abort();
    expect(fetchImpl.mock.calls[0][1]!.signal!.aborted).toBe(true);
    expect(await result).toBe('rejected');
    await handle.settled;
  } finally { scheduler.dispose(); await result; await handle.settled; }
});

it('waits for shared budget pressure and holds response bytes until body settlement', async () => {
  const budget = createPreparationBudget(2048), blocker = budget.reserve('other', 2048)!;
  const item = streamResponse(), fetchImpl = vi.fn<typeof fetch>(async () => item.response);
  const scheduler = createForecastRequestScheduler({ fetchImpl, budget, maxActive: 2, maxInFlightBytes: 4 * MiB });
  const handle = scheduler.request(spec('budget'));
  try {
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(scheduler.stats()).toEqual({ active: 0, queued: 1 });
    blocker.release();
    await waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
    const response = await handle.response;
    expect(budget.snapshot()).toEqual({ response: 1024 });
    const reading = response.arrayBuffer();
    item.stream.enqueue(new Uint8Array(10)); item.stream.close();
    await reading; await handle.settled;
    expect(budget.used).toBe(0);
  } finally { blocker.release(); await teardown(scheduler, handle); }
});

it('releases the shared response reservation after asynchronous body cancellation', async () => {
  const budget = createPreparationBudget(2048), slow = slowCancelResponse();
  const scheduler = createForecastRequestScheduler({ budget, fetchImpl: vi.fn(async () => slow.response) });
  const handle = scheduler.request(spec('cancel'));
  try {
    await handle.response; handle.cancel();
    expect(budget.used).toBe(1024);
    slow.release(); await handle.settled;
    expect(budget.used).toBe(0);
  } finally { scheduler.dispose(); }
});

it('rejects requests that can never fit the shared preparation budget', async () => {
  const budget = createPreparationBudget(512), fetchImpl = vi.fn<typeof fetch>(), scheduler = createForecastRequestScheduler({ budget, fetchImpl });
  try {
    await expect(scheduler.fetch(url('unbounded'))).rejects.toThrow('exceeds preparation budget');
    expect(() => scheduler.request(spec('bounded'))).toThrow('exceeds preparation budget');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(scheduler.stats()).toEqual(idle);
  } finally { scheduler.dispose(); }
});

it('grows an identity reservation to the streamed body bytes', async () => {
  const budget = createPreparationBudget(4096), item = streamResponse({ headers: { 'content-length': '10', 'content-encoding': 'identity' } });
  const scheduler = createForecastRequestScheduler({ budget, fetchImpl: vi.fn(async () => item.response) });
  const handle = scheduler.request(spec('body'));
  try {
    const response = await handle.response;
    expect(budget.used).toBe(10);
    const reading = response.arrayBuffer();
    item.stream.enqueue(new Uint8Array(512)); item.stream.close();
    expect((await reading).byteLength).toBe(512);
    await handle.settled;
    expect(budget.used).toBe(0);
  } finally { scheduler.dispose(); }
});

it('grows a legacy fetch reservation to the consumed body bytes and releases it', async () => {
  const budget = createPreparationBudget(2 * MiB), item = streamResponse();
  const scheduler = createForecastRequestScheduler({ budget, fetchImpl: vi.fn(async () => item.response) });
  try {
    const reader = (await scheduler.fetch(url('body'))).body!.getReader();
    item.stream.enqueue(new Uint8Array(MiB + 128));
    expect((await reader.read()).value!.byteLength).toBe(MiB + 128);
    expect(budget.used).toBe(MiB + 128);
    item.stream.close(); await reader.read();
    expect(budget.used).toBe(0);
  } finally { scheduler.dispose(); }
});

it('admits a precharged response when destination claims fill the shared budget', async () => {
  const budget = createPreparationBudget(2048), destination = budget.reserve('wind-numeric', 1024)!, lease = budget.reserve('response', 1024)!;
  const item = streamResponse(), fetchImpl = vi.fn<typeof fetch>(async () => item.response), scheduler = createForecastRequestScheduler({ budget, fetchImpl });
  const handle = scheduler.request(spec('precharged', { responseLease: { budget, lease } }));
  try {
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(budget.used).toBe(2048);
    const reading = (await handle.response).arrayBuffer();
    item.stream.enqueue(new Uint8Array(10)); item.stream.close(); await reading; await handle.settled;
    expect(budget.snapshot()).toEqual({ 'wind-numeric': 1024 });
    expect(lease.bytes).toBe(0);
  } finally { scheduler.dispose(); destination.release(); }
});

it('releases a transferred queued lease on cancellation without touching other claims', async () => {
  const budget = createPreparationBudget(4096), item = streamResponse();
  const scheduler = createForecastRequestScheduler({ budget, maxActive: 1, fetchImpl: vi.fn(async () => item.response) });
  const first = scheduler.request(spec('first')), lease = budget.reserve('response', 1024)!;
  const queued = scheduler.request(spec('queued', { responseLease: { budget, lease } }));
  const rejection = expect(queued.response).rejects.toMatchObject(aborted);
  try {
    await first.response;
    expect(budget.used).toBe(2048);
    queued.cancel(); await rejection; await queued.settled;
    expect(lease.bytes).toBe(0); expect(budget.used).toBe(1024);
    first.cancel(); await first.settled;
    expect(budget.used).toBe(0);
  } finally { scheduler.dispose(); }
});

it('rejects mismatched or duplicate response lease transfers without taking ownership', async () => {
  const budget = createPreparationBudget(4096), other = createPreparationBudget(4096), lease = budget.reserve('response', 1024)!;
  const item = streamResponse(), scheduler = createForecastRequestScheduler({ budget, fetchImpl: vi.fn(async () => item.response) });
  try {
    expect(() => scheduler.request(spec('precharged', { responseLease: { budget: other, lease } }))).toThrow('Invalid forecast response lease');
    expect(() => scheduler.request(spec('precharged', { maxResponseBytes: 2048, responseLease: { budget, lease } }))).toThrow('Invalid forecast response lease');
    expect(lease.bytes).toBe(1024);
    const first = scheduler.request(spec('precharged', { responseLease: { budget, lease } }));
    expect(() => scheduler.request(spec('precharged', { responseLease: { budget, lease } }))).toThrow('Invalid forecast response lease');
    await first.response; first.cancel(); await first.settled;
    expect(budget.used).toBe(0);
  } finally { scheduler.dispose(); lease.release(); }
});

it('releases transferred reservations when admission rejects or the signal is already aborted', async () => {
  const budget = createPreparationBudget(4096), item = streamResponse();
  const scheduler = createForecastRequestScheduler({ budget, maxActive: 1, maxQueued: 0, fetchImpl: vi.fn(async () => item.response) });
  const first = scheduler.request(spec('first'));
  try {
    await first.response;
    const rejectedLease = budget.reserve('response', 1024)!;
    const rejected = scheduler.request(spec('full', { responseLease: { budget, lease: rejectedLease } }));
    await expect(rejected.response).rejects.toThrow('queue is full'); await rejected.settled;
    expect(rejectedLease.bytes).toBe(0);
    const abortedLease = budget.reserve('response', 1024)!;
    const cancelled = scheduler.request(spec('aborted', { init: { signal: AbortSignal.abort() }, responseLease: { budget, lease: abortedLease } }));
    await expect(cancelled.response).rejects.toMatchObject(aborted); await cancelled.settled;
    expect(abortedLease.bytes).toBe(0);
    expect(budget.used).toBe(1024);
    first.cancel(); await first.settled;
    expect(budget.used).toBe(0);
  } finally { scheduler.dispose(); }
});

it('reports whether a physical handle has started across queuing and cancellation', async () => {
  const item = streamResponse(), scheduler = createForecastRequestScheduler({ maxActive: 1, fetchImpl: vi.fn(async () => item.response) });
  const active = scheduler.request(spec('active')), queued = scheduler.request(spec('queued'));
  const rejection = expect(queued.response).rejects.toMatchObject(aborted);
  try {
    expect(active.started).toBe(true);
    expect(queued.started).toBe(false);
    queued.cancel(); await rejection; await queued.settled;
    expect(queued.started).toBe(false);
    await active.response; active.cancel(); await active.settled;
    expect(active.started).toBe(true);
  } finally { scheduler.dispose(); }
});

it('rejects forged and cross-scheduler reuse without consuming the real lease', async () => {
  const budget = createPreparationBudget(4096), other = createPreparationBudget(4096), item = streamResponse();
  const scheduler = createForecastRequestScheduler({ budget, fetchImpl: vi.fn(async () => item.response) });
  const second = createForecastRequestScheduler({ budget, fetchImpl: vi.fn(async () => new Response(null)) });
  const foreign = other.reserve('response', 1024)!, lease = budget.reserve('response', 1024)!;
  try {
    expect(() => scheduler.request(spec('precharge', { responseLease: { budget, lease: foreign } }))).toThrow('Invalid forecast response lease');
    expect(() => scheduler.request(spec('precharge', { responseLease: { budget, lease: { bytes: 1024, resize: () => true, release() {} } } }))).toThrow('Invalid forecast response lease');
    expect(foreign.bytes).toBe(1024);
    const handle = scheduler.request(spec('precharge', { responseLease: { budget, lease } }));
    expect(lease.bytes).toBe(0);
    expect(lease.resize(512)).toBe(false); lease.release();
    expect(() => second.request(spec('precharge', { responseLease: { budget, lease } }))).toThrow('Invalid forecast response lease');
    expect(budget.used).toBe(1024);
    await handle.response; handle.cancel(); await handle.settled;
    expect(budget.used).toBe(0);
  } finally { scheduler.dispose(); second.dispose(); foreign.release(); lease.release(); }
});

it('preserves foreground processing capacity when a precharged background request is gated', async () => {
  const budget = createPreparationBudget(12 * MiB, { foregroundReserveBytes: 8 * MiB });
  const numeric = budget.reserve('wind-numeric', 3 * MiB, 'background')!, precharge = budget.reserve('response', MiB, 'background')!;
  const items = streams(2), scheduler = createForecastRequestScheduler({ budget, fetchImpl: streamFetch(items) });
  scheduler.setForegroundPending(1, true);
  const background = scheduler.request(spec('bg', { priority: 'background', maxResponseBytes: MiB, responseLease: { budget, lease: precharge } }));
  const foreground = scheduler.request(spec('fg', { kind: 'raster', maxResponseBytes: MiB }));
  const outcomes = Promise.allSettled([background.response, foreground.response]);
  try {
    expect(scheduler.stats()).toEqual({ active: 1, queued: 1 });
    const processing = budget.reserve('raster-compressed', 4 * MiB, 'foreground');
    expect(processing).not.toBeNull();
    expect(budget.reserve('other', 1, 'background')).toBeNull();
    const reading = (await foreground.response).arrayBuffer(); items[0].stream.close(); await reading; await foreground.settled;
    processing!.release(); scheduler.setForegroundPending(1, false);
    const next = (await background.response).arrayBuffer(); items[1].stream.close(); await next; await background.settled;
  } finally { scheduler.dispose(); numeric.release(); await outcomes; }
  expect(budget.used).toBe(0);
});

it('grows an unknown-length admission as streamed bytes pass the initial reserve', async () => {
  const item = streamResponse({ headers: { 'content-type': 'image/webp' } });
  const scheduler = createForecastRequestScheduler({ fetchImpl: vi.fn(async () => item.response), maxInFlightBytes: 4 * MiB });
  const handle = scheduler.request(spec('tile', { kind: 'raster', maxResponseBytes: MiB }));
  try {
    const body = (await handle.response).body!.getReader();
    expect(scheduler.detail().bodyBytes).toBe(16 * 1024);
    item.stream.enqueue(new Uint8Array(20 * 1024));
    expect((await body.read()).value!.byteLength).toBe(20 * 1024);
    expect(scheduler.detail().bodyBytes).toBe(20 * 1024);
    item.stream.close();
    expect((await body.read()).done).toBe(true);
    await handle.settled;
    expect(scheduler.detail()).toMatchObject({ active: 0, bodyBytes: 0 });
  } finally { await teardown(scheduler, handle); }
});

it('delivers error responses whose length differs from the exact payload size', async () => {
  const scheduler = createForecastRequestScheduler({ fetchImpl: vi.fn(async () => new Response('missing', { status: 404, headers: { 'content-length': '7', 'content-type': 'text/plain' } })), maxInFlightBytes: 4 * MiB });
  const handle = scheduler.request(spec('missing', { exactResponseBytes: 1024 }));
  try {
    const response = await handle.response;
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('missing');
    await handle.settled;
  } finally { await teardown(scheduler, handle); }
});

it('rejects an exact response that ends short', async () => {
  const item = streamResponse(), scheduler = createForecastRequestScheduler({ fetchImpl: vi.fn(async () => item.response), maxInFlightBytes: 4 * MiB });
  const handle = scheduler.request(spec('short', { exactResponseBytes: 1024 }));
  try {
    const reading = (await handle.response).arrayBuffer();
    item.stream.enqueue(new Uint8Array(512)); item.stream.close();
    await expect(reading).rejects.toThrow('does not match its exact size');
    await handle.settled;
  } finally { await teardown(scheduler, handle); }
});

it('cancels the physical body when a declared length exceeds remaining capacity', async () => {
  const item = streamResponse({ headers: { 'content-length': '4096', 'content-encoding': 'identity', 'content-type': 'image/webp' } });
  const budget = createPreparationBudget(2048), scheduler = createForecastRequestScheduler({ budget, fetchImpl: vi.fn(async () => item.response) });
  const handle = scheduler.request(spec('large', { kind: 'raster', maxResponseBytes: 4096, initialReserveBytes: 1024 }));
  try {
    await expect(handle.response).rejects.toThrow('budget');
    await waitFor(() => expect(item.cancel).toHaveBeenCalled());
    expect(budget.used).toBe(0);
  } finally { await teardown(scheduler, handle); }
});

it('promotes a streaming reservation so selected growth uses foreground capacity', async () => {
  const item = streamResponse(), budget = createPreparationBudget(4096, { foregroundReserveBytes: 2048 });
  const scheduler = createForecastRequestScheduler({ budget, fetchImpl: vi.fn(async () => item.response) });
  const handle = scheduler.request(spec('promote', { priority: 'background', kind: 'raster', maxResponseBytes: 4096, initialReserveBytes: 2048 }));
  try {
    const reader = (await handle.response).body!.getReader();
    item.stream.enqueue(new Uint8Array(2048));
    expect((await reader.read()).value!.byteLength).toBe(2048);
    handle.promote();
    item.stream.enqueue(new Uint8Array(1024));
    expect((await reader.read()).value!.byteLength).toBe(1024);
    expect(budget.used).toBe(3072);
    item.stream.close();
    expect((await reader.read()).done).toBe(true);
    await handle.settled;
  } finally { await teardown(scheduler, handle); }
});

it('rejects a bodyless successful response that promised an exact size', async () => {
  const scheduler = createForecastRequestScheduler({ fetchImpl: vi.fn(async () => new Response(null, { status: 204 })), maxInFlightBytes: 4 * MiB });
  const handle = scheduler.request(spec('empty', { exactResponseBytes: 1024 }));
  try {
    await expect(handle.response).rejects.toThrow('does not match its exact size');
    await handle.settled;
  } finally { await teardown(scheduler, handle); }
});

it.each([
  ['delivers an oversized error status with an empty body', undefined, 1024],
  ['delivers an error status when its identity body exceeds remaining capacity', 2048, 8192]
] as const)('%s', async (_name, budget, maxResponseBytes) => {
  const item = streamResponse({ status: 404, headers: { 'content-length': '4096', 'content-encoding': 'identity' } });
  const limit = budget ? { budget: createPreparationBudget(budget) } : { maxInFlightBytes: 4 * MiB };
  const scheduler = createForecastRequestScheduler({ fetchImpl: vi.fn(async () => item.response), ...limit });
  const handle = scheduler.request(spec('error', { maxResponseBytes, exactResponseBytes: 1024 }));
  try {
    const response = await handle.response;
    expect(response.status).toBe(404);
    if (budget) await response.body?.cancel();
    else expect(await response.text()).toBe('');
    await waitFor(() => expect(item.cancel).toHaveBeenCalled());
    await handle.settled;
  } finally { await teardown(scheduler, handle); }
});

it('accepts an exact-size response whose encoded length differs', async () => {
  const response = new Response(new Uint8Array(1024), { headers: { 'content-encoding': 'gzip', 'content-length': '300' } });
  const scheduler = createForecastRequestScheduler({ fetchImpl: vi.fn(async () => response), maxInFlightBytes: 4 * MiB });
  const handle = scheduler.request(spec('compressed', { maxResponseBytes: 2048, exactResponseBytes: 1024 }));
  try {
    expect((await read(handle.response)).byteLength).toBe(1024);
    await handle.settled;
  } finally { await teardown(scheduler, handle); }
});

it('rejects a full queue with ForecastCapacityError code queue-full', async () => {
  const gate = deferred<Response>();
  const scheduler = createForecastRequestScheduler({ maxActive: 1, maxQueued: 0, fetchImpl: vi.fn(() => gate.promise) });
  const active = scheduler.request(spec('first'));
  const rejected = scheduler.request(spec('second'));
  try {
    await expect(rejected.response).rejects.toMatchObject({ name: 'ForecastCapacityError', code: 'queue-full' });
    await rejected.settled;
  } finally {
    gate.resolve(new Response('ok'));
    await teardown(scheduler, active);
  }
});

it('reclaims idle budget for foreground admission but not background admission', async () => {
  const budget = createPreparationBudget(4096);
  const idle = budget.reserve('idle', 4096)!;
  const reclaimer = vi.fn(() => { idle.release(); });
  budget.onReclaim(reclaimer);
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response('ok'));
  const scheduler = createForecastRequestScheduler({ budget, fetchImpl });
  const bg = scheduler.request(spec('bg', { priority: 'background', maxResponseBytes: 1024, initialReserveBytes: 1024 }));
  try {
    await Promise.resolve();
    expect(reclaimer).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();

    const fg = scheduler.request(spec('fg', { priority: 'foreground', maxResponseBytes: 1024, initialReserveBytes: 1024 }));
    expect((await read(fg.response)).byteLength).toBe(2);
    expect(reclaimer).toHaveBeenCalledTimes(1);
    await fg.settled;
    expect((await read(bg.response)).byteLength).toBe(2);
    await bg.settled;
  } finally {
    idle.release();
    await teardown(scheduler, bg);
  }
});
