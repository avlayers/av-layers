import { waitFor } from '~tests/wait-for.js';
import { afterEach, expect, it, vi } from 'vitest';
import type { PinnedBuild } from './client-types.ts';
import type { SeriesWarmTarget } from './client-numeric-mosaic.ts';
import { fixtureBuild } from '~tests/forecast-fixture.ts';
import { jsonResponse, bytesResponse, slowCancelResponse, streamResponse } from '~tests/client-fetch.ts';
import { seriesPlaneBytes, transposeSeriesWindow } from '@av/contracts/wind-series';
import { resetSeriesWarmCache, seriesRequest, seriesWindows, warmSeriesWindow } from './client-wind-series.ts';

import { DEFAULT_REQUEST_TIMEOUT_MS } from '@av/contracts/format';
import { createForecastRequestScheduler } from './client-request-scheduler.ts';
import { createPreparationBudget } from './client-preparation-budget.ts';

afterEach(() => vi.useRealTimers());

const bounds = [0, 0, 1, 1] as const;

function target(fetchImpl: typeof fetch, seeded = new Map<string, Uint8Array>()): SeriesWarmTarget & { seeded: Map<string, Uint8Array> } {
  return {
    seeded,
    seriesBase: () => 'https://api.test',
    seriesFetch: () => fetchImpl,
    seriesTasks: async () => [{ kind: 'fine', tile: 0, bytes: 20 }],
    hasChunk: (_build, frame, kind, tile) => seeded.has(`${frame}/${kind}/${tile}`),
    seedChunk: (_build, frame, kind, tile, bytes) => { seeded.set(`${frame}/${kind}/${tile}`, bytes.slice()); return true; }
  };
}

const build = (): PinnedBuild => {
  const pinned = fixtureBuild();
  pinned.manifest.frames = pinned.manifest.frames.slice(0, 2).map((frame, i) => ({ ...frame, id: `f${i}` }));
  pinned.expiresAtMs = Date.now() + 60_000;
  return pinned;
};

it('untransposes a plane-major window into the per-frame chunk keys and skips a second fill', async () => {
  resetSeriesWarmCache();
  const frames = ['f0', 'f1'], cells = 2, planes = seriesPlaneBytes('fine');
  const first = Uint8Array.from({ length: cells * planes }, (_, i) => i + 1);
  const second = Uint8Array.from({ length: cells * planes }, (_, i) => 100 + i);
  const stored = new Uint8Array(first.length * 2);
  stored.set(first, 0); stored.set(second, first.length);
  const plane = transposeSeriesWindow(stored, 2, planes);
  const fetchImpl = vi.fn<typeof fetch>(async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/series')) return jsonResponse({ frames, kinds: [{ kind: 'fine', chunkBytes: first.length, window: 2, chunks: 1 }] });
    expect(url.searchParams.get('order')).toBe('plane');
    expect(url.searchParams.get('runs')).toBe('fine:0:0');
    return bytesResponse(plane);
  });
  const source = target(fetchImpl), pinned = build();
  await warmSeriesWindow({ source, build: pinned, frames, bounds, metresPerPixel: 1000 });
  expect(source.seeded.get('f0/fine/0')).toEqual(first);
  expect(source.seeded.get('f1/fine/0')).toEqual(second);
  const calls = fetchImpl.mock.calls.length;
  await warmSeriesWindow({ source, build: pinned, frames, bounds, metresPerPixel: 1000 });
  expect(fetchImpl.mock.calls.length).toBe(calls);
});

it('checks held chunks once per requested hour and decodes the short final window in stored order', async () => {
  resetSeriesWarmCache();
  const pinned = build(), frames = ['f0', 'f1', 'f2', 'f3', 'f4'];
  pinned.manifest.frames = frames.map(id => ({ ...pinned.manifest.frames[0]!, id }));
  pinned.manifest.mapFrameCount = frames.length;
  const fetchImpl = vi.fn<typeof fetch>(async input => {
    if (String(input).endsWith('/series')) return jsonResponse({ frames, kinds: [{ kind: 'fine', chunkBytes: 20, window: 2, chunks: 3 }] });
    return bytesResponse(new Uint8Array(80).fill(1, 0, 40).fill(4, 40));
  });
  const source = target(fetchImpl), progress = vi.fn();
  source.seriesTasks = async () => [0, 1, 2].map(tile => ({ kind: 'fine', tile, bytes: 20 }));
  source.hasChunk = vi.fn((_build, id, _kind, tile) => tile === 0 || (id !== 'f4' && tile === 2));
  await warmSeriesWindow({ source, build: pinned, frames: ['f0', 'f1', 'f4'], bounds, metresPerPixel: 1000, onProgress: progress });
  expect(source.hasChunk).toHaveBeenCalledTimes(8);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(String(fetchImpl.mock.calls[1]![0])).toContain('/series/pack?runs=fine%3A0%3A1%2Cfine%3A2%3A1-2&order=plane');
  expect([...source.seeded.keys()]).toEqual(['f0/fine/1', 'f1/fine/1', 'f4/fine/1', 'f4/fine/2']);
  expect(source.seeded.get('f4/fine/2')).toEqual(new Uint8Array(20).fill(4));
  expect(progress).toHaveBeenCalledWith(['f0', 'f1', 'f4']);
});

it.each([200, 503])('reports a partly cached window only after its last pack succeeds (%i)', async status => {
  resetSeriesWarmCache();
  const frames = ['f0', 'f1'], chunkBytes = 150_000, progress: string[][] = [];
  const source = target(async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/series')) return jsonResponse({ frames, kinds: [{ kind: 'fine', chunkBytes, window: 2, chunks: 3 }] });
    if (url.searchParams.get('runs') === 'fine:0:2' && status !== 200) return new Response(null, { status });
    return bytesResponse(new Uint8Array(2 * chunkBytes));
  });
  source.seriesTasks = async () => [0, 1, 2].map(tile => ({ kind: 'fine', tile, bytes: chunkBytes }));
  source.hasChunk = (_build, _frame, _kind, tile) => tile === 1;
  await warmSeriesWindow({ source, build: build(), frames, bounds, metresPerPixel: 1000, onProgress: ids => progress.push([...ids]) });
  expect(source.seeded.size).toBe(status === 200 ? 4 : 2);
  expect(progress).toEqual(status === 200 ? [frames] : []);
});

it('bounds decoded series queries, inclusive ranges and bytes at the Worker limits', () => {
  const [window] = seriesWindows(['a', 'b'], { kind: 'fine', window: 2, chunkBytes: 512, chunks: 513 }, new Set(['b']));
  const one = { ...window!, first: 0, last: 0 };
  expect(seriesRequest([{ ...one, last: 511 }])).toEqual({ runs: 'fine:0:0-511', bytes: 524288 });
  expect(seriesRequest([{ ...one, last: 511 }, one])).toBeNull();
  expect(seriesRequest([{ ...one, last: 512, cellBytes: 1 }])).toBeNull();
  expect(seriesRequest([{ ...one, first: 513, last: 513 }])).toBeNull();
  const names = Array.from({ length: 32 }, (_, i) => ({ ...one, kind: 'field-' + 'a'.repeat(i ? 53 : 54) }));
  expect(seriesRequest(names)?.runs.length).toBe(2048);
  expect(seriesRequest([...names.slice(1), names[0]!, one])).toBeNull();
  expect(seriesRequest([...names.slice(1), { ...names[0]!, kind: names[0]!.kind + 'a' }])).toBeNull();
});

it('remembers a missing series copy and ignores an aborted fill', async () => {
  resetSeriesWarmCache();
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 404 }));
  const source = target(fetchImpl), pinned = build();
  await warmSeriesWindow({ source, build: pinned, frames: ['f0', 'f1'], bounds, metresPerPixel: 1000 });
  await warmSeriesWindow({ source, build: pinned, frames: ['f0', 'f1'], bounds, metresPerPixel: 1000 });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  resetSeriesWarmCache();
  const aborted = vi.fn<typeof fetch>();
  await expect(warmSeriesWindow({ source: target(aborted), build: pinned, frames: ['f0', 'f1'], bounds, metresPerPixel: 1000, signal: AbortSignal.abort() })).resolves.toBeUndefined();
  expect(aborted).not.toHaveBeenCalled();
});

it.each([404, 503])('releases scheduler slots and buffers after a series %s', async status => {
  resetSeriesWarmCache();
  const budget = createPreparationBudget(2 * 1024 * 1024);
  const error = streamResponse({ status, headers: { 'content-type': 'application/problem+json' } });
  const scheduler = createForecastRequestScheduler({ fetchImpl: async () => error.response, budget });
  try {
    await warmSeriesWindow({ source: target(scheduler.fetch), build: build(), frames: ['f0'], bounds, metresPerPixel: 1000 });
    expect(error.cancel).toHaveBeenCalledOnce();
    expect(scheduler.stats()).toEqual({ active: 0, queued: 0 });
    expect(budget.used).toBe(0);
  } finally { scheduler.dispose(); }
});

it('leaves foreground capacity available while warming a series', async () => {
  resetSeriesWarmCache();
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 404 }));
  const scheduler = createForecastRequestScheduler({ fetchImpl });
  scheduler.setForegroundPending(1, true);
  try {
    const pending = warmSeriesWindow({ source: target(scheduler.fetch), build: build(), frames: ['f0'], bounds, metresPerPixel: 1000 });
    await waitFor(() => expect(scheduler.stats().queued).toBe(1));
    expect(fetchImpl).not.toHaveBeenCalled();
    scheduler.setForegroundPending(2, false);
    await pending;
    expect(fetchImpl).toHaveBeenCalledOnce();
  } finally { scheduler.dispose(); }
});

it('falls back after a stalled series body and releases its request', async () => {
  resetSeriesWarmCache();
  vi.useFakeTimers();
  const stalled = streamResponse({ headers: { 'content-type': 'application/json' } });
  const fetchImpl = vi.fn<typeof fetch>(async () => stalled.response);
  const budget = createPreparationBudget(2 * 1024 * 1024);
  const scheduler = createForecastRequestScheduler({ fetchImpl, budget });
  try {
    const pending = warmSeriesWindow({ source: target(scheduler.fetch), build: build(), frames: ['f0'], bounds, metresPerPixel: 1000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS);
    await pending;
    expect(stalled.cancel).toHaveBeenCalledOnce();
    expect(scheduler.stats()).toEqual({ active: 0, queued: 0 });
    expect(budget.used).toBe(0);
  } finally { scheduler.dispose(); }
});

it.each(['error', 'oversized'] as const)('releases an %s series pack without seeding chunks', async outcome => {
  resetSeriesWarmCache();
  const pack = streamResponse({ status: outcome === 'error' ? 503 : 200, headers: { 'content-type': 'application/octet-stream' } });
  if (outcome === 'oversized') pack.stream.enqueue(new Uint8Array(41));
  const fetchImpl = vi.fn<typeof fetch>(async input => String(input).endsWith('/series')
    ? jsonResponse({ frames: ['f0', 'f1'], kinds: [{ kind: 'fine', chunkBytes: 20, window: 2, chunks: 1 }] })
    : pack.response);
  const budget = createPreparationBudget(2 * 1024 * 1024);
  const scheduler = createForecastRequestScheduler({ fetchImpl, budget });
  const source = target(scheduler.fetch);
  try {
    await warmSeriesWindow({ source, build: build(), frames: ['f0', 'f1'], bounds, metresPerPixel: 1000 });
    expect(pack.cancel).toHaveBeenCalledOnce();
    expect(source.seeded.size).toBe(0);
    expect(scheduler.stats()).toEqual({ active: 0, queued: 0 });
    expect(budget.used).toBe(0);
  } finally { scheduler.dispose(); }
});


it.each([
  { frames: ['f1', 'f0'], kinds: 1 }, { frames: ['f0', 'f0'], kinds: 1 }, { frames: ['f0', 'f1'], kinds: 2 }
])('rejects ambiguous or mismatched series layouts %o', async ({ frames, kinds }) => {
  resetSeriesWarmCache();
  const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ frames, kinds: Array(kinds).fill({ kind: 'fine', chunkBytes: 20, window: 2, chunks: 1 }) }));
  const source = target(fetchImpl);
  await warmSeriesWindow({ source, build: build(), frames: ['f0', 'f1'], bounds, metresPerPixel: 1000 });
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(source.seeded.size).toBe(0);
});


it('reports completed windows before later packs and bounds the whole fill', async () => {
  resetSeriesWarmCache();
  vi.useFakeTimers();
  const chunkBytes = 300_000, progress = vi.fn(), stalled = streamResponse({ headers: { 'content-type': 'application/octet-stream' } });
  const fetchImpl = vi.fn<typeof fetch>(async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/series')) return jsonResponse({ frames: ['f0', 'f1'], kinds: [{ kind: 'fine', chunkBytes, window: 1, chunks: 1 }] });
    if (url.searchParams.get('runs') === 'fine:0:0') {
      await new Promise(resolve => setTimeout(resolve, 10_000));
      return bytesResponse(new Uint8Array(chunkBytes));
    }
    return stalled.response;
  });
  const source = target(fetchImpl);
  source.seriesTasks = async () => [{ kind: 'fine', tile: 0, bytes: chunkBytes }];
  const pending = warmSeriesWindow({ source, build: build(), frames: ['f0', 'f1'], bounds, metresPerPixel: 1000, onProgress: progress });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(progress).toHaveBeenCalledWith(['f0']);
  expect(source.seeded.has('f0/fine/0')).toBe(true);
  expect(source.seeded.has('f1/fine/0')).toBe(false);
  await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS - 10_000);
  await pending;
  expect(stalled.cancel).toHaveBeenCalledOnce();
  expect(progress).toHaveBeenCalledOnce();
});

it('shares one in-flight layout read across callers and survives one caller aborting', async () => {
  resetSeriesWarmCache();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const fetchImpl = vi.fn<typeof fetch>(async input => {
    if (!String(input).endsWith('/series')) return new Response(null, { status: 404 });
    await gate;
    return jsonResponse({ frames: ['f0', 'f1'], kinds: [{ kind: 'fine', chunkBytes: 20, window: 2, chunks: 1 }] });
  });
  const source = target(fetchImpl), pinned = build(), first = new AbortController();
  const a = warmSeriesWindow({ source, build: pinned, frames: ['f0', 'f1'], bounds, metresPerPixel: 1000, signal: first.signal });
  const b = warmSeriesWindow({ source, build: pinned, frames: ['f0', 'f1'], bounds, metresPerPixel: 1000 });
  await waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
  first.abort();
  await a;
  release();
  await b;
  const urls = fetchImpl.mock.calls.map(([input]) => new URL(String(input)).pathname);
  expect(urls.filter(path => path.endsWith('/series'))).toHaveLength(1);
  expect(urls.filter(path => path.endsWith('/series/pack'))).toHaveLength(1);
});

it('retries a layout read that rejected', async () => {
  resetSeriesWarmCache();
  const fetchImpl = vi.fn<typeof fetch>()
    .mockRejectedValueOnce(new TypeError('network'))
    .mockResolvedValueOnce(jsonResponse({ frames: ['f0', 'f1'], kinds: [{ kind: 'fine', chunkBytes: 20, window: 2, chunks: 1 }] }))
    .mockResolvedValue(new Response(null, { status: 404 }));
  const source = target(fetchImpl), pinned = build();
  await warmSeriesWindow({ source, build: pinned, frames: ['f0', 'f1'], bounds, metresPerPixel: 1000 });
  await warmSeriesWindow({ source, build: pinned, frames: ['f0', 'f1'], bounds, metresPerPixel: 1000 });
  const urls = fetchImpl.mock.calls.map(([input]) => new URL(String(input)).pathname);
  expect(urls.filter(path => path.endsWith('/series'))).toHaveLength(2);
  expect(urls.at(-1)).toMatch(/\/series\/pack$/);
});

it('aborts the shared layout read and frees scheduler and budget when all callers abort', async () => {
  resetSeriesWarmCache();
  const stalled = streamResponse({ headers: { 'content-type': 'application/json' } });
  const fetchImpl = vi.fn<typeof fetch>(async () => stalled.response);
  const budget = createPreparationBudget(2 * 1024 * 1024);
  const scheduler = createForecastRequestScheduler({ fetchImpl, budget });
  const source = target(scheduler.fetch), pinned = build(), a = new AbortController(), b = new AbortController();
  try {
    const first = warmSeriesWindow({ source, build: pinned, frames: ['f0', 'f1'], bounds, metresPerPixel: 1000, signal: a.signal });
    const second = warmSeriesWindow({ source, build: pinned, frames: ['f0', 'f1'], bounds, metresPerPixel: 1000, signal: b.signal });
    await waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
    a.abort();
    await first;
    expect(stalled.cancel).not.toHaveBeenCalled();
    b.abort();
    await second;
    await waitFor(() => expect(stalled.cancel).toHaveBeenCalledOnce());
    expect(scheduler.stats()).toEqual({ active: 0, queued: 0 });
    expect(budget.used).toBe(0);
  } finally { scheduler.dispose(); }
});

it('starts a fresh layout read for a warm that follows the last caller aborting', async () => {
  resetSeriesWarmCache();
  const layout = { frames: ['f0', 'f1'], kinds: [{ kind: 'fine', chunkBytes: 20, window: 2, chunks: 1 }] };
  let reads = 0;
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    if (!String(input).endsWith('/series')) return new Response(null, { status: 404 });
    if (++reads > 1) return jsonResponse(layout);
    return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => setTimeout(() => reject(init.signal!.reason), 5)));
  });
  const source = target(fetchImpl), pinned = build(), first = new AbortController();
  const a = warmSeriesWindow({ source, build: pinned, frames: ['f0', 'f1'], bounds, metresPerPixel: 1000, signal: first.signal });
  await waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
  first.abort();
  await a;
  await warmSeriesWindow({ source, build: pinned, frames: ['f0', 'f1'], bounds, metresPerPixel: 1000 });
  const urls = fetchImpl.mock.calls.map(([input]) => new URL(String(input)).pathname);
  expect(urls.filter(path => path.endsWith('/series'))).toHaveLength(2);
  expect(urls.at(-1)).toMatch(/\/series\/pack$/);
});

it.each(['abort', 'timeout'])('keeps the retry layout when a late 404 follows %s', async mode => {
  resetSeriesWarmCache();
  vi.useFakeTimers();
  const late = slowCancelResponse({ status: 404 }), first = new AbortController();
  const frames = ['f0', 'f1'];
  let layouts = 0, packs = 0;
  const source = target(async input => {
    if (String(input).endsWith('/series')) {
      if (++layouts === 1) return late.response;
      return jsonResponse({ frames, kinds: [{ kind: 'fine', chunkBytes: 20, window: 2, chunks: 1 }] });
    }
    packs++;
    return bytesResponse(new Uint8Array(40));
  });
  const request = { source, build: build(), frames, bounds, metresPerPixel: 1000 };
  const initial = warmSeriesWindow({ ...request, signal: first.signal });
  await vi.advanceTimersByTimeAsync(1);
  expect(late.cancel).toHaveBeenCalledOnce();
  // A second waiter outlives the shared layout deadline by 1 ms.
  const other = mode === 'timeout' ? warmSeriesWindow(request) : undefined;
  if (other) await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS - 1);
  else first.abort();
  await initial;
  const retry = warmSeriesWindow(request);
  await vi.advanceTimersByTimeAsync(0);
  expect([layouts, packs]).toEqual([2, 1]);
  await retry;
  late.release();
  await vi.advanceTimersByTimeAsync(0);
  await other;
  source.seeded.clear();
  await warmSeriesWindow(request);
  expect([layouts, packs]).toEqual([2, 2]);
  expect(source.seeded.size).toBe(2);
});
