import { frameChunkPath, framePackPath, frameSpan } from '@av/contracts/paths';
import { readProblem } from './client-api.ts';
import { retryAttempt, retryDelayMs, waitForRetry } from './client-retry.ts';
import { isTransientStatus } from '@av/contracts/format';
import { FINE_TOP, WIND_FINE_CELL_BYTES, WIND_FINE_TILE_SIZE, WIND_PACK_MAX_BYTES, WIND_PACK_MAX_QUERY_CHARS, WIND_PACK_MAX_SPANS, WIND_SPAN_MAX_BYTES, WIND_SPAN_MAX_TILES } from '@av/contracts/wind-data';
import type { PackedWindChunk } from '@av/records/wind';
import type { PreparationBudget, PreparationLease } from './client-preparation-budget.ts';
import type { ForecastRequestHandle, ForecastRequestSpec, RequestPriority } from './client-request-scheduler.ts';
import { WindCapacityError, type CachedBytes, type PendingBytes, type WindDataCache, type WindOwner, type WindReadResult } from './client-wind-cache.ts';

interface ChunkSource {
  root: string;
  /** Static chunks use a build-wide cache key but are always fetched from the requested frame. */
  cacheRoot?: string;
}
export interface WindChunkTask { kind: string; tile: number; bytes: number }
type Decode = (kind: string, bytes: Uint8Array) => PackedWindChunk | DataView;
interface Tile extends WindChunkTask { entry: CachedBytes; decode: Decode }
const rowSpan = (row: Tile[]) => frameSpan(row[0]!.kind, row[0]!.tile, row.at(-1)!.tile);
function byTile(a: Tile, b: Tile): number {
  if (a.kind === b.kind) return a.tile - b.tile;
  return a.kind < b.kind ? -1 : 1;
}

interface OpenPack {
  root: string;
  cache: WindDataCache;
  rows: Tile[][];
  chars: number;
  bytes: number;
  pending: PendingBytes;
}

/**
 * One server's online layers can add a row until the request leaves its lane. No collecting timer:
 * only rows of the same frame and priority ready before dispatch can share a body. Entries retain
 * their own owner sets and decoders, so promotion and cancellation follow all the readers.
 */
export class FramePacks {
  private readonly open = new Set<OpenPack>();

  send(reader: WindOwner, root: string, row: Tile[], start: (tiles: Tile[], spans?: string[], close?: () => void) => PendingBytes): void {
    const chars = rowSpan(row).length, bytes = sourceBytes(row[0]!) * row.length;
    if (bytes > WIND_PACK_MAX_BYTES) { start(row); return; }
    for (const pack of this.open) {
      if (pack.root !== root || isColumns(pack.rows[0]![0]!) !== isColumns(row[0]!) || pack.cache !== reader.cache || pendingForeground(pack.pending) !== reader.foreground
        || pack.pending.controller.signal.aborted || pack.rows.length >= WIND_PACK_MAX_SPANS
        || pack.bytes + bytes > WIND_PACK_MAX_BYTES || pack.chars + 1 + chars > WIND_PACK_MAX_QUERY_CHARS) continue;
      const budget = reader.cache.preparationBudget;
      if (budget && !budget.canReserve(2 * (pack.bytes + bytes), reader.foreground ? 'foreground' : 'background')) continue;
      pack.rows.push(row);
      pack.chars += 1 + chars;
      pack.bytes += bytes;
      for (const { entry } of row) {
        entry.pending = pack.pending;
        pack.pending.entries.push(entry);
      }
      return;
    }
    const rows = [row], batch = row.slice(), spans: string[] = [];
    const pending = start(batch, spans, () => {
      this.open.delete(pack);
      if (rows.length < 2) return;
      // Layer arrival determines admission. Derive the URL, decoders and stream targets in one wire order.
      rows.sort((a, b) => byTile(a[0]!, b[0]!) || a.length - b.length);
      let i = 0;
      for (const tiles of rows) {
        spans.push(rowSpan(tiles));
        for (const tile of tiles) {
          batch[i] = tile;
          pending.entries[i++] = tile.entry;
        }
      }
    });
    const pack = { root, cache: reader.cache, rows, chars, bytes, pending };
    if (!pending.queued) this.open.add(pack);
  }
}

/** Winds with every height. One row can be five times the tiles of the first colours, which would wait for a shared body. */
const isColumns = (item: WindChunkTask) => item.kind === 'wind';
/** The API verifies and bills projections against the full source span. */
const sourceBytes = (item: WindChunkTask) => item.kind === FINE_TOP ? WIND_FINE_CELL_BYTES * WIND_FINE_TILE_SIZE ** 2 : item.bytes;
export class UnsupportedProjection extends Error {}
export interface WindTransportOptions {
  fetchImpl?: typeof fetch;
  request?: (spec: ForecastRequestSpec & { init?: RequestInit }) => ForecastRequestHandle;
  coalesceSpans?: boolean;
  /** true packs the rows of one online view. Pass the same FramePacks to combine a server's layers. */
  packRows?: boolean | FramePacks;
  /** Transient failures retry with p-retry backoff: `retryMinTimeoutMs`, then ×4, jittered ×1–2. */
  retries?: number;
  retryMinTimeoutMs?: number;
}

/**
 * Spans stay inside aligned stripes: the largest power of two of tiles, at most the API's
 * `WIND_SPAN_MAX_TILES`, whose bytes fit `WIND_SPAN_MAX_BYTES`. Stripes divide the 512-entry page, so a span URL
 * depends only on which tiles of its stripe a view needs. A foreground load keeps up to 12 requests
 * in flight and a background one 4, under the scheduler's 24 active and 64 queued.
 */
const FOREGROUND_LANES = 12, BACKGROUND_LANES = 4;
/** Tiles per aligned span stripe for chunks of `bytes` bytes. */
export const spanStripe = (bytes: number): number => 2 ** Math.floor(Math.log2(Math.max(1, Math.min(WIND_SPAN_MAX_TILES, Math.floor(WIND_SPAN_MAX_BYTES / bytes)))));
const sameSpan = (left: number, right: number | undefined, bytes: number) => left + 1 === right && right % spanStripe(bytes) !== 0;
/** Start pan coverage here so the last fifth of a visible row overlaps the next round trip (#2609). */
const WIND_MARGIN_START = 0.8;
/** Cancel reason for a queued request moved behind newer work; it re-runs without spending a retry. */
const DEMOTED_REQUEST = new Error('Demoted wind request');

class WindTransientError extends Error {
  constructor(message: string, readonly retryAfterMs = 0, options?: ErrorOptions) { super(message, options); this.name = 'WindTransientError'; }
}

/** Whether a numeric load failed on the network (offline, 429/502/503/504, timeout, cooldown) and may succeed later. */
export function isTransientNumericError(error: unknown): boolean {
  return error instanceof WindTransientError || (error instanceof DOMException && error.name === 'TimeoutError');
}

/* Cancelling this waiter must not cancel the load for other owners. */
export function waitForWind<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

const pendingForeground = (pending: PendingBytes): boolean => pending.entries.some(entry => [...entry.owners].some(owner => owner.foreground));

/**
 * One wind source's claim on shared cache entries and the requests that fill them: priority,
 * held entries, span coalescing into lanes, streamed reads into cache bytes, retries and demotion.
 */
export class WindTransport implements WindOwner {
  foreground: boolean;
  readonly held = new Set<CachedBytes>();
  private readonly promoted = new Set<() => void>();
  constructor(readonly cache: WindDataCache, private readonly budget: PreparationBudget | undefined, private readonly options: WindTransportOptions, priority?: RequestPriority, private readonly preferBackground = false) {
    this.foreground = priority !== 'background';
  }

  /** Calls `listener` whenever this transport becomes foreground; returns its removal. */
  onPromote(listener: () => void): () => void {
    this.promoted.add(listener);
    return () => { this.promoted.delete(listener); };
  }

  setPriority(priority: RequestPriority): void {
    const promoted = !this.foreground && priority === 'foreground';
    this.foreground = priority === 'foreground';
    if (promoted) for (const listener of [...this.promoted]) listener();
    for (const entry of this.held) if (entry.pending) {
      if (this.foreground) for (const handle of entry.pending.handles) handle.promote();
      else if (!pendingForeground(entry.pending)) for (const handle of entry.pending.handles) if (handle.started === false) { handle.cancel(DEMOTED_REQUEST); entry.pending.revoke.get(handle)?.(); }
      for (const wake of entry.pending.wake) wake();
    }
  }

  hold(entry: CachedBytes): CachedBytes {
    if (this.held.has(entry)) this.cache.release(entry);
    else { this.held.add(entry); entry.owners.add(this); }
    return entry;
  }

  release(entry: CachedBytes): void {
    if (!this.held.delete(entry)) return;
    entry.owners.delete(this);
    this.cache.release(entry);
  }

  releaseAll(): void {
    for (const entry of [...this.held]) this.release(entry);
  }

  /** Move a completed read's references to the view, dropping any duplicate claims. */
  transferTo(view: WindTransport): void {
    for (const entry of this.held) {
      entry.owners.delete(this);
      view.hold(entry);
    }
    this.held.clear();
  }

  /** Await a shared fill; an aborted caller drains the fill when no other owner references it. */
  async wait(pending: PendingBytes, signal: AbortSignal): Promise<WindReadResult> {
    // A foreground owner joining a background fill promotes its requests and wakes one parked on the background budget.
    if (this.foreground) { for (const handle of pending.handles) handle.promote(); for (const wake of [...pending.wake]) wake(); }
    try { return await waitForWind(pending.promise, signal); }
    catch (error) {
      if (signal.aborted && pending.entries.every(entry => !entry.references)) await pending.promise.catch(() => {});
      throw error;
    }
  }

  /** Stream `url` into `targets` in order, retrying transient failures and demotions. */
  async read(url: string, type: string, targets: CachedBytes[], pending: PendingBytes, onTail?: () => void): Promise<WindReadResult> {
    const attemptSignal = pending.controller.signal;
    attemptSignal.throwIfAborted();
    if (this.cache.failureRemaining(url) > 0) throw new WindTransientError('Numeric resource is cooling down');
    const transient = (error: unknown) => error instanceof WindTransientError || (error instanceof TypeError && !attemptSignal.aborted);
    // A demotion re-runs at once and never spends a retry, even after the last one; p-retry
    // checks its retry budget before any predicate, so demotions are looped here instead.
    const retries = this.options.retries ?? 2, minTimeout = this.options.retryMinTimeoutMs ?? 250;
    let spent = 0;
    for (;;) {
      try {
        return await retryAttempt(() => this.readOnce(url, type, targets, pending, onTail), {
          retries: Math.max(0, retries - spent), minTimeout, factor: 4, randomize: true, signal: attemptSignal,
          shouldRetry: ({ error }) => transient(error),
          onFailedAttempt: ({ error, retriesLeft }) => {
            if (transient(error)) spent++;
            if (!(error instanceof WindTransientError) || !error.retryAfterMs) return;
            this.cache.recordFailure(url, Date.now(), error.retryAfterMs);
            if (retriesLeft) return waitForRetry(error.retryAfterMs - minTimeout, attemptSignal);
          }
        });
      } catch (error) {
        if (error === DEMOTED_REQUEST) { attemptSignal.throwIfAborted(); continue; }
        // Only a read a foreground owner waits on starts a cooldown: a failed background read (horizon or warm-ahead) must not block the switch to it.
        if (transient(error) && pendingForeground(pending)) this.cache.recordFailure(url);
        throw error instanceof TypeError && !attemptSignal.aborted ? new WindTransientError(error.message, 0, { cause: error }) : error;
      }
    }
  }

  private get coalesce(): boolean {
    return (this.options.coalesceSpans ?? !this.options.fetchImpl) && !this.cache.spansUnsupported;
  }

  /** Two overlapping reads must fit one load's lanes and preserve each cold, aligned span. Count fine tiles singly. */
  canStage(root: string, tiles: readonly number[], bytes: number, visible: ReadonlySet<number>, fineCount: number): boolean {
    if (!this.foreground || !this.coalesce || !visible.size || visible.size >= tiles.length) return false;
    let lanes = fineCount, count = 0;
    for (let i = 0; i < tiles.length; i++) {
      const tile = tiles[i]!, previous = tiles[i - 1];
      if (this.cache.has(frameChunkPath(root, 'wind', tile))) return false;
      const first = visible.has(tile);
      if (first) count++;
      if (previous === undefined || !sameSpan(previous, tile, bytes)) {
        if (++lanes > FOREGROUND_LANES) return false;
        // A single tile can finish too soon to overlap the next round trip.
        if (first && !sameSpan(tile, tiles[i + 1], bytes)) return false;
      } else if (first !== visible.has(previous)) return false;
    }
    return count === visible.size;
  }

  /**
   * Hold, fetch and decode `rawTasks` under `root`. Adjacent tiles coalesce into span requests
   * when the server supports them. Returns every task's decoded chunk once all fills settle.
   * With `allowMissing`, chunks the server does not have (404) are left out of the result
   * while at least one chunk loads: a view at the edge of what a device holds draws the rest.
   * `cost` is a `horizonScan` of `root` taken in the caller's current synchronous pass.
   */
  async fetchChunks(source: string | ChunkSource, expiresAtMs: number, rawTasks: WindChunkTask[], signal: AbortSignal, decode: Decode, allowMissing = false, pack: false | 'rows' | 'stack' | 'stack-spans' = false, cost?: ReturnType<WindDataCache['horizonScan']>, onWindTail?: () => void): Promise<Array<WindChunkTask & { decoded: PackedWindChunk | DataView }>> {
    const { root, cacheRoot = root } = typeof source === 'string' ? { root: source } : source;
    const scan = cost ?? this.cache.horizonScan(cacheRoot);
    const admission = scan(rawTasks, 1);
    if (admission.resource) throw new WindCapacityError(undefined, admission.resource);
    const coalesce = this.coalesce;
    const tasks: Tile[] = [];
    try {
      for (const item of rawTasks) tasks.push({ ...item, decode, entry: this.hold(this.cache.take(frameChunkPath(cacheRoot, item.kind, item.tile), item.bytes, expiresAtMs, this.foreground, true, item.kind)) });
    } catch (error) {
      for (const { entry } of tasks) this.release(entry);
      throw error;
    }
    const batches: Array<typeof tasks> = [];
    for (const item of coalesce ? [...tasks].sort(byTile) : tasks) {
      if (item.entry.used !== null || item.entry.pending) continue;
      const batch = batches.at(-1), first = batch?.[0], last = batch?.at(-1);
      if (coalesce && first && last && first.kind === item.kind && sameSpan(last.tile, item.tile, sourceBytes(item))) batch!.push(item);
      else batches.push([item]);
    }
    const check = (used: WindReadResult, expected: number) => {
      if (typeof used !== 'number') throw new Error('Numeric chunk missing');
      if (used !== expected) throw new Error('Numeric chunk length mismatch');
    };
    const stack = pack === 'stack' || pack === 'stack-spans';
    const lanes: Promise<unknown>[] = Array.from({ length: stack ? 3 : this.foreground ? FOREGROUND_LANES : BACKGROUND_LANES }, () => Promise.resolve());
    let failure: unknown;
    let index = 0;
    const start = (batch: Tile[], spans?: string[] | 'singles', close?: () => void): PendingBytes => {
      const first = batch[0]!, entries = batch.map(item => item.entry), lane = index++ % lanes.length;
      const previous = lanes[lane]!;
      const pending = this.cache.start(entries, async owner => {
        try {
          await waitForWind(previous, owner.controller.signal);
        } catch (error) { owner.controller.signal.throwIfAborted(); failure ??= error; }
        finally { close?.(); }
        owner.controller.signal.throwIfAborted();
        owner.queued = false;
        if (failure !== undefined && entries.every(entry => entry.references <= (this.held.has(entry) ? 1 : 0))) throw failure;
        try {
          let used: WindReadResult = 'retry-single';
          const expected = entries.reduce((sum, entry) => sum + entry.capacity, 0);
          if (Array.isArray(spans) && spans.length > 1) {
            owner.mixed = batch.some(item => item.kind !== first.kind || item.decode !== first.decode);
            used = await this.read(framePackPath(root, spans), 'application/octet-stream', entries, owner);
            // A server may support spans but not packs. Every reader re-plans its own rows on the normal lanes.
            if (used === 'unsupported-span' || used === 'retry-single') return 'retry-single';
          } else if (spans !== 'singles' && batch.length > 1 && !this.cache.spansUnsupported) {
            used = await this.read(frameChunkPath(root, first.kind, first.tile, batch.at(-1)!.tile), 'application/octet-stream', entries, owner, first.kind === 'wind' ? onWindTail : undefined);
            if (used === 'unsupported-span') this.cache.recordSpanResult(false);
            else if (used !== 'retry-single') this.cache.recordSpanResult(true);
          }
          if (used === 'unsupported-span' || used === 'retry-single') {
            if (batch.length > 1 && first.kind === 'fine') {
              (owner.split ??= new AbortController()).abort();
              if (entries.every(entry => [...entry.owners].every(reader => reader.cache !== this.cache))) owner.controller.abort();
            }
            for (const item of batch) {
              const single = await this.read(frameChunkPath(root, item.kind, item.tile), 'application/octet-stream', [item.entry], owner, item.kind === 'wind' ? onWindTail : undefined);
              if (single === null && allowMissing) item.entry.missing = true;
              else check(single, item.bytes);
            }
          } else check(used, expected);
          try {
            for (const item of batch) if (!item.entry.missing) item.entry.decoded = item.decode(item.kind, item.entry.bytes);
          } catch (error) {
            if (!owner.mixed) throw error;
            // Decoders rearrange planes in place. Retire every buffer before the readers split.
            for (const entry of entries) { entry.decoded = undefined; this.cache.unallocate(entry); }
            return 'retry-single';
          }
          for (const item of batch) if (!item.entry.missing) item.entry.used = item.bytes;
          return expected;
        } catch (error) { failure ??= error; throw error; }
      });
      pending.queued = index > lanes.length;
      lanes[lane] = pending.promise;
      return pending;
    };
    // Split large height stacks at span boundaries. Balanced packs transfer in parallel on
    // the same three lanes. Keep the smaller reads if the budget cannot also hold the replies.
    const bytesOf = (rows: typeof batches) => rows.reduce((sum, row) => sum + sourceBytes(row[0]!) * row.length, 0);
    const send = (rows: typeof batches): void => {
      if (rows.length <= 1) return rows.forEach(row => start(row));
      if (rows.length <= WIND_PACK_MAX_SPANS && bytesOf(rows) <= WIND_PACK_MAX_BYTES) {
        start(rows.flat(), rows.map(rowSpan));
        return;
      }
      if (!stack) return rows.forEach(row => start(row));
      const middle = Math.floor(rows.length / 2);
      send(rows.slice(0, middle));
      send(rows.slice(middle));
    };
    const reserve = this.budget && !this.foreground ? this.budget.limit - this.budget.backgroundLimit : 0;
    const packs = this.options.packRows;
    if (coalesce && batches.length && (pack === 'stack' || (pack === 'rows' && packs))
      && (!this.budget || scan(rawTasks, 1, bytesOf(batches) + reserve).fits)) {
      // A stack of heights makes its own packs, so the first colours do not wait for it.
      if (packs instanceof FramePacks && !stack) for (const row of batches) packs.send(this, root, row, start);
      else send(batches);
    } else for (const row of batches) start(row);
    const fills = (items: typeof tasks) => new Set(items.flatMap(item => item.entry.pending ? [item.entry.pending] : []));
    const pending = fills(tasks);
    const borrow = async (fill: PendingBytes) => {
      const split = (fill.split ??= new AbortController()).signal;
      try { if (await this.wait(fill, AbortSignal.any([signal, split])) === 'retry-single') return 'retry-single'; }
      catch (error) {
        // Failed spans and their single-tile retries belong to the originating reader.
        signal.throwIfAborted();
        const retry = tasks.filter(item => fill.entries.includes(item.entry));
        for (const item of retry) {
          if (!this.held.has(item.entry)) throw error;
          this.release(item.entry);
          item.entry = this.hold(this.cache.take(item.entry.url, item.bytes, expiresAtMs, this.foreground, true));
        }
        const fresh = retry.filter(item => item.entry.used === null && !item.entry.pending);
        if (fresh.length) start(fresh, 'singles');
        await Promise.all([...fills(retry)].map(item => { pending.add(item); return this.wait(item, signal); }));
        return;
      }
      if (!allowMissing && fill.entries.some(entry => entry.missing && this.held.has(entry))) throw new Error('Numeric chunk missing');
    };
    try {
      const results = await Promise.all([...pending].map(item => item.entries[0]!.cache === this.cache ? this.wait(item, signal) : borrow(item)));
      if (results.includes('retry-single')) {
        signal.throwIfAborted();
        for (const { entry } of tasks) this.release(entry);
        return this.fetchChunks(source, expiresAtMs, rawTasks, signal, decode, allowMissing, stack && 'stack-spans');
      }
    } catch (error) {
      for (const { entry } of tasks) this.release(entry);
      const drained = new Set<PendingBytes>();
      for (;;) {
        const aborted = [...pending].filter(item => item.controller.signal.aborted && !drained.has(item));
        if (!aborted.length) break;
        for (const item of aborted) drained.add(item);
        await Promise.all(aborted.map(item => item.promise.catch(() => {})));
      }
      throw error;
    }
    signal.throwIfAborted();
    const present = tasks.filter(item => !item.entry.missing);
    if (present.length < tasks.length) {
      for (const item of tasks) if (item.entry.missing) this.release(item.entry);
      if (!allowMissing || !present.length) { for (const item of present) this.release(item.entry); throw new Error('Numeric chunk missing'); }
    }
    return present.map(({ kind, tile, bytes, entry }) => {
      entry.decoded ??= decode(kind, entry.bytes);
      entry.used = entry.bytes.length;
      return { kind, tile, bytes, decoded: entry.decoded };
    });
  }

  private async readOnce(url: string, type: string, targets: CachedBytes[], pending: PendingBytes, onTail?: () => void): Promise<WindReadResult> {
    const attemptSignal = pending.controller.signal;
    attemptSignal.throwIfAborted();
    const limit = targets.reduce((sum, item) => sum + item.capacity, 0);
    let foreground: boolean, responseLease: PreparationLease | undefined;
    for (;;) {
      foreground = pendingForeground(pending);
      const required = (pending.responseLease ? 0 : limit) + targets.reduce((sum, item) => sum + (item.bytes.length ? 0 : item.capacity), 0);
      if (!foreground && this.budget && required > this.budget.backgroundLimit) throw new WindCapacityError();
      if (!foreground && this.budget && !this.budget.canReserve(required, 'background')) this.cache.evictUnreferenced();
      if (!foreground && this.budget && !this.budget.canReserve(required, 'background')) {
        const budget = this.budget;
        await new Promise<void>((resolve, reject) => {
          const finish = () => { unsubscribe(); cacheUnsubscribe(); pending.wake.delete(finish); attemptSignal.removeEventListener('abort', abort); resolve(); };
          const abort = () => { unsubscribe(); cacheUnsubscribe(); pending.wake.delete(finish); attemptSignal.removeEventListener('abort', abort); reject(attemptSignal.reason); };
          const unsubscribe = budget.onRelease(finish);
          const cacheUnsubscribe = this.cache.onAvailable(finish);
          pending.wake.add(finish); attemptSignal.addEventListener('abort', abort, { once: true });
          if (attemptSignal.aborted) abort();
        });
        continue;
      }
      const allocated: CachedBytes[] = [];
      try {
        responseLease = pending.responseLease ?? this.cache.reserveResponse(limit, foreground);
        pending.responseLease = undefined;
        if (responseLease && responseLease.bytes !== limit && !responseLease.resize(limit)) throw new WindCapacityError();
        for (const item of targets) if (!item.bytes.length) { this.cache.allocate(item, foreground); allocated.push(item); }
        break;
      } catch (error) {
        for (const item of allocated) this.cache.unallocate(item);
        responseLease?.release();
        // A reader that just made room must not join this failed fill while its rejection settles.
        if (error instanceof WindCapacityError) for (const item of pending.entries) item.expiresAt = 0;
        throw error;
      }
    }
    let handle: ForecastRequestHandle | undefined;
    let releaseTargets = false;
    const revoke = () => {
      for (const item of targets) if (item.used === null && item.pending === pending && item.bytes.length) this.cache.unallocate(item);
    };
    const cancel = () => handle?.cancel(attemptSignal.reason);
    attemptSignal.addEventListener('abort', cancel, { once: true });
    try {
      attemptSignal.throwIfAborted();
      const init: RequestInit = { signal: attemptSignal, redirect: 'error' };
      if (this.options.request) {
        handle = this.options.request({ url, kind: type === 'application/json' ? 'json' : 'wind', priority: foreground ? 'foreground' : 'background', preferBackground: this.preferBackground, maxResponseBytes: limit,
          ...(type === 'application/json' ? {} : { exactResponseBytes: limit }),
          ...(responseLease && this.budget ? { responseLease: { budget: this.budget, lease: responseLease } } : {}), init });
        responseLease = undefined;
        pending.handles.add(handle);
        pending.revoke.set(handle, revoke);
        if (attemptSignal.aborted) cancel();
      }
      const res = await (handle ? handle.response : (this.options.fetchImpl ?? fetch)(url, init));
      if (res.status === 400 && url.includes(`/${FINE_TOP}/`)) {
        await res.body?.cancel();
        throw new UnsupportedProjection();
      }
      if (targets.length > 1 && res.status === 400) { await res.body?.cancel(); return 'unsupported-span'; }
      if (targets.length > 1 && res.status === 404) { await res.body?.cancel(); return 'retry-single'; }
      if (res.status === 409) { await res.body?.cancel(); return 'product-unavailable'; }
      if (res.status === 404) { await res.body?.cancel(); return null; }
      if (res.status === 429 || isTransientStatus(res.status)) {
        // Split a corrupt publication once. Overload and server backoff stay on the shared request.
        if (pending.mixed && res.status === 503 && !res.headers.has('retry-after') && res.headers.get('content-type')?.startsWith('application/problem+json')) {
          const problem = await readProblem(res, attemptSignal, { budget: this.budget, priority: foreground ? 'foreground' : 'background' });
          if (problem.title === 'publication-invalid' || problem.title === 'publication-incomplete') return 'retry-single';
        } else await res.body?.cancel();
        throw new WindTransientError(`Transient numeric response ${res.status}`, retryDelayMs(res.headers.get('retry-after'), 0));
      }
      if (!res.ok || res.headers.get('content-type')?.split(';')[0] !== type) { await res.body?.cancel(); throw new Error('Invalid numeric response'); }
      const declared = res.headers.get('content-length'), identity = (res.headers.get('content-encoding') ?? 'identity') === 'identity';
      if (declared !== null && identity && (!/^\d+$/.test(declared) || Number(declared) > limit)) { await res.body?.cancel(); throw new Error('Numeric response exceeds budget'); }
      if (!res.body) throw new Error('Numeric response is empty');
      const reader = res.body.getReader();
      let cancellation: Promise<void> | undefined;
      const abort = () => { cancellation ??= reader.cancel(attemptSignal.reason).catch(() => {}); };
      attemptSignal.addEventListener('abort', abort, { once: true });
      if (attemptSignal.aborted) abort();
      let used = 0, slot = 0, slotOffset = 0;
      try {
        for (;;) {
          const next = await reader.read(); attemptSignal.throwIfAborted();
          if (next.done) break;
          if (used + next.value.length > limit) throw new Error('Numeric response exceeds budget');
          for (let pos = 0; pos < next.value.length;) {
            const dest = targets[slot]!.bytes, take = Math.min(dest.length - slotOffset, next.value.length - pos);
            dest.set(next.value.subarray(pos, pos + take), slotOffset);
            pos += take; used += take; slotOffset += take;
            if (slotOffset === dest.length) { slot++; slotOffset = 0; }
          }
          if (onTail && used >= limit * WIND_MARGIN_START) { onTail(); onTail = undefined; }
        }
      } finally { attemptSignal.removeEventListener('abort', abort); await (cancellation ?? reader.cancel().catch(() => {})); reader.releaseLock(); }
      if (declared !== null && identity && used !== Number(declared)) throw new Error('Numeric response length mismatch');
      this.cache.clearFailure(url);
      return used;
    } catch (error) {
      releaseTargets = (error === DEMOTED_REQUEST && handle?.started === false) || (error instanceof WindTransientError && error.retryAfterMs > 0);
      throw error;
    } finally {
      attemptSignal.removeEventListener('abort', cancel);
      if (handle) { await handle.settled; pending.handles.delete(handle); pending.revoke.delete(handle); }
      if (releaseTargets) revoke();
      responseLease?.release();
    }
  }
}
