import { LRUCache } from 'lru-cache';
import pMap from 'p-map';
import { DEFAULT_REQUEST_TIMEOUT_MS, MAX_PROVENANCE_BYTES, ResourceLimitError, sha256Hex } from '@av/contracts';
import { fail, Problem } from './problem';
export { parseBoundedJson, ResourceLimitError } from '@av/contracts';

/** R2 or a stored body failed in transit: 503 `publication-unavailable`, which clients retry. */
export class StorageUnavailableError extends Error {}
/** A stored object or body larger than its byte budget: the publication is at fault. */
export class ObjectSizeError extends ResourceLimitError {}

/** `error` unless it is an abort reason, a Problem or a budget error, which pass through: then a `StorageUnavailableError`. */
export function storageFailure(error: unknown, signal?: AbortSignal): unknown {
  if ((signal?.aborted && error === signal.reason) || error instanceof ResourceLimitError || error instanceof StorageUnavailableError || error instanceof Problem) return error;
  return new StorageUnavailableError('Storage read failed', { cause: error });
}

/** @internal Combined ceiling across every isolate-local cache. */
export const MAX_ISOLATE_CACHE_BYTES = 32 * 1024 * 1024;
export const ISOLATE_CACHE_BUDGETS = {
  pointer: 512 * 1024,
  manifest: 4 * 1024 * 1024,
  // Every configured fine and native mask stays resident (worker.test.ts): ~15.0 MiB across 20 surfaces, leaving ~4 MiB of headroom.
  coverage: 19.375 * 1024 * 1024,
  windObjects: 1536 * 1024,
  // One route weather index per configured model (about 1.98 MB with GFS at 103 map frames) plus a second GFS one across a run rollover (resources.test.ts).
  routeIndexes: 2688 * 1024,
  airspaceIndex: 16 * 1024,
  airspaceTiles: 384 * 1024,
  windRoots: 256 * 1024,
  windFrames: 512 * 1024,
  windLayouts: 256 * 1024,
  windSeries: 1536 * 1024,
  launchIndexes: 384 * 1024,
  xcIndexes: 128 * 1024,
  profile: 512 * 1024
} as const;

const wallClock = { now: () => Date.now() };

/** LRU bounded by entry count and accounted bytes (retained typed arrays plus estimated decoded objects), expiring at an absolute time. */
export class ByteCache<K extends NonNullable<unknown>, V extends NonNullable<unknown>> {
  private readonly lru: LRUCache<K, V>;
  constructor(maxEntries: number, maxBytes: number) {
    this.lru = new LRUCache<K, V>({ max: maxEntries, maxSize: maxBytes, perf: wallClock, ttlResolution: 0 });
  }
  get size(): number { return this.lru.size; }
  get bytes(): number { return this.lru.calculatedSize; }
  get(key: K): V | undefined { return this.lru.get(key); }
  delete(key: K): void { this.lru.delete(key); }
  /** Zero-byte entries count as one byte, and entries due within 2 ms are not stored. */
  set(key: K, value: V, bytes: number, until = Infinity): void {
    const now = Date.now();
    // lru-cache expires once age exceeds ttl; one millisecond less expires at `until` itself.
    const ttl = until - now - 1;
    // Delete first: lru-cache keeps the old size when the same value is set again.
    this.lru.delete(key);
    if (!Number.isSafeInteger(bytes) || bytes < 0 || ttl < 1) return;
    this.lru.set(key, value, { size: Math.max(1, bytes), ...(Number.isFinite(ttl) ? { ttl, start: now } : {}) });
  }
}

export interface RequestMetrics {
  r2Reads: number;
  r2Bytes: number;
  cacheHits: number;
  coalesced: number;
  queueTimeouts?: number;
  admitMs?: number;
  admitR2Reads?: number;
  admitR2Bytes?: number;
  r2WaitMs?: number;
  estimateLookupMs?: number;
  airspaceMs?: number;
  latticeMs?: number;
  solveMs?: number;
  seriesSelections?: number;
  routeWeather?: boolean;
  responseCache?: 'hit' | 'miss' | 'bypass';
  /** Cache API lookups that outlasted `CACHE_MATCH_TIMEOUT_MS` and were read as misses. */
  cacheMatchTimeouts?: number;
  route?: string;
  model?: string;
  buildId?: string;
  problemCode?: string;
}
export interface WaitContext {
  waitUntil(promise: Promise<unknown>): void;
  metrics?: RequestMetrics;
  responseCacheEnabled?: boolean;
  cacheOrigin?: string;
  /** The shared pointer copies (`pointer-copy.ts`); absent where the Worker's cache is off. */
  pointerCopy?: Fetcher;
  limitIO?<T>(read: () => Promise<T>): Promise<T>;
}
export function countCacheHit(ctx?: WaitContext): void { if (ctx?.metrics) ctx.metrics.cacheHits++; }

const activeR2Waits = new WeakMap<RequestMetrics, { started: number; count: number }>();

function startR2Wait(metrics: RequestMetrics): () => void {
  let wait = activeR2Waits.get(metrics);
  if (!wait) {
    wait = { started: performance.now(), count: 0 };
    activeR2Waits.set(metrics, wait);
  }
  wait.count++;
  return () => {
    if (--wait.count > 0) return;
    metrics.r2WaitMs = (metrics.r2WaitMs ?? 0) + (performance.now() - wait.started);
    activeR2Waits.delete(metrics);
  };
}

export function r2WaitDuration(metrics: RequestMetrics, finished: number): number | undefined {
  const wait = activeR2Waits.get(metrics);
  return wait ? (metrics.r2WaitMs ?? 0) + (finished - wait.started) : metrics.r2WaitMs;
}

export function getR2Object(bucket: R2Bucket, key: string, ctx?: WaitContext, options?: Omit<R2GetOptions, 'onlyIf'> & { onlyIf?: undefined }): Promise<R2ObjectBody | null>;
export function getR2Object(bucket: R2Bucket, key: string, ctx: WaitContext | undefined, options: R2GetOptions): Promise<R2Object | R2ObjectBody | null>;
export async function getR2Object(bucket: R2Bucket, key: string, ctx?: WaitContext, options?: R2GetOptions): Promise<R2Object | R2ObjectBody | null> {
  const metrics = ctx?.metrics;
  const stopWait = metrics && startR2Wait(metrics);
  if (metrics) metrics.r2Reads++;
  try { return await bucket.get(key, options); }
  catch (error) { throw storageFailure(error); }
  finally { stopWait?.(); }
}

export function waitFor<T>(promise: Promise<T>, signal?: AbortSignal, discard?: (value: T) => void): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    let cancelled = false;
    const abort = () => { cancelled = true; reject(signal.reason); };
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
    promise.then(value => { if (cancelled) discard?.(value); else resolve(value); }, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}

interface QueuedRead<T> {
  key: string;
  load: (signal: AbortSignal) => Promise<T>;
  ctx?: WaitContext;
  consumers: number;
  started: boolean;
  settled: boolean;
  deadline: number;
  timer?: ReturnType<typeof setTimeout>;
  resolve(value: T): void;
  reject(error: unknown): void;
  promise: Promise<T>;
}

interface ActiveRead<T> {
  promise: Promise<T>;
  deadlineError?: Error;
  group?: { consumers: number; cancel(): void };
}

/** Share only completed plain values, never an R2 object, response or readable stream. */
export class MaterializedReads<T> {
  private pending = new Map<string, ActiveRead<T>>();
  private queued = new Map<string, QueuedRead<T>>();
  private queue: QueuedRead<T>[] = [];
  private waiters = 0;
  constructor(readonly maxPending = 16, readonly timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, readonly maxWaiters = 1024, readonly maxQueued = 64) {}
  /** A group owns only waiters on other pools. Abandon those waiters once the last client leaves. */
  static groups<T>(limit: number): MaterializedReads<T> {
    const reads = new MaterializedReads<T>(limit, DEFAULT_REQUEST_TIMEOUT_MS, limit, 0);
    reads.grouped = true;
    return reads;
  }
  private grouped = false;
  run(key: string, load: (signal: AbortSignal) => Promise<T>, ctx?: WaitContext, waiterSignal?: AbortSignal): Promise<T> {
    if (waiterSignal?.aborted) return Promise.reject(waiterSignal.reason);
    const existing = this.pending.get(key);
    if (existing?.deadlineError) return Promise.reject(existing.deadlineError);
    if (this.waiters >= this.maxWaiters) return Promise.reject(new ResourceLimitError('Too many concurrent object waiters'));
    if (existing) {
      this.waiters++; if (ctx?.metrics) ctx.metrics.coalesced++;
      return this.follow(existing, waiterSignal);
    }
    const waiting = this.queued.get(key);
    if (waiting && !waiting.settled) {
      this.waiters++; waiting.consumers++; if (ctx?.metrics) ctx.metrics.coalesced++;
      return this.consume(waiting, waiterSignal);
    }
    this.waiters++;
    if (this.pending.size < this.maxPending) return this.own(key, load, ctx, waiterSignal);
    if (this.queue.length >= this.maxQueued) {
      this.waiters--;
      return Promise.reject(new ResourceLimitError('Too many queued object reads'));
    }
    return this.enqueue(key, load, ctx, waiterSignal);
  }
  private consume(entry: QueuedRead<T>, waiterSignal?: AbortSignal): Promise<T> {
    return waitFor(entry.promise, waiterSignal).finally(() => this.release(entry));
  }
  private release(entry: QueuedRead<T>): void {
    this.waiters--;
    entry.consumers--;
    if (!entry.started && entry.consumers === 0 && !entry.settled) this.drop(entry);
  }
  private drop(entry: QueuedRead<T>, timedOut = false): void {
    entry.settled = true;
    clearTimeout(entry.timer);
    if (this.queued.get(entry.key) === entry) this.queued.delete(entry.key);
    const index = this.queue.indexOf(entry);
    if (index >= 0) this.queue.splice(index, 1);
    if (timedOut && entry.ctx?.metrics) {
      entry.ctx.metrics.queueTimeouts = (entry.ctx.metrics.queueTimeouts ?? 0) + 1;
    }
    entry.reject(new ResourceLimitError('Object read deadline exceeded'));
  }
  private enqueue(key: string, load: (signal: AbortSignal) => Promise<T>, ctx?: WaitContext, waiterSignal?: AbortSignal): Promise<T> {
    let resolve!: (value: T) => void, reject!: (error: unknown) => void;
    const promise = new Promise<T>((success, failure) => { resolve = success; reject = failure; });
    const entry: QueuedRead<T> = { key, load, ctx, consumers: 1, started: false, settled: false, deadline: Date.now() + this.timeoutMs, resolve, reject, promise };
    entry.timer = setTimeout(() => { if (!entry.started && !entry.settled) this.drop(entry, true); }, this.timeoutMs);
    this.queue.push(entry);
    this.queued.set(key, entry);
    ctx?.waitUntil(promise.then(() => undefined, () => undefined));
    return this.consume(entry, waiterSignal);
  }
  private own(key: string, load: (signal: AbortSignal) => Promise<T>, ctx?: WaitContext, waiterSignal?: AbortSignal): Promise<T> {
    const entry = this.execute(key, load, ctx);
    return this.follow(entry, waiterSignal);
  }
  private follow(entry: ActiveRead<T>, signal?: AbortSignal): Promise<T> {
    const { group } = entry;
    if (group) group.consumers++;
    return waitFor(entry.promise, signal).finally(() => {
      this.waiters--;
      if (group && --group.consumers === 0 && signal?.aborted) group.cancel();
    });
  }
  private execute(key: string, load: (signal: AbortSignal) => Promise<T>, ctx?: WaitContext, timeoutMs = this.timeoutMs): ActiveRead<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const entry: ActiveRead<T> = { promise: undefined as unknown as Promise<T> };
    if (this.grouped) entry.group = { consumers: 0, cancel: () => {
      if (this.pending.get(key) === entry) {
        this.pending.delete(key);
        controller.abort();
      }
    } };
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => {
      const error = new ResourceLimitError('Object read deadline exceeded');
      entry.deadlineError = error;
      controller.abort(error);
      reject(error);
    }, timeoutMs); });
    // R2 get() cannot be cancelled. A caller deadline must not release its
    // owner's admission slot while that underlying operation is still alive.
    const operation = (async () => load(controller.signal))().finally(() => { if (this.pending.get(key) === entry) this.pending.delete(key); this.drain(); });
    entry.promise = Promise.race([operation, deadline]).catch(error => { controller.abort(error); throw error; }).finally(() => { clearTimeout(timer); });
    this.pending.set(key, entry);
    ctx?.waitUntil(operation.then(() => undefined, () => undefined));
    return entry;
  }
  private drain(): void {
    while (this.pending.size < this.maxPending && this.queue.length) {
      const entry = this.queue.shift()!;
      if (this.queued.get(entry.key) === entry) this.queued.delete(entry.key);
      if (entry.settled || entry.consumers === 0 || entry.deadline <= Date.now()) {
        if (!entry.settled && entry.consumers > 0 && entry.deadline <= Date.now() && entry.ctx?.metrics) {
          entry.ctx.metrics.queueTimeouts = (entry.ctx.metrics.queueTimeouts ?? 0) + 1;
        }
        entry.settled = true;
        clearTimeout(entry.timer);
        entry.reject(new ResourceLimitError('Object read deadline exceeded'));
        continue;
      }
      entry.started = true;
      clearTimeout(entry.timer);
      const owner = this.execute(entry.key, entry.load, entry.ctx, entry.deadline - Date.now());
      owner.promise.then(value => { if (!entry.settled) { entry.settled = true; entry.resolve(value); } },
        error => { if (!entry.settled) { entry.settled = true; entry.reject(error); } });
    }
  }
}

const MAX_IN_FLIGHT_READ_BYTES = 32 * 1024 * 1024;
let reservedReadBytes = 0;
/** @internal */
export function inFlightAllocationBytes(): number { return reservedReadBytes; }

export function reserveAllocation(bytes: number): () => void {
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || reservedReadBytes + bytes > MAX_IN_FLIGHT_READ_BYTES) throw new ResourceLimitError('In-flight read byte budget exceeded');
  reservedReadBytes += bytes;
  let released = false;
  return () => { if (!released) { released = true; reservedReadBytes -= bytes; } };
}

/** Permits from the shared pool that together hold at most `limit` bytes of it, so other reads always keep the rest. */
function allocationShare(limit: number): (bytes: number) => () => void {
  let held = 0;
  return bytes => {
    if (held + bytes > limit) throw new ResourceLimitError('Share of the in-flight read byte budget exceeded');
    const release = reserveAllocation(bytes);
    held += bytes;
    let released = false;
    return () => { if (!released) { released = true; held -= bytes; release(); } };
  };
}

// Optional cache fills hold their permit until the Cache API settles, which a stalled cache can delay indefinitely.
const optionalFill = allocationShare(MAX_IN_FLIGHT_READ_BYTES / 4);
/** A permit from the shared pool for optional cache fills and early wind ranges. Skip the optimization when full. */
export function reserveOptionalAllocation(bytes: number, headroom = 0): (() => void) | undefined {
  if (reservedReadBytes + bytes + headroom > MAX_IN_FLIGHT_READ_BYTES) return;
  try { return optionalFill(bytes); } catch { return; }
}
/** A permit for a route estimate's lattice, held while its weather and airspace load. ICON-EU at 67° N with 24 daylight hours needs the most, about 9 MB. */
export const reserveLatticeAllocation = allocationShare(MAX_IN_FLIGHT_READ_BYTES / 2);

/** The Cache API of the data centre, absent outside a Worker. */
export const edgeCache = (): Cache | undefined => typeof caches === 'undefined' ? undefined : (caches as CacheStorage & { default?: Cache }).default;

/** A Cache API lookup slower than this is a miss: a stalled cache must not hold a request past the client's timeout. */
export const CACHE_MATCH_TIMEOUT_MS = 1000;
/** `cache.match(request)`, as undefined when it rejects or outlasts `CACHE_MATCH_TIMEOUT_MS`; a late hit's body is discarded. */
export function matchCache(cache: Cache, request: Request, metrics?: RequestMetrics): Promise<Response | undefined> {
  return new Promise(resolve => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      if (metrics) metrics.cacheMatchTimeouts = (metrics.cacheMatchTimeouts ?? 0) + 1;
      resolve(undefined);
    }, CACHE_MATCH_TIMEOUT_MS);
    // A synchronous throw from match is a miss too.
    Promise.resolve().then(() => cache.match(request)).then(hit => {
      if (settled) { void hit?.body?.cancel().catch(() => {}); return; }
      settled = true; clearTimeout(timer); resolve(hit);
    }, () => { if (!settled) { settled = true; clearTimeout(timer); resolve(undefined); } });
  });
}

export async function readBoundedStream(stream: ReadableStream<Uint8Array>, limit: number, ctx?: WaitContext, options: { signal?: AbortSignal; timeoutMs?: number; reserved?: boolean; exactLength?: boolean; allowView?: boolean } = {}): Promise<Uint8Array> {
  const { signal, exactLength, allowView, reserved, timeoutMs } = options;
  let held = 0;
  const hold = (n: number) => {
    if (reserved || (exactLength && limit === 0)) return;
    const d = n - held;
    if (d < 0 && n > 0) reservedReadBytes += d;
    else if (d || !held) reserveAllocation(d);
    held = n;
  };
  let cap = !Number.isSafeInteger(limit) || limit < 0 ? -1 : exactLength ? limit : Math.min(limit, 16384);
  try { hold(cap); }
  catch (e) { void stream.cancel(e).catch(() => {}); throw e; }
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, timer: ReturnType<typeof setTimeout> | undefined, abort: (() => void) | undefined;
  try {
    reader = stream.getReader();
    let bytes = new Uint8Array(cap), length = 0, chunks = 0, failure: { reason: unknown } | undefined;
    const cancel = <E>(reason: E): E => { failure = { reason }; void reader!.cancel(reason).catch(() => {}); return reason; };
    abort = () => cancel(signal!.reason);
    timer = setTimeout(() => cancel(new ResourceLimitError('Object body deadline exceeded')), timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    for (;;) {
      const next = await reader.read();
      if (failure) throw failure.reason;
      if (next.done) break;
      if (++chunks > 65_536) throw cancel(new ResourceLimitError('Stream fragmentation exceeds budget'));
      const n = next.value.byteLength;
      if (ctx?.metrics) ctx.metrics.r2Bytes += n;
      if (length + n > limit) throw cancel(new ObjectSizeError('Response exceeds byte budget'));
      if (length + n > cap) {
        let m = cap;
        while (m < length + n) m = Math.min(limit, m * 2);
        try { hold(cap + m); } catch (e) { throw cancel(e); }
        const g = new Uint8Array(m);
        g.set(bytes.subarray(0, length));
        bytes = g; cap = m; hold(cap);
      }
      bytes.set(next.value, length); length += n;
    }
    if (exactLength && length !== limit) throw new StorageUnavailableError('Body ended before the object size');
    if (length === cap) return bytes;
    if (allowView) return bytes.subarray(0, length);
    hold(cap + length);
    return bytes.slice(0, length);
  } finally { clearTimeout(timer); if (abort) signal?.removeEventListener('abort', abort); reservedReadBytes -= held; reader?.releaseLock(); }
}

export async function readObjectBytes(object: R2ObjectBody, limit: number, range: false | 'up-to' | 'exact' = false, ctx?: WaitContext, signal?: AbortSignal, reserved = false): Promise<Uint8Array> {
  if (signal?.aborted) { void object.body.cancel(signal.reason).catch(() => {}); throw signal.reason; }
  if (!Number.isSafeInteger(limit) || limit < 0 || (!range && (!Number.isSafeInteger(object.size) || object.size < 0 || object.size > limit))) {
    void object.body.cancel().catch(() => {});
    throw new ObjectSizeError('Object exceeds byte budget');
  }
  const metrics = ctx?.metrics;
  const stopWait = metrics && startR2Wait(metrics);
  try { return await readBoundedStream(object.body, range ? limit : object.size, ctx, { signal, reserved, exactLength: range !== 'up-to' }); }
  catch (error) { throw storageFailure(error, signal); }
  finally { stopWait?.(); }
}

/**
 * `length` bytes at `offset` of `key`, whose stored size and `customMetadata.sha256` must be `stored`'s: `missing()` when
 * absent, 503 `publication-invalid` when they differ.
 */
export async function readVerifiedRange(bucket: R2Bucket, key: string, stored: { bytes: number; sha256: string }, offset: number, length: number,
  ctx: WaitContext, signal: AbortSignal, missing: () => never): Promise<Uint8Array> {
  const object = await getR2Object(bucket, key, ctx, { range: { offset, length } });
  if (!object || !('body' in object)) return missing();
  if (object.size !== stored.bytes || object.customMetadata?.sha256 !== stored.sha256 || !object.range
    || !('offset' in object.range) || object.range.offset !== offset || !('length' in object.range) || object.range.length !== length) {
    void object.body.cancel().catch(() => {});
    return fail(503, 'publication-invalid', 'Stored range differs from its publication');
  }
  return readObjectBytes(object, length, 'exact', ctx, signal);
}

interface VerifiedObjectRead {
  missing(): never;
  invalid(): never;
  /** Bytes already reserved by the caller. */
  reserved?: boolean;
  /** Reserve this many times the object's size while it is read and `check`ed. */
  hold?: number;
  check?(bytes: Uint8Array): void;
}
/** The whole object at `key`, checked against the SHA-256 and size (when given) its parent names. */
export async function readVerifiedObject(bucket: R2Bucket, key: string, expected: { sha256: string; bytes?: number }, limit: number,
  ctx: WaitContext | undefined, signal: AbortSignal, read: VerifiedObjectRead): Promise<Uint8Array> {
  const object = await getR2Object(bucket, key, ctx);
  if (!object) return read.missing();
  let release = () => {};
  if (read.hold) {
    if (!Number.isSafeInteger(object.size) || object.size < 1 || object.size > limit) {
      void object.body.cancel().catch(() => {});
      throw new ObjectSizeError('Object exceeds byte budget');
    }
    try { release = reserveAllocation(read.hold * object.size); }
    catch (error) { void object.body.cancel().catch(() => {}); throw error; }
  }
  try {
    const bytes = await readObjectBytes(object, limit, false, ctx, signal, read.reserved || read.hold !== undefined);
    if ((expected.bytes !== undefined && bytes.length !== expected.bytes) || await sha256Hex(bytes) !== expected.sha256) return read.invalid();
    signal.throwIfAborted();
    read.check?.(bytes);
    return bytes;
  } finally { release(); }
}

/**
 * `map` over `items`, at most `concurrency` at once, in order. The first failure rejects and aborts the signal the
 * other mappers read with.
 */
export function mapBounded<T, R>(items: readonly T[], concurrency: number, signal: AbortSignal, map: (item: T, signal: AbortSignal, index: number) => Promise<R>): Promise<R[]> {
  const failed = new AbortController(), reads = AbortSignal.any([signal, failed.signal]);
  return pMap(items, (item, index) => map(item, reads, index).catch((error: unknown) => { failed.abort(error); throw error; }), { concurrency, signal });
}

export function estimateJsonBytes(value: unknown): number {
  if (typeof value === 'string') return 24 + value.length * 2;
  if (value === null || typeof value !== 'object') return 16;
  if (Array.isArray(value)) return 40 + value.length * 8 + value.reduce((sum, item) => sum + estimateJsonBytes(item), 0);
  return 64 + Object.entries(value).reduce((sum, [key, item]) => sum + 32 + 24 + key.length * 2 + estimateJsonBytes(item), 0);
}

// Reserve before constructing a body. One lease covers the payload and both Cache API
// tee branches; it is released only after every branch consumes, cancels or expires.
let responseBytes = 0;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const CACHED_RESPONSE_BYTES = 'x-av-cached-bytes';
/** Marks a cached body whose `x-av-cached-bytes` is its exact length, not an upper bound. */
const CACHED_RESPONSE_EXACT = 'x-av-cached-exact';
/** `exact`: the body is `size` bytes, so ending sooner is a fault; otherwise `size` is an upper bound. */
interface BodyLease { size: number; exact: boolean; retain(): void; release(): void }
const bodyLeases = new WeakMap<ReadableStream<Uint8Array>, BodyLease>();
export function transferBodyLease(from: ReadableStream<Uint8Array> | null, to: ReadableStream<Uint8Array> | null): void {
  if (!from || !to || from === to) return;
  const lease = bodyLeases.get(from);
  if (lease) {
    bodyLeases.set(to, lease);
  }
}
function reserveResponse(size: number, exact: boolean): BodyLease {
  const reserved = Math.max(1, size) * 4;
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_PROVENANCE_BYTES || responseBytes + reserved > MAX_RESPONSE_BYTES) throw new ResourceLimitError('Outgoing response byte budget exceeded');
  responseBytes += reserved;
  let refs = 1;
  return { size, exact, retain() { refs++; }, release() { if (--refs === 0) responseBytes -= reserved; } };
}
function wrapResponse(response: Response, lease: BodyLease, timeoutMs: number, onShort?: () => void): Response {
  if (!response.body) { lease.release(); return response; }
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined, released = false, length = 0, failure: unknown;
  const release = () => { if (!released) { released = true; clearTimeout(timer); lease.release(); } };
  try {
    reader = response.body.getReader();
    timer = setTimeout(() => { failure = new ResourceLimitError('Response body deadline exceeded'); void reader!.cancel(failure).catch(() => {}); release(); }, timeoutMs);
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await reader!.read();
          if (failure) throw failure;
          if (next.done) {
            if (lease.exact && length !== lease.size) { onShort?.(); throw new StorageUnavailableError('Cached body ended before its stored length'); }
            controller.close(); release();
          }
          else {
            length += next.value.byteLength;
            if (length > lease.size) { void reader!.cancel().catch(() => {}); throw new ResourceLimitError('Outgoing body exceeds declared size'); }
            controller.enqueue(next.value);
          }
        } catch (error) { controller.error(error); release(); }
      },
      cancel(reason) { release(); return reader!.cancel(reason); }
    }, { highWaterMark: 0 });
    bodyLeases.set(body, lease);
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  } catch (error) { release(); throw error; }
}
/**
 * The callback cannot allocate a payload until the outgoing byte permit exists. With `exact`, `size` is the body's
 * length and a body that ends sooner errors (calling `onShort`) instead of completing; otherwise it is an upper bound.
 */
export function createBoundedResponse(size: number, create: () => Response, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, exact = false, onShort?: () => void): Response {
  const lease = reserveResponse(size, exact);
  let response: Response;
  try { response = create(); } catch (error) { lease.release(); throw error; }
  return wrapResponse(response, lease, timeoutMs, onShort);
}
const DECIMAL_SIZE = /^(?:0|[1-9]\d{0,6})$/;
/** Wrap a streaming cache hit before reading it; API-created bodies already have a lease. */
export function boundResponse(response: Response, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, maxBytes?: number): Response {
  if (!response.body || bodyLeases.has(response.body)) return response;
  const declared = response.headers.get('content-length');
  let size: number;
  if (declared !== null) {
    if (!DECIMAL_SIZE.test(declared)) {
      void response.body.cancel().catch(() => {});
      throw new ResourceLimitError('Invalid cached response size');
    }
    size = Number(declared);
  } else {
    size = maxBytes !== undefined ? Math.min(1024 * 1024, maxBytes) : 1024 * 1024;
  }
  if (maxBytes !== undefined && size > maxBytes) {
    void response.body.cancel().catch(() => {});
    throw new ResourceLimitError('Outgoing response byte budget exceeded');
  }
  try { return createBoundedResponse(size, () => response, timeoutMs); }
  catch (error) { void response.body.cancel().catch(() => {}); throw error; }
}
/**
 * Cache API streams can lose Content-Length; cache-owned metadata retains the reservation. A hit stored with its exact
 * length errors if it ends short, and calls `onShort` so the caller can drop the entry.
 */
export function boundCachedResponse(response: Response, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, onShort?: () => void, maxBytes?: number): Response {
  const value = response.headers.get(CACHED_RESPONSE_BYTES);
  if (value === null) return boundResponse(response, timeoutMs, maxBytes);
  try {
    if (!DECIMAL_SIZE.test(value)) throw new ResourceLimitError('Invalid cached response size');
    const size = Number(value), cl = response.headers.get('content-length');
    if (maxBytes !== undefined && (size > maxBytes || (cl !== null && (!DECIMAL_SIZE.test(cl) || Number(cl) > maxBytes)))) {
      throw new ResourceLimitError('Outgoing response byte budget exceeded');
    }
    const headers = new Headers(response.headers), exact = headers.get(CACHED_RESPONSE_EXACT) === '1';
    headers.delete(CACHED_RESPONSE_BYTES); headers.delete(CACHED_RESPONSE_EXACT);
    return createBoundedResponse(size, () => new Response(response.body, { status: response.status, statusText: response.statusText, headers }), timeoutMs, exact, onShort);
  } catch (error) { void response.body?.cancel().catch(() => {}); throw error; }
}
export function forkResponseForCache(response: Response, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): { client: Response; cache: Response } {
  const bounded = boundResponse(response, timeoutMs);
  if (!bounded.body) return { client: bounded, cache: bounded.clone() };
  const lease = bodyLeases.get(bounded.body)!;
  let copy: Response;
  try {
    copy = bounded.clone();
  } catch (error) {
    void bounded.body.cancel(error).catch(() => {});
    throw error;
  }
  // Each tee branch has its own reference. The original source keeps its guard
  // until it drains, so neither sibling can release another stream's permit.
  lease.retain(); lease.retain();
  const cache = wrapResponse(copy, lease, timeoutMs);
  cache.headers.set(CACHED_RESPONSE_BYTES, String(lease.size));
  if (lease.exact) cache.headers.set(CACHED_RESPONSE_EXACT, '1');
  return { client: wrapResponse(bounded, lease, timeoutMs), cache };
}

/** The bucket's value, made by `create` on first use. */
export function perBucket<T>(map: WeakMap<R2Bucket, T>, bucket: R2Bucket, create: () => T): T {
  let value = map.get(bucket);
  if (!value) { value = create(); map.set(bucket, value); }
  return value;
}
const binaryReads = new WeakMap<R2Bucket, MaterializedReads<Uint8Array>>();
export const MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST = 8;
export const MAX_BINARY_READ_CONCURRENCY = 32;
export const MAX_BINARY_READ_WAITERS = 192;
const MAX_BINARY_READ_QUEUED = 128;
export function binaryRead(bucket: R2Bucket, key: string, load: (signal: AbortSignal) => Promise<Uint8Array>, ctx: WaitContext, waiterSignal?: AbortSignal): Promise<Uint8Array> {
  const reads = perBucket(binaryReads, bucket, () => new MaterializedReads(MAX_BINARY_READ_CONCURRENCY, DEFAULT_REQUEST_TIMEOUT_MS, MAX_BINARY_READ_WAITERS, MAX_BINARY_READ_QUEUED));
  const { limitIO } = ctx;
  return reads.run(key, limitIO ? signal => limitIO(() => load(signal)) : load, ctx, waiterSignal);
}
