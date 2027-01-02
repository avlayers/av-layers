import { frameChunkPath, framePath, runSuffix } from '@av/contracts/paths';
import { WIND_TOL, WIND_FRAME_LIMIT, type FrameLayout } from '@av/contracts/wind-data';
import type { PackedWindChunk } from '@av/records/wind';
import { lruSet } from './client-lru.ts';
import type { PreparationBudget, PreparationLease } from './client-preparation-budget.ts';
import type { ForecastRequestHandle } from './client-request-scheduler.ts';

export const WIND_NUMERIC_BYTES = 8 * 1024 * 1024;
export const WIND_WINDOW_BYTES = 128 * 1024 * 1024;
export const WIND_WINDOW_ENTRIES = 4096;
export const WIND_FIELD_SLOTS = 8192;
export const WIND_FIELD_SAMPLER_BYTES = WIND_FIELD_SLOTS * 17;
const UNAVAILABLE_BUILD_TTL_MS = 30_000;

/** Typed capacity outcome, separate from validation RangeErrors. */
export class WindCapacityError extends Error {
  readonly code = 'capacity';
  constructor(message = 'Wind cache exceeds byte budget', readonly resource: 'numeric' | 'preparation' = 'preparation') { super(message); this.name = 'WindCapacityError'; }
}

/** Bytes read, `null` for a missing resource; the strings steer span fallback and build availability. */
export type WindReadResult = number | null | 'product-unavailable' | 'unsupported-span' | 'retry-single';

/** A cache entry holder; any foreground owner keeps a shared fill at foreground priority. */
export interface WindOwner { readonly foreground: boolean; readonly cache: WindDataCache }

export interface CachedBytes {
  readonly cache: WindDataCache;
  url: string;
  bytes: Uint8Array;
  capacity: number;
  used: number | null;
  references: number;
  owners: Set<WindOwner>;
  expiresAt: number;
  decoded?: PackedWindChunk | DataView;
  /** This fill found no such chunk (404). */
  missing?: boolean;
  /** A descriptor entry's validated layout. */
  layout?: FrameLayout;
  lease?: PreparationLease;
  pending?: PendingBytes;
}

export interface PendingBytes {
  controller: AbortController;
  promise: Promise<WindReadResult>;
  handles: Set<ForecastRequestHandle>;
  revoke: Map<ForecastRequestHandle, () => void>;
  wake: Set<() => void>;
  /** A predecessor in this lane must finish before this fill can be promoted. */
  queued?: boolean;
  /** Different layers sharing one body can retry their rows independently on invalid data. */
  mixed?: boolean;
  /** Stop borrowing a span before the originating reader retries individual tiles. */
  split?: AbortController;
  entries: CachedBytes[];
  responseLease?: PreparationLease;
}

/** Share immutable buffers and decoded views across viewports within a strict byte limit. */
export class WindDataCache {
  private readonly entries = new Set<CachedBytes>();
  /** `entries` by URL. */
  private readonly byUrl = new Map<string, CachedBytes[]>();
  private readonly unavailableBuilds = new Map<string, number>();
  private readonly layoutMissing = new Set<string>();
  private bytes = 0;
  private rev = 0;
  private spanFailures = 0;
  /** Shared by this server's map samplers. Older APIs reject the native wind projections. */
  fullWindOnly = false;
  /** Cooldown end per failed URL. */
  private readonly failures = new Map<string, { until: number; server: number }>();
  private readonly availability = new Set<() => void>();
  /** Called when a retain count reaches zero; capacity owners may re-plan. */
  onRelease: (() => void) | null = null;

  private finePeer?: () => WindDataCache | undefined;

  constructor(private readonly budgetBytes = WIND_NUMERIC_BYTES, private readonly entryLimit = WIND_WINDOW_ENTRIES, private budget?: PreparationBudget) {
    if (!Number.isSafeInteger(budgetBytes) || budgetBytes < WIND_FRAME_LIMIT || budgetBytes > WIND_WINDOW_BYTES
      || !Number.isSafeInteger(entryLimit) || entryLimit < 1 || entryLimit > WIND_WINDOW_ENTRIES) throw new RangeError('Invalid wind cache budget');
    if (budget) this.registerReclaim(budget);
  }

  /** Pair the map and wind caches only for fine chunks in flight. */
  shareFineWith(peer: WindDataCache, enabled: () => boolean = () => true): void {
    this.finePeer = () => enabled() ? peer : undefined;
    peer.finePeer = () => enabled() ? this : undefined;
  }

  bindBudget(budget: PreparationBudget): void {
    if (this.budget === budget) return;
    if (this.budget || this.entries.size) throw new Error('Wind cache budget must be bound before use');
    this.budget = budget;
    this.registerReclaim(budget);
  }

  private registerReclaim(budget: PreparationBudget): void {
    budget.onReclaim(needed => this.trimIdle(this.bytes - needed));
  }

  /** Oldest idle entries first. Shared budget pressure asks only for bytes, so leave empty slots alone. */
  private trimIdle(maxBytes: number, maxEntries?: number): boolean {
    const fits = () => this.bytes <= maxBytes && (maxEntries === undefined || this.entries.size <= maxEntries);
    if (fits()) return true;
    for (const entry of this.entries) {
      if (entry.references || entry.pending || (maxEntries === undefined && !entry.bytes.length)) continue;
      this.remove(entry);
      if (fits()) return true;
    }
    return false;
  }

  private makeRoom(bytes: number, slots = 0): void {
    if (!this.trimIdle(this.budgetBytes - bytes, this.entryLimit - slots)) throw new WindCapacityError(undefined, 'numeric');
  }

  get allocatedBytes(): number {
    return this.bytes;
  }

  get capacityBytes(): number { return this.budgetBytes; }
  get preparationBudget(): PreparationBudget | undefined { return this.budget; }
  /** Monotonic counter bumped when cached entries are added, removed, or cleared. */
  get revision(): number { return this.rev; }

  onAvailable(listener: () => void): () => void {
    this.availability.add(listener);
    return () => { this.availability.delete(listener); };
  }

  private available(): void { for (const listener of [...this.availability]) listener(); }

  reserveResponse(bytes: number, foreground = true): PreparationLease | undefined {
    return this.reserveBudget('response', bytes, foreground);
  }

  private reserveBudget(category: string, bytes: number, foreground: boolean): PreparationLease | undefined {
    if (!this.budget) return undefined;
    const lease = this.budget.reserve(category, bytes, foreground ? 'foreground' : 'background');
    if (!lease) throw new WindCapacityError();
    return lease;
  }

  /**
   * Scans the cache once for `root`'s run. The returned function gives the bytes `resources` still need
   * for `horizon` frames and the budget they would exceed. Scan again after any await: the snapshot keeps
   * each entry's references and the time of the scan.
   */
  horizonScan(root: string): (resources: readonly { kind: string; tile: number; bytes: number }[], horizon: number, responseBytes?: number) => { remaining: number; fits: boolean; resource: 'numeric' | 'preparation' | null } {
    const split = root.lastIndexOf('/'), prefix = root.slice(0, split + 1), frame = root.slice(split + 1);
    // Per frame id, each URL's first entry per capacity in cache order; `order` ranks frames by their first admitted entry.
    const frames = new Map<string, { paths: string[]; capacities: number[]; bytes: number[]; free: number[]; orders: number[] }>();
    const seen = new Set<string>(), now = Date.now();
    let idle = 0, order = 0;
    for (const entry of this.entries) {
      const free = !entry.references && !entry.pending ? entry.bytes.length : 0;
      idle += free;
      if (!entry.url.startsWith(prefix) || entry.expiresAt <= now || entry.pending?.controller.signal.aborted) continue;
      if (this.byUrl.get(entry.url)!.length > 1) {
        const key = `${entry.capacity} ${entry.url}`;
        if (seen.has(key)) continue;
        seen.add(key);
      }
      const suffix = entry.url.slice(prefix.length), slash = suffix.indexOf('/');
      const id = slash < 0 ? suffix : suffix.slice(0, slash);
      let group = frames.get(id);
      if (!group) frames.set(id, group = { paths: [], capacities: [], bytes: [], free: [], orders: [] });
      group.paths.push(slash < 0 ? '' : suffix.slice(slash)); group.capacities.push(entry.capacity);
      group.bytes.push(entry.bytes.length); group.free.push(free); group.orders.push(order++);
    }
    return (resources, horizon, responseBytes = 0) => {
      const expected = new Map<string, number>([['', WIND_FRAME_LIMIT]]);
      for (const resource of resources) expected.set(frameChunkPath('', resource.kind, resource.tile), resource.bytes);
      const groups: Array<{ current: boolean; first: number; backed: number; free: number }> = [];
      for (const [id, group] of frames) {
        let first = -1, backed = 0, free = 0;
        for (let i = 0; i < group.paths.length; i++) if (expected.get(group.paths[i]!) === group.capacities[i]) {
          if (first < 0) first = group.orders[i]!;
          backed += group.bytes[i]!; free += group.free[i]!;
        }
        if (first >= 0) groups.push({ current: id === frame, first, backed, free });
      }
      groups.sort((a, b) => Number(b.current) - Number(a.current) || a.first - b.first);
      let backed = 0, reclaimable = idle;
      for (const group of groups.slice(0, horizon)) { backed += group.backed; reclaimable -= group.free; }
      const required = horizon * [...expected.values()].reduce((sum, bytes) => sum + bytes, 0) - backed;
      const numericAvailable = this.budgetBytes - this.bytes + reclaimable;
      const sharedAvailable = this.budget ? this.budget.limit - this.budget.used + reclaimable : Infinity;
      const resource = required > numericAvailable ? 'numeric' : required + responseBytes > sharedAvailable ? 'preparation' : null;
      return { remaining: required, fits: resource === null, resource };
    };
  }

  get spansUnsupported(): boolean {
    return this.spanFailures >= 2;
  }

  set spansUnsupported(value: boolean) {
    this.spanFailures = value ? 2 : 0;
  }

  recordSpanResult(supported: boolean): void {
    this.spanFailures = supported ? 0 : Math.min(2, this.spanFailures + 1);
  }

  isBuildUnavailable(buildId: string, now = Date.now()): boolean {
    const until = this.unavailableBuilds.get(buildId);
    if (until === undefined) return false;
    if (until <= now) { this.unavailableBuilds.delete(buildId); return false; }
    return true;
  }

  /** Builds whose frames have no shared layout; their loads read each frame's descriptor. */
  isLayoutMissing(buildId: string): boolean { return this.layoutMissing.has(buildId); }

  markLayoutMissing(buildId: string): void {
    if (this.layoutMissing.size >= 64) this.layoutMissing.clear();
    this.layoutMissing.add(buildId);
  }

  markBuildUnavailable(buildId: string, now = Date.now()): void {
    lruSet(this.unavailableBuilds, buildId, now + UNAVAILABLE_BUILD_TTL_MS, 64);
  }

  failureRemaining(url: string, now = Date.now()): number {
    const until = this.failures.get(url)?.until;
    if (until === undefined) return 0;
    if (until <= now) { this.failures.delete(url); return 0; }
    return until - now;
  }

  recordFailure(url: string, now = Date.now(), retryAfterMs?: number): void {
    const previous = this.failures.get(url);
    const server = Math.max(previous?.server ?? 0, retryAfterMs ? now + retryAfterMs : 0);
    if (!previous && this.failures.size >= 256) this.failures.delete(this.failures.keys().next().value!);
    this.failures.set(url, { until: Math.max(previous?.until ?? 0, server, retryAfterMs ? 0 : now + 30_000), server });
  }

  /** Recovery can lift local backoff while the server's Retry-After stays in force. */
  clearFailure(url: string): void {
    const entry = this.failures.get(url);
    if (entry && entry.server > Date.now()) entry.until = entry.server;
    else this.failures.delete(url);
  }
  clearFailures(): void { for (const url of this.failures.keys()) this.clearFailure(url); }
  /** Lifts cooldowns for one build's `frame` (descriptor and chunks), leaving other frames and builds untouched. */
  clearFailuresFor(buildId: string, frame: string): void {
    const marker = framePath(runSuffix(buildId), frame);
    for (const url of this.failures.keys()) {
      const at = url.indexOf(marker);
      if (at >= 0) {
        const next = url.charCodeAt(at + marker.length);
        if (Number.isNaN(next) || next === 47) this.clearFailure(url);
      }
    }
  }

  get failedResources(): number { return this.failures.size; }

  /** All TOL clips carry the complete surface. Scan once for a layer switch. */
  retainedTops(root: string, now = Date.now()): Map<number, string> {
    const tops = new Map<number, string>(), prefix = `${root}/${WIND_TOL}`;
    for (const { url, used, expiresAt } of this.entries) {
      if (used === null || expiresAt <= now || !url.startsWith(prefix)) continue;
      const slash = url.lastIndexOf('/');
      tops.set(Number(url.slice(slash + 1)), url.slice(root.length + 1, slash));
    }
    return tops;
  }

  has(url: string): boolean { return this.byUrl.has(url); }

  hasReady(url: string, limit: number, now = Date.now()): boolean {
    return !!this.peekReady(url, limit, now);
  }

  /** Returns a ready, unexpired cached entry for `url` without pinning or mutating it. */
  peekReady(url: string, limit: number, now = Date.now()): CachedBytes | undefined {
    return this.byUrl.get(url)?.find(e => e.used !== null && e.expiresAt > now && e.capacity === limit);
  }

  /**
   * Stores `bytes` at `url` when nothing else holds that slot. A full cache or an in-flight read leaves the
   * slot alone. The entry stays after the call, with no owner.
   */
  seedReady(url: string, bytes: Uint8Array, expiresAt: number): boolean {
    if (!bytes.length || this.hasReady(url, bytes.length)) return false;
    let entry: CachedBytes;
    try { entry = this.take(url, bytes.length, expiresAt, false, true); }
    catch { return false; }
    try {
      if (entry.references !== 1 || entry.used !== null || entry.pending) return false;
      if (entry.bytes.length !== bytes.length) this.allocate(entry, false);
      entry.bytes.set(bytes);
      entry.used = bytes.length;
      this.rev++;
      return true;
    } catch { return false; }
    finally { this.release(entry); }
  }

  take(url: string, limit: number, expiresAt: number, foreground = true, lazy = false, kind?: string): CachedBytes {
    const now = Date.now();
    for (const e of this.byUrl.get(url) ?? []) {
      if (e.expiresAt <= now || e.capacity !== limit || e.missing) continue;
      // A cancelled fill still settling gives way to a fresh entry; its own cleanup finds it gone.
      if (e.pending?.controller.signal.aborted) { this.remove(e); break; }
      e.references++; e.expiresAt = Math.min(e.expiresAt, expiresAt);
      this.entries.delete(e); this.entries.add(e);
      return e;
    }
    // Both readers decode fine cells in place. The cache that started the fill keeps its bytes and lease.
    const peer = kind === 'fine' && this.finePeer?.();
    if (peer && peer.budget === this.budget && expiresAt > now) {
      for (const e of peer.byUrl.get(url) ?? []) {
        if (e.capacity === limit && e.expiresAt === expiresAt && !e.missing && e.pending && !e.pending.queued && !e.pending.split?.signal.aborted && !e.pending.controller.signal.aborted) {
          e.references++;
          return e;
        }
      }
    }
    this.makeRoom(lazy ? 0 : limit, 1);
    const entry: CachedBytes = { cache: this, url, bytes: new Uint8Array(0), capacity: limit, used: null, references: 1, owners: new Set(), expiresAt };
    this.entries.add(entry); this.byUrl.set(url, [...this.byUrl.get(url) ?? [], entry]);
    try { if (!lazy) this.allocate(entry, foreground); } catch (error) { this.remove(entry); throw error; }
    return entry;
  }

  allocate(entry: CachedBytes, foreground: boolean): void {
    if (entry.bytes.length === entry.capacity) return;
    const limit = entry.capacity;
    this.makeRoom(limit);
    const lease = this.reserveBudget('wind-numeric', limit, foreground);
    let bytes: Uint8Array;
    try { bytes = new Uint8Array(limit); } catch (error) { lease?.release(); throw error; }
    entry.bytes = bytes; entry.lease = lease; this.bytes += limit;
  }

  unallocate(entry: CachedBytes): void {
    this.bytes -= entry.bytes.length; entry.bytes = new Uint8Array(0);
    entry.lease?.release(); entry.lease = undefined;
  }

  release(entry: CachedBytes): void {
    if (entry.cache !== this) return entry.cache.release(entry);
    if (--entry.references) return;
    if (entry.pending) {
      if (entry.pending.entries.every(item => !item.references)) entry.pending.controller.abort();
    } else if (entry.used === null || entry.expiresAt <= Date.now()) this.remove(entry);
    else this.onRelease?.();
    this.available();
  }

  /** Drop validated entries no owner references and return the freed bytes. */
  evictUnreferenced(): number {
    const before = this.bytes;
    this.trimIdle(0, 0);
    return before - this.bytes;
  }

  clear(): void {
    this.unavailableBuilds.clear();
    this.layoutMissing.clear();
    this.failures.clear();
    this.spanFailures = 0;
    this.fullWindOnly = false;
    this.rev++;
    for (const entry of this.entries) entry.expiresAt = 0;
    this.evictUnreferenced();
  }

  private remove(entry: CachedBytes): void {
    if (!this.entries.delete(entry)) return;
    this.rev++;
    this.bytes -= entry.bytes.length; entry.lease?.release();
    const same = this.byUrl.get(entry.url)!.filter(item => item !== entry);
    if (same.length) this.byUrl.set(entry.url, same); else this.byUrl.delete(entry.url);
  }

  start(entries: CachedBytes[], run: (pending: PendingBytes) => Promise<WindReadResult>, responseLease?: PreparationLease): PendingBytes {
    const pending: PendingBytes = { controller: new AbortController(), handles: new Set(), revoke: new Map(), wake: new Set(), entries, responseLease, promise: undefined! };
    for (const entry of entries) entry.pending = pending;
    pending.promise = Promise.resolve().then(() => run(pending)).finally(() => {
      pending.responseLease?.release(); pending.responseLease = undefined;
      for (const entry of entries) {
        entry.pending = undefined;
        if (!entry.references && (entry.used === null || entry.expiresAt <= Date.now())) { this.remove(entry); this.onRelease?.(); }
        else {
          if (entry.used !== null) this.rev++;
          if (!entry.references) this.onRelease?.();
        }
      }
      this.available();
    });
    return pending;
  }
}
