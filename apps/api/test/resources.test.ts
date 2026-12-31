import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import { waitFor } from '~tests/wait-for.js';
import { mapFrameCount, PRODUCTS } from '@av/contracts/models';
import { encodeRouteWeatherIndex, routeWeatherLayout } from '@av/contracts/route-weather';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ByteCache, ISOLATE_CACHE_BUDGETS, MAX_ISOLATE_CACHE_BYTES, MaterializedReads, mapBounded, getR2Object, r2WaitDuration, readBoundedStream, readObjectBytes, readVerifiedRange, inFlightAllocationBytes, reserveAllocation, binaryRead,
  MAX_BINARY_READ_CONCURRENCY, MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST, CACHE_MATCH_TIMEOUT_MS, boundCachedResponse, boundResponse, createBoundedResponse, forkResponseForCache, parseBoundedJson, StorageUnavailableError, reserveLatticeAllocation } from '../src/resources';
import { cached, finish, gzipOnSend, json, response } from '../src/http';
import { requestMetrics } from './api-env';

describe('serving resource bounds', () => {
  it('admits five distinct point pages while bounding their combined reads', async () => {
    const bucket = {} as R2Bucket;
    let release!: () => void, active = 0, peak = 0, completed = 0;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const page = async (id: number) => {
      let next = 0;
      const worker = async () => {
        while (next < 46) {
          await binaryRead(bucket, `${id}/${next++}`, async () => {
            active++; peak = Math.max(peak, active);
            try { await gate; completed++; return Uint8Array.of(1); }
            finally { active--; }
          }, { waitUntil() {} });
        }
      };
      await Promise.all(Array.from({ length: MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST }, worker));
    };
    const pending = Promise.all([page(0), page(1), page(2), page(3), page(4)]);
    try { await waitFor(() => expect(active).toBe(MAX_BINARY_READ_CONCURRENCY)); }
    finally { release(); }
    await pending;
    expect(peak).toBe(MAX_BINARY_READ_CONCURRENCY); expect(active).toBe(0); expect(completed).toBe(230);
  });
  it('counts overlapping R2 waits once and excludes gaps between them', async () => {
    let time = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => time);
    try {
      const completions: Array<() => void> = [];
      const bucket = { get: () => new Promise<null>(resolve => completions.push(() => resolve(null))) } as unknown as R2Bucket;
      const metrics = requestMetrics();
      const ctx = { metrics, waitUntil() {} };
      const first = getR2Object(bucket, 'first', ctx);
      time = 5;
      const second = getR2Object(bucket, 'second', ctx);
      time = 10;
      completions[0]!(); await first;
      expect(r2WaitDuration(metrics, 13)).toBe(13);
      time = 20;
      completions[1]!(); await second;
      time = 25;
      const third = getR2Object(bucket, 'third', ctx);
      time = 27;
      completions[2]!(); await third;
      expect(r2WaitDuration(metrics, time)).toBe(22);
    } finally { clock.mockRestore(); }
  });
  it('evicts by bytes and recency, expires entries and refuses oversized entries', () => {
    const cache = new ByteCache<string, number>(3, 10);
    cache.set('a', 1, 4); cache.set('b', 2, 4);
    expect(cache.get('a')).toBe(1);
    cache.set('c', 3, 4);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.bytes).toBe(8);
    cache.set('large', 4, 11);
    expect(cache.get('large')).toBeUndefined();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      cache.set('short', 5, 1, Date.now() + 1000);
      vi.setSystemTime(Date.now() + 999);
      expect(cache.get('short')).toBe(5);
      vi.setSystemTime(Date.now() + 1);
      expect(cache.get('short')).toBeUndefined();
      expect(cache.bytes).toBe(8);
    } finally { vi.useRealTimers(); }
  });
  it('holds every model\'s route weather index, and the largest twice across a run rollover', () => {
    const sizes = PRODUCTS.map(product => {
      const base = fixtureManifestV5({ model: product.modelId }), count = mapFrameCount(product);
      const m = { ...base, frames: Array.from({ length: count }, (_, i) => ({ ...base.frames[0]!, id: `f${i}` })), mapFrameCount: count };
      const layout = routeWeatherLayout(m);
      if (!layout) return 0;
      const records = layout.columns * layout.rows * layout.windows, perPart = layout.tilesPerPart * layout.windows, ref = { bytes: 1, sha256: 'a'.repeat(64) };
      const parts = Array.from({ length: layout.parts }, (_, i) => ({ ...ref, bytes: Math.min(perPart, records - i * perPart) }));
      return encodeRouteWeatherIndex(m, base.mapData!, parts, Array.from({ length: records }, () => ref)).byteLength;
    });
    expect(sizes.reduce((sum, bytes) => sum + bytes, 0) + Math.max(...sizes)).toBeLessThanOrEqual(ISOLATE_CACHE_BUDGETS.routeIndexes);
  });
  it('bounds the combined ceiling across all isolate-local caches within 32 MiB', () => {
    const total = Object.values(ISOLATE_CACHE_BUDGETS).reduce((sum, bytes) => sum + bytes, 0);
    expect(total).toBeLessThanOrEqual(MAX_ISOLATE_CACHE_BYTES);
    expect(MAX_ISOLATE_CACHE_BYTES).toBe(32 * 1024 * 1024);
    const srcDir = join(import.meta.dirname, '..', 'src');
    const referenced = new Set<string>();
    for (const file of readdirSync(srcDir).filter(name => name.endsWith('.ts'))) {
      const source = readFileSync(join(srcDir, file), 'utf8');
      for (const match of source.matchAll(/ISOLATE_CACHE_BUDGETS\.(\w+)/g)) referenced.add(match[1]!);
      for (const match of source.matchAll(/new ByteCache\([^,]+,\s*([^)]+)\)/g)) {
        expect(match[1], `${file}: ByteCache must use ISOLATE_CACHE_BUDGETS`).toMatch(/^(?:ISOLATE_CACHE_BUDGETS\.\w+|COVERAGE_CACHE_BYTES)$/);
      }
      if (file !== 'resources.ts') {
        expect(source, `${file}: synthetic coverage.av cache origin is forbidden`).not.toContain('coverage.av');
      }
    }
    expect([...referenced].sort()).toEqual(Object.keys(ISOLATE_CACHE_BUDGETS).sort());
  });
  it('re-accounts an entry set again with the same value and a new size', () => {
    const cache = new ByteCache<string, number>(3, 100);
    cache.set('a', 1, 10);
    cache.set('a', 1, 50);
    expect(cache.bytes).toBe(50);
  });
  it('coalesces materialized reads, holds the owner context and allows retry after failure', async () => {
    const reads = new MaterializedReads<number>(1, 15_000, 96, 0);
    let release!: (value: number) => void;
    const load = vi.fn(() => new Promise<number>(resolve => { release = resolve; }));
    const ctx = { waitUntil: vi.fn() };
    const first = reads.run('same', load, ctx), second = reads.run('same', load, ctx);
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1); expect(ctx.waitUntil).toHaveBeenCalledTimes(1);
    await expect(reads.run('different', async () => 3)).rejects.toThrow('queued');
    release(2); expect(await Promise.all([first, second])).toEqual([2, 2]);
    await expect(reads.run('bad', async () => { throw new Error('failed'); })).rejects.toThrow('failed');
    expect(await reads.run('bad', async () => 4)).toBe(4);
  });
  it('cancels a stream as soon as the byte budget is exceeded', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(5)); controller.enqueue(new Uint8Array(6)); }, cancel
    });
    await expect(readBoundedStream(stream, 10)).rejects.toThrow('byte budget');
    expect(cancel).toHaveBeenCalledOnce();
  });
});

it('bounds JSON nesting and structural allocation while ignoring punctuation in strings', async () => {
  const bytes = (value: string) => new TextEncoder().encode(value);
  expect(parseBoundedJson(bytes(JSON.stringify({ text: '[]{}:,\\"'.repeat(5000) })))).toHaveProperty('text');
  expect(() => parseBoundedJson(bytes('['.repeat(33) + '0' + ']'.repeat(33)))).toThrow('nesting');
  expect(() => parseBoundedJson(bytes('[' + Array.from({ length: 8193 }, () => '0').join(',') + ']'))).toThrow(/structure|property/);
});

it('uses bounded buffers for fragmented streams, cancels stalled reads and releases failed acquisitions', async () => {
  let sent = 0;
  const fragmented = new ReadableStream<Uint8Array>({ pull(controller) { if (sent++ < 10_000) controller.enqueue(Uint8Array.of(7)); else controller.close(); } });
  const result = await readBoundedStream(fragmented, 10_000);
  expect(result.length).toBe(10_000); expect(result.every(value => value === 7)).toBe(true);
  const cancel = vi.fn();
  await expect(readBoundedStream(new ReadableStream({ cancel }), 10, undefined, { timeoutMs: 5 })).rejects.toThrow('deadline');
  expect(cancel).toHaveBeenCalledOnce();
  const stream = new ReadableStream<Uint8Array>(), locked = stream.getReader();
  await expect(readBoundedStream(stream, 16 * 1024 * 1024)).rejects.toThrow();
  locked.releaseLock();
  const release = reserveAllocation(32 * 1024 * 1024); release();
});

it('reserves only the declared bytes for a whole object', async () => {
  const release = reserveAllocation(32 * 1024 * 1024 - 4);
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  const pending = readObjectBytes({ size: 4, body } as R2ObjectBody, 512 * 1024);
  try {
    expect(inFlightAllocationBytes()).toBe(32 * 1024 * 1024);
    stream.enqueue(Uint8Array.of(1, 2)); stream.enqueue(Uint8Array.of(3, 4)); stream.close();
    const bytes = await pending;
    expect(bytes).toEqual(Uint8Array.of(1, 2, 3, 4));
    expect(bytes.buffer.byteLength).toBe(4);
  } finally { release(); }
  expect(inFlightAllocationBytes()).toBe(0);
});

it('allows a transient view of an unknown-length body without a second buffer', async () => {
  const release = reserveAllocation(32 * 1024 * 1024 - 4);
  try {
    const body = new Blob([Uint8Array.of(1, 2)]).stream();
    const view = await readBoundedStream(body, 4, undefined, { allowView: true });
    expect(view).toEqual(Uint8Array.of(1, 2));
    expect(view.buffer.byteLength).toBe(4);
  } finally { release(); }
  expect(inFlightAllocationBytes()).toBe(0);
});

it('grows unknown-length streams from 16 KiB instead of reserving the full ceiling upfront', async () => {
  // Leave 128 KiB free: two 512 KiB limits would fail upfront, but 15 KiB and 40 KiB payloads fit cleanly.
  const release = reserveAllocation(32 * 1024 * 1024 - 128 * 1024);
  try {
    const small = new Uint8Array(15 * 1024).fill(3);
    const view = await readBoundedStream(new Blob([small]).stream(), 512 * 1024, undefined, { allowView: true });
    expect(view).toEqual(small);
    expect(view.buffer.byteLength).toBe(16 * 1024);

    // Growing across 16 -> 32 -> 64 KiB preserves every byte and still enforces the 512 KiB ceiling.
    const medium = Uint8Array.from({ length: 40 * 1024 }, (_, i) => i & 0xff);
    const chunked = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let off = 0; off < medium.length; off += 10 * 1024) controller.enqueue(medium.subarray(off, off + 10 * 1024));
        controller.close();
      }
    });
    const grown = await readBoundedStream(chunked, 512 * 1024, undefined, { allowView: true });
    expect(grown).toEqual(medium);
    expect(grown.buffer.byteLength).toBe(64 * 1024);

    // Growth beyond remaining pool headroom rejects with ResourceLimitError and cancels cleanly.
    const cancel = vi.fn();
    const tooBigForPool = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(100 * 1024)); },
      cancel
    });
    await expect(readBoundedStream(tooBigForPool, 512 * 1024, undefined, { allowView: true })).rejects.toThrow('budget');
    expect(cancel).toHaveBeenCalledOnce();
  } finally { release(); }
  expect(inFlightAllocationBytes()).toBe(0);
});

it('reserves one buffer for verified ranges and rejects short reads even under pressure', async () => {
  const release = reserveAllocation(32 * 1024 * 1024 - 4);
  const stored = { bytes: 100, sha256: 'a'.repeat(64) };
  const read = (size: number) => {
    const bucket = { get: async () => ({
      size: stored.bytes, customMetadata: { sha256: stored.sha256 }, range: { offset: 5, length: 4 },
      body: new Blob([new Uint8Array(size)]).stream()
    }) } as unknown as R2Bucket;
    return readVerifiedRange(bucket, 'part', stored, 5, 4, { waitUntil() {} }, new AbortController().signal, () => { throw new Error('missing'); });
  };
  try {
    await expect(read(4)).resolves.toHaveLength(4);
    await expect(read(3)).rejects.toBeInstanceOf(StorageUnavailableError);
    await expect(read(5)).rejects.toThrow('byte budget');
  } finally { release(); }
  expect(inFlightAllocationBytes()).toBe(0);
});

it('rejects truncated and oversized whole bodies, and cancels aborted reads', async () => {
  const short = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(Uint8Array.of(1)); controller.close(); } });
  await expect(readObjectBytes({ size: 2, body: short } as R2ObjectBody, 1024)).rejects.toThrow('Body ended before the object size');
  const cancel = vi.fn();
  const overrun = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(Uint8Array.of(1, 2, 3)); }, cancel });
  await expect(readObjectBytes({ size: 2, body: overrun } as R2ObjectBody, 1024)).rejects.toThrow('byte budget');
  expect(cancel).toHaveBeenCalledOnce();
  const controller = new AbortController(), aborted = vi.fn();
  const pending = readObjectBytes({ size: 2, body: new ReadableStream<Uint8Array>({ cancel: aborted }) } as R2ObjectBody, 1024, false, undefined, controller.signal);
  controller.abort(false);
  await expect(pending).rejects.toBe(false);
  expect(aborted).toHaveBeenCalledWith(false);
  expect(inFlightAllocationBytes()).toBe(0);
});

it('holds admission after a deadline until an uncancellable owner actually settles', async () => {
  const reads = new MaterializedReads<number>(1, 5, 96, 0);
  let signal: AbortSignal | undefined;
  let finish!: (value: number) => void;
  const owners: Promise<unknown>[] = [];
  const replacement = vi.fn(async () => 42);
  await expect(reads.run('slow', async value => { signal = value; return new Promise(resolve => { finish = resolve; }); }, { waitUntil: promise => owners.push(promise) })).rejects.toThrow('deadline');
  expect(signal?.aborted).toBe(true);
  await expect(reads.run('slow', replacement)).rejects.toThrow('deadline');
  await expect(reads.run('another', replacement)).rejects.toThrow('queued');
  expect(replacement).not.toHaveBeenCalled();
  finish(7);
  await Promise.all(owners);
  expect(await reads.run('slow', replacement)).toBe(42);
});

it('rejects large flat object graphs before parsing and admits bounded realistic receipt structure', async () => {
  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  expect(() => parseBoundedJson(encode(Object.fromEntries(Array.from({ length: 30_000 }, (_, i) => [`field${i}`, i]))), 65_536)).toThrow('property');
  const receipt = { version: 1, model: 'gfs', buildId: 'build-1', cycle: '2026-11-01T00:00:00Z', frames: Array.from({ length: 8 }, () => ({ fields: Array.from({ length: 53 }, () => ({ records: Array.from({ length: 13 }, () => ({ offset: 1, length: 2, field: 'TMP', level: 850 })) })) })) };
  const bytes = encode(receipt);
  expect(() => parseBoundedJson(bytes)).toThrow('structure');
  expect(parseBoundedJson(bytes, 65_536)).toEqual(receipt);
});

it('holds outgoing body permits until consumption or cancellation', async () => {
  const responses = Array.from({ length: 4 }, () => boundResponse(new Response(new Uint8Array(1024 * 1024), { headers: { 'content-length': String(1024 * 1024) } })));
  expect(() => boundResponse(new Response('x'))).toThrow('Outgoing response');
  await responses[0].arrayBuffer();
  const recovered = boundResponse(new Response('ok', { headers: { 'content-length': '2' } }));
  expect(await recovered.text()).toBe('ok');
  await Promise.all(responses.slice(1).map(response => response.body!.cancel()));
});

it('sends JSON as UTF-8 bytes inside the outgoing response pool', async () => {
  const holding = response(new Uint8Array(4 * 1024 * 1024), 'application/octet-stream');
  try { expect(() => json({ text: 'A☃💨' })).toThrow('Outgoing response'); }
  finally { await holding.body!.cancel(); }
  const admitted = json({ text: 'A☃💨' });
  expect(admitted.headers.get('content-length')).toBe('19');
  expect(await admitted.json()).toEqual({ text: 'A☃💨' });
});

it('reserves cache-owned body sizes after Content-Length is stripped and rejects corrupt metadata', async () => {
  const size = 20 * 1024;
  const branches = forkResponseForCache(createBoundedResponse(size, () => new Response(new Uint8Array(size))));
  const bytes = await branches.cache.arrayBuffer();
  await branches.client.arrayBuffer();
  const headers = new Headers(branches.cache.headers);
  headers.delete('content-length');
  const hits = Array.from({ length: 20 }, () => boundCachedResponse(new Response(bytes, { headers })));
  expect(hits.every(hit => !hit.headers.has('x-av-cached-bytes'))).toBe(true);
  expect(await Promise.all(hits.map(async hit => (await hit.arrayBuffer()).byteLength))).toEqual(Array(20).fill(size));
  for (const invalid of ['-1', '0.5', '1e4', String(4 * 1024 * 1024 + 1)]) {
    expect(() => boundCachedResponse(new Response('x', { headers: { 'x-av-cached-bytes': invalid } }))).toThrow();
  }
});

it('reserves before body allocation and holds a stalled Cache API branch after its client finishes', async () => {
  const size = 1024 * 1024;
  const branches = Array.from({ length: 4 }, () => forkResponseForCache(createBoundedResponse(size, () => new Response(new Uint8Array(size), { headers: { 'content-length': String(size) } }))));
  const allocate = vi.fn(() => new Response('x'));
  expect(() => createBoundedResponse(1, allocate)).toThrow('Outgoing response');
  expect(allocate).not.toHaveBeenCalled();
  await Promise.all(branches.map(({ client }) => client.arrayBuffer()));
  expect(() => createBoundedResponse(1, allocate)).toThrow('Outgoing response');
  await Promise.all(branches.map(({ cache }) => cache.body!.cancel()));
  expect(await createBoundedResponse(1, allocate).text()).toBe('x');
});

it('reclaims a stalled cache branch at its deadline without releasing an active sibling early', async () => {
  const size = 1024 * 1024;
  const branches = Array.from({ length: 4 }, () => forkResponseForCache(createBoundedResponse(size, () => new Response(new Uint8Array(size), { headers: { 'content-length': String(size) } })), 30));
  await Promise.all(branches.map(({ client }) => client.arrayBuffer()));
  expect(() => createBoundedResponse(1, () => new Response('x'))).toThrow('Outgoing response');
  await new Promise(resolve => setTimeout(resolve, 45));
  expect(await createBoundedResponse(1, () => new Response('x')).text()).toBe('x');
  await expect(branches[0].cache.arrayBuffer()).rejects.toThrow('deadline');
});

it('releases outgoing body permits immediately when both forked branches complete without waiting for the deadline', async () => {
  const size = 1024 * 1024;
  const branches = Array.from({ length: 4 }, () => forkResponseForCache(createBoundedResponse(size, () => new Response(new Uint8Array(size), { headers: { 'content-length': String(size) } })), 15_000));
  await Promise.all(branches.flatMap(({ client, cache }) => [client.arrayBuffer(), cache.arrayBuffer()]));
  const recovered = Array.from({ length: 4 }, () => createBoundedResponse(size, () => new Response('ok')));
  expect(await Promise.all(recovered.map(response => response.text()))).toEqual(['ok', 'ok', 'ok', 'ok']);
});

it('keeps the original cache sibling readable when its client is forked again', async () => {
  const first = forkResponseForCache(createBoundedResponse(3, () => new Response('abc')));
  const next = forkResponseForCache(first.client);
  expect(await Promise.all([first.cache.text(), next.client.text(), next.cache.text()])).toEqual(['abc', 'abc', 'abc']);
});

it('cancels a failed cache clone and returns its outgoing permit', async () => {
  const size = 1024 * 1024, cancel = vi.fn();
  for (let i = 0; i < 4; i++) {
    const bounded = createBoundedResponse(size, () => new Response(new ReadableStream({ cancel })));
    const result = finish(new Request('https://api.example/test'), bounded);
    vi.spyOn(result, 'clone').mockImplementation(() => { throw new Error('clone failed'); });
    expect(() => forkResponseForCache(result)).toThrow('clone failed');
  }
  expect(cancel).toHaveBeenCalledTimes(4);
  expect(await createBoundedResponse(size, () => new Response('ok')).text()).toBe('ok');
});

it('cancels constructed responses and reclaims outgoing permits when expiry is discovered during finish', async () => {
  const size = 1024 * 1024;
  for (let i = 0; i < 4; i++) {
    const future = new Date(Date.now() + 60_000).toISOString();
    const past = new Date(Date.now() - 1_000).toISOString();
    expect(() => finish(new Request('https://api.example/test'), response(new Uint8Array(size), 'application/octet-stream', future), past)).toThrow();
  }
  expect((await response(new Uint8Array(size), 'application/octet-stream').arrayBuffer()).byteLength).toBe(size);
});

it('cancels an already constructed body when the build expires while awaiting its producer', async () => {
  const size = 1024 * 1024, start = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  const bodies: Response[] = [];
  try {
    for (let i = 0; i < 4; i++) {
      clock.mockReturnValue(start);
      const expiry = new Date(start + 1000).toISOString();
      let created!: () => void, complete!: () => void;
      const started = new Promise<void>(resolve => { created = resolve; });
      const gate = new Promise<void>(resolve => { complete = resolve; });
      const pending = cached(new Request('https://api.example/test'), expiry, { waitUntil() {} }, async () => {
        const result = response(new Uint8Array(size), 'application/octet-stream', expiry);
        bodies.push(result); created();
        await gate;
        return result;
      });
      await started;
      clock.mockReturnValue(start + 1001);
      complete();
      await expect(pending).rejects.toThrow('expired');
    }
    const ok = response(new Uint8Array(size), 'application/octet-stream');
    expect((await finish(new Request('https://api.example/test'), ok).arrayBuffer()).byteLength).toBe(size);
  } finally {
    clock.mockRestore();
    await Promise.all(bodies.map(body => body.body?.cancel().catch(() => {})));
  }
});

it('leaves half of the read pool to other requests however many lattices load', () => {
  const MiB = 1024 * 1024, lattices = [reserveLatticeAllocation(9 * MiB), reserveLatticeAllocation(7 * MiB)];
  expect(() => reserveLatticeAllocation(1)).toThrow('Share');
  const other = reserveAllocation(16 * MiB);
  expect(() => reserveAllocation(1)).toThrow('budget');
  for (const release of [...lattices, ...lattices, other]) release();
  expect(inFlightAllocationBytes()).toBe(0);
  expect(() => reserveLatticeAllocation(-1)).toThrow('budget');
  reserveLatticeAllocation(16 * MiB)();
  expect(inFlightAllocationBytes()).toBe(0);
});

it('caps total coalesced waiters across keys and reclaims all permits after completion', async () => {
  const reads = new MaterializedReads<number>(16, 15_000, 32);
  let release!: (value: number) => void;
  const load = vi.fn(() => new Promise<number>(resolve => { release = resolve; }));
  const admitted = Array.from({ length: 32 }, () => reads.run('same', load));
  await expect(reads.run('same', load)).rejects.toThrow('waiters');
  await expect(reads.run('another', async () => 9)).rejects.toThrow('waiters');
  expect(load).toHaveBeenCalledOnce();
  release(7); expect(await Promise.all(admitted)).toEqual(Array(32).fill(7));
  expect(await reads.run('another', async () => 9)).toBe(9);
});

it('cancels one waiter without aborting the shared owner or its admission', async () => {
  const reads = new MaterializedReads<number>(1, 15_000, 2, 0), controller = new AbortController();
  let finish!: (value: number) => void, owner!: AbortSignal;
  const load = vi.fn((signal: AbortSignal) => { owner = signal; return new Promise<number>(resolve => { finish = resolve; }); });
  const first = reads.run('same', load, undefined, controller.signal), second = reads.run('same', load);
  controller.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  expect(owner.aborted).toBe(false);
  await expect(reads.run('other', async () => 1)).rejects.toThrow('queued');
  const replacement = reads.run('same', load);
  expect(load).toHaveBeenCalledOnce();
  finish(9);
  expect(await Promise.all([second, replacement])).toEqual([9, 9]);
  expect(await reads.run('other', async () => 1)).toBe(1);
});

it('aborts sibling reads when a coalesced loader fails and permits a clean retry', async () => {
  const reads = new MaterializedReads<Uint8Array[]>(1), cancel = vi.fn();
  let signal: AbortSignal | undefined;
  await expect(reads.run('same', value => {
    signal = value;
    return Promise.all([readBoundedStream(new ReadableStream({ cancel }), 1024, undefined, { signal: value }), Promise.reject(new Error('missing sibling'))]);
  })).rejects.toThrow('missing sibling');
  expect(signal?.aborted).toBe(true); expect(cancel).toHaveBeenCalledOnce();
  expect(await reads.run('same', async () => [Uint8Array.of(3)])).toEqual([Uint8Array.of(3)]);
});

it('coalesces queued reads, skips abandoned work and starts surviving keys FIFO', async () => {
  const reads = new MaterializedReads<number>(1, 1000, 8, 3), order: string[] = [];
  let finish!: (value: number) => void;
  const first = reads.run('first', () => new Promise(resolve => { finish = resolve; }));
  const abort = new AbortController();
  const abandoned = reads.run('abandoned', async () => { order.push('abandoned'); return 0; }, undefined, abort.signal);
  const one = reads.run('one', async () => { order.push('one'); return 1; });
  const duplicate = reads.run('one', async () => { throw new Error('duplicate loaded'); });
  const two = reads.run('two', async () => { order.push('two'); return 2; });
  await expect(reads.run('overflow', async () => 3)).rejects.toThrow('queued');
  abort.abort();
  await expect(abandoned).rejects.toMatchObject({ name: 'AbortError' });
  finish(7);
  expect(await Promise.all([first, one, duplicate, two])).toEqual([7, 1, 1, 2]);
  expect(order).toEqual(['one', 'two']);
});

it('keeps queued deadlines absolute and does not release an active timed-out owner', async () => {
  vi.useFakeTimers();
  try {
    const reads = new MaterializedReads<number>(1, 100, 8, 4);
    let finish!: (value: number) => void, finishNext!: (value: number) => void;
    const first = reads.run('first', () => new Promise(resolve => { finish = resolve; }));
    const firstResult = first.catch(error => error);
    await vi.advanceTimersByTimeAsync(60);
    const queued = reads.run('queued', () => new Promise(resolve => { finishNext = resolve; }));
    const queuedResult = queued.catch(error => error);
    await vi.advanceTimersByTimeAsync(40);
    expect(await firstResult).toBeInstanceOf(Error);
    finish(1);
    await vi.advanceTimersByTimeAsync(59);
    let settled = false; void queuedResult.then(() => { settled = true; });
    await Promise.resolve(); expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await queuedResult as Error).message).toContain('deadline');
    const late = reads.run('late', async () => 3);
    const lateResult = late.catch(error => error);
    await vi.advanceTimersByTimeAsync(100);
    expect((await lateResult as Error).message).toContain('deadline');
    finishNext(2);

    // Queue-wait expiration increments metrics.queueTimeouts while active I/O timeout does not
    let finishActive!: (value: number) => void;
    const ownerMetrics = requestMetrics();
    const waiterMetrics = requestMetrics();
    const active = reads.run('active-timeout', () => new Promise(resolve => { finishActive = resolve; }), { waitUntil() {}, metrics: ownerMetrics }).catch(e => e);
    const waiting = reads.run('queue-timeout', async () => 5, { waitUntil() {}, metrics: waiterMetrics }).catch(e => e);
    await vi.advanceTimersByTimeAsync(100);
    expect((await active as Error).message).toContain('deadline');
    expect((await waiting as Error).message).toContain('deadline');
    expect(ownerMetrics).not.toHaveProperty('queueTimeouts');
    expect(waiterMetrics).toMatchObject({ queueTimeouts: 1 });
    finishActive(4);
  } finally { vi.useRealTimers(); }
});

it('marks a 200 body for gzip and drops the plain length', () => {
  const res = gzipOnSend(new Response(new Uint8Array(8), { headers: { 'content-length': '8', vary: 'Origin' } }));
  expect(res.headers.get('content-encoding')).toBe('gzip');
  expect(res.headers.has('content-length')).toBe(false);
  expect(res.headers.get('vary')).toBe('Origin, Accept-Encoding');
});

it('leaves bodiless and non-200 responses alone', () => {
  for (const res of [new Response(null, { status: 304 }), new Response(null), new Response('x', { status: 404 })]) {
    expect(gzipOnSend(res).headers.has('content-encoding')).toBe(false);
  }
});

it('stops a bounded map at its first failure and aborts the mappers still running', async () => {
  const started: number[] = [], aborted: number[] = [];
  const result = mapBounded([0, 1, 2, 3, 4], 2, new AbortController().signal, (item, signal) => {
    started.push(item);
    if (item === 1) return Promise.reject(new Error('read failed'));
    return new Promise((_, reject) => signal.addEventListener('abort', () => { aborted.push(item); reject(signal.reason); }));
  });
  await expect(result).rejects.toThrow('read failed');
  expect(started).toEqual([0, 1]);
  expect(aborted).toEqual([0]);
});

describe('response cache lookups', () => {
  const later = () => new Date(Date.now() + 600_000).toISOString();
  const setup = (match: () => Promise<Response | undefined>) => {
    const cache = { match: vi.fn(match), put: vi.fn(async () => {}), delete: vi.fn(async () => true) };
    vi.stubGlobal('caches', { default: cache });
    const ctx = { waitUntil() {}, metrics: requestMetrics() };
    const build = vi.fn(async () => response(Uint8Array.of(1, 2, 3), 'application/octet-stream', later()));
    return { ctx, build };
  };

  it('builds after a hung lookup times out, and cancels the late hit', async () => {
    vi.useFakeTimers();
    try {
      let late!: (hit: Response) => void, cancelled = false;
      const { ctx, build } = setup(() => new Promise<Response>(resolve => { late = resolve; }));
      const pending = cached(new Request('https://api.example/x'), later(), ctx, build);
      await vi.advanceTimersByTimeAsync(CACHE_MATCH_TIMEOUT_MS - 1);
      expect(build).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(new Uint8Array(await (await pending).arrayBuffer())).toEqual(Uint8Array.of(1, 2, 3));
      expect(ctx.metrics).toMatchObject({ responseCache: 'miss', cacheMatchTimeouts: 1 });
      late(new Response(new ReadableStream({ cancel() { cancelled = true; } })));
      await vi.advanceTimersByTimeAsync(0);
      expect(cancelled).toBe(true);
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it('builds at once when a lookup rejects or throws, and stops on client abort while waiting', async () => {
    try {
      for (const match of [() => Promise.reject(new Error('down')), () => { throw new Error('down'); }]) {
        const { ctx, build } = setup(match as () => Promise<Response | undefined>);
        await cached(new Request('https://api.example/x'), later(), ctx, build);
        expect(build).toHaveBeenCalledOnce();
        expect(ctx.metrics.cacheMatchTimeouts).toBeUndefined();
      }
      const { ctx, build } = setup(() => new Promise(() => {})), abort = new AbortController();
      const pending = cached(new Request('https://api.example/x', { signal: abort.signal }), later(), ctx, build);
      abort.abort(new Error('gone'));
      await expect(pending).rejects.toThrow('gone');
      expect(build).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it('errors a stored exact body that ends short, as a storage fault, and leaves a cancelled one alone', async () => {
    const onShort = vi.fn(), headers = { 'x-av-cached-bytes': '10', 'x-av-cached-exact': '1' };
    await boundCachedResponse(new Response(new Uint8Array(10), { headers }), undefined, onShort).body!.cancel();
    expect(onShort).not.toHaveBeenCalled();
    const short = boundCachedResponse(new Response(new Uint8Array(4), { headers }), undefined, onShort);
    await expect(short.arrayBuffer()).rejects.toBeInstanceOf(StorageUnavailableError);
    expect(onShort).toHaveBeenCalledOnce();
  });
});
