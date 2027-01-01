/**
 * A cache of requests. Reading an answer starts its request: the first read returns "loading", later reads return the result. A failed
 * request is repeated while the answer is read, with longer and longer pauses. Answers that are not read for a while are removed, and
 * their requests are cancelled.
 */
import { blank, isBlank, LOADING, ready, type Blank, type Reading } from '../reading.ts';
import { waitMs as pause } from '../retry.ts';
import { Limiter } from './limiter.ts';
import { isNoResponse, isUnsent } from './network.ts';

/**
 * Returns a value, or a blank with the reason. `publish` publishes a partial result while the rest is loading. `before` is the partial
 * result of an earlier attempt that failed: the load continues from it, or releases it once it has a better one.
 */
export type Load<T> = (signal: AbortSignal, publish: (value: T) => void, before: T | null) => Promise<T | Blank>;
interface ReadOptions<T> {
  /** Greatest number of cached answers of this kind. Visible ones are always kept. */
  readonly max?: number;
  /** Greatest number of simultaneous requests of this kind. */
  readonly atOnce?: number;
  /** A successful `undefined` means still pending. Recheck after this many ms, only on the next online read. */
  readonly refreshPendingAfter?: number;
  /** Releases the resources of an answer when it is removed. */
  readonly release?: (value: T) => void;
  /**
   * Delay before the request, ms, if an earlier draw has asked for another answer of this kind less than this ago. It is not sent if nobody
   * needs it any more, so scrubbing loads only the first and the last hour.
   */
  readonly wait?: number;
  /** Reads the same data from a newer run, which has another key. */
  readonly repeat?: () => unknown;
}
interface Entry {
  /** The latest version of the request. */
  load: Load<unknown>;
  options: ReadOptions<unknown>;
  readonly controller: AbortController;
  reading: Reading<unknown>;
  /** Time of the last read, ms. */
  lastRead: number;
  /** The running request. */
  running: Promise<void> | null;
  /** Number of failures in a row. */
  failures: number;
  /** Time of the next retry or refresh, ms. Infinity for a final answer. */
  retryAt: number;
}
const unread = (): Omit<Entry, 'load' | 'options'> => ({
  lastRead: -Infinity,
  controller: new AbortController(),
  reading: LOADING,
  running: null,
  failures: 0,
  retryAt: Infinity
});
const isDue = (held: Entry | undefined, now: number, online: () => boolean): boolean =>
  !held || (now >= held.retryAt && (held.failures > 0 || online()));
/** Pending data can have a usable fallback, so leave prefetch and the failure timer alone. */
const refreshAt = (value: unknown, options: ReadOptions<unknown>, clock: () => number): number =>
  value === undefined && options.refreshPendingAfter ? clock() + options.refreshPendingAfter : Infinity;

interface Kind {
  /** Ordered by the last read. */
  readonly entries: Map<string, Entry>;
  readonly max: number;
  readonly limiter: Limiter | null;
  /** The last draw with new requests that can wait: its time, ms, and whether it came soon after the one before. */
  lastAsked: { readonly at: number; readonly isSoon: boolean };
}

/** Delay before a request while the time is dragged, for `wait`, ms. */
export const DELAY_MS = 90;
const MAX = 40;
/** Pauses before a failed request is repeated, ms. */
const PAUSES = [2000, 5000, 15_000, 30_000, 60_000] as const;
/** Retry interval for async post-publish artifacts (`preparing`), ms. */
const PREPARING_RETRY_MS = 30_000;
/** Pause before a request for which the client had no room, ms. */
const FULL_MS = 200;

/** A programming error, as opposed to a failed request. */
const isProgrammingError = (error: unknown): boolean =>
  !isNoResponse(error) && [TypeError, RangeError, ReferenceError].some(kind => error instanceof kind);
/** Tries until the client has room, so a request that has not been sent does not count as failed. */
async function onceSent<T>(signal: AbortSignal, load: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await load();
    } catch (error) {
      if (signal.aborted || !isUnsent(error)) throw error;
      await pause(FULL_MS, signal);
    }
  }
}

export class RequestCache {
  readonly #kinds = new Map<string, Kind>();
  readonly #listeners = new Set<() => void>();
  readonly #isOnline: () => boolean;
  readonly #clock: () => number;
  #disposed = false;
  #notifyTimer: ReturnType<typeof setTimeout> | undefined;
  /** Start of the current series of reads. All of them have this time, however long it takes. Null between two of them. */
  #seriesStart: number | null = null;
  /** Its number. */
  #series = 0;
  /** Start of the last draw, and of the last one that has ended, ms. */
  #drawnAt = 0;
  #completeAt = 0;
  #after: (() => void)[] | undefined;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** The requests of a running `prefetch`, and all answers that must stay until it ends. */
  #prefetched: Set<Entry> | null = null;
  /** Non-null during `peek`: the online state used when an entry is absent, without starting requests. */
  #peeking: boolean | null = null;
  readonly #pinned = new Set<Entry>();
  /** `clock` counts ms and never goes back, also if the clock of the device is changed. */
  constructor(isOnline = (): boolean => true, clock = (): number => performance.now()) {
    this.#isOnline = isOnline;
    this.#clock = clock;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  /** Calls the listeners once for all answers of a task. A longer pause could miss the next frame, which takes long on a busy phone. */
  notify(): void {
    if (this.#disposed || this.#notifyTimer) return;
    this.#notifyTimer = setTimeout(() => {
      this.#notifyTimer = undefined;
      for (const listener of this.#listeners) listener();
    });
  }

  /**
   * Caches what is put together from answers, for as long as they cannot change: while one task reads. A draw asks for the week of a place
   * hundreds of times.
   */
  createTaskCache<T>(): (key: string, make: () => T) => T {
    const made = new Map<string, T>();
    let madeIn = NaN;
    return (key, make) => {
      /* `prefetch` reads other runs in the same task */
      if (this.#prefetched) return make();
      this.#readTime();
      if (this.#series !== madeIn) made.clear();
      madeIn = this.#series;
      const known = made.get(key);
      if (known !== undefined) return known;
      const value = make();
      made.set(key, value);
      return value;
    };
  }

  /** Starts a draw of the whole screen. Reads of single parts, timers and calculations between two draws do not count as one. */
  beginDraw(): void {
    this.#after = [];
    this.#seriesStart = null;
    this.#drawnAt = this.#readTime();
  }
  /** Peeks and prefetches do not mark answers visible. */
  get isVisible(): boolean {
    return !this.#prefetched && this.#peeking === null;
  }
  /** Whether an answer that the screen read in its last draw still loads. Offline areas download after it. */
  isLoadingVisible(): boolean {
    return this.#allEntries().some(entry => entry.running !== null && entry.lastRead >= this.#completeAt);
  }
  /** A visible read needs space. Wait for all other parts of this draw before evicting hidden answers. */
  afterDraw(check: () => void): void {
    this.#after?.push(check);
  }
  /** Ends it, once everything on the screen has been read. What it has not read is no longer needed. */
  endDraw(): void {
    this.#completeAt = this.#drawnAt;
    for (const { entries, max } of this.#kinds.values())
      for (const [key, entry] of [...entries])
        if (!this.#isNeeded(entry) && (entry.running || entries.size > max)) this.#remove(entries, key);
    this.#after?.forEach(check => check());
    this.#after = undefined;
  }
  read<T>(name: string, key: string, load: Load<T>, options: ReadOptions<T> = {}): Reading<T> {
    if (this.#peeking !== null) return this.known<T>(name, key) ?? (this.#peeking ? LOADING : blank('offline'));
    const now = this.#readTime();
    let kind = this.#kinds.get(name);
    if (!kind) {
      kind = {
        entries: new Map<string, Entry>(),
        max: options.max ?? MAX,
        limiter: options.atOnce ? new Limiter(options.atOnce) : null,
        lastAsked: { at: -Infinity, isSoon: false }
      };
      this.#kinds.set(name, kind);
    }
    const { entries } = kind;
    const held = entries.get(key);
    /* all launches of a wide view read the same runs in one draw */
    if (held?.lastRead === now && !held.failures && !this.#prefetched) return held.reading as Reading<T>;
    /* the reads of `prefetch` do not count, because its answers are not visible */
    const entry: Entry = Object.assign(held ?? unread(), {
      load: load as Load<unknown>,
      options: options as ReadOptions<unknown>
    });
    if (!this.#prefetched) entry.lastRead = now;
    entries.delete(key);
    entries.set(key, entry);
    this.#prefetched?.add(entry);
    if (!entry.running && !this.#disposed && isDue(held, now, this.#isOnline)) {
      if (!entry.failures && entry.reading.state === 'ready') entry.reading = ready(entry.reading.value, LOADING);
      entry.running = this.#load(kind, key, entry).finally(() => {
        entry.running = null;
      });
    }
    return entry.reading as Reading<T>;
  }

  /** The latest answer whose key starts with this text, to show until the exact one has loaded. */
  latestLike<T>(name: string, start: string): { readonly value: T } | null {
    const found = this.held<T>(name).findLast(([key]) => key.startsWith(start));
    return found ? { value: found[1] } : null;
  }
  /** Runs `read` without starting, retrying, or recording any requests. Uncached entries return loading (or offline). */
  peek<T>(read: () => T, isOnline = this.#isOnline()): T {
    const prev = this.#peeking;
    this.#peeking = isOnline;
    try {
      return read();
    } finally {
      this.#peeking = prev;
    }
  }
  /** Cached reading without starting a request, or null if this key has never been read. */
  known<T>(name: string, key: string): Reading<T> | null {
    const held = this.#entriesOf(name).get(key);
    if (!held) return null;
    const { reading } = held;
    if (this.#peeking) {
      if (reading.state === 'blank' && reading.why === 'offline') return LOADING;
      if (reading.state === 'ready' && reading.rest?.state === 'blank' && reading.rest.why === 'offline')
        return ready(reading.value as T, LOADING);
    }
    return reading as Reading<T>;
  }
  /** Answers of a kind, optionally restricted to hidden, unpinned entries. Oldest first. */
  held<T>(name: string, hidden = false): readonly (readonly [key: string, value: T])[] {
    return [...this.#entriesOf(name)].flatMap(([key, entry]) =>
      entry.reading.state === 'ready' && (!hidden || !this.#isNeeded(entry))
        ? [[key, entry.reading.value as T] as const]
        : []
    );
  }
  /** Replaces an answer by a newer one. */
  replace(name: string, key: string, value: unknown): void {
    const entry = this.#entriesOf(name).get(key);
    if (entry?.reading.state !== 'ready') return;
    entry.reading = ready(value);
    this.notify();
  }
  /** Removes an answer, so that the next read requests it again. */
  forget(name: string, key: string): void {
    const entries = this.#entriesOf(name);
    if (!entries.has(key)) return;
    this.#remove(entries, key);
    this.notify();
  }
  /** Makes room: removes the answers of some kinds that nobody needs, or if all are needed, those that the running draw has not read yet. */
  clearHidden(names: readonly string[]): void {
    const groups = names.map(name => this.#entriesOf(name));
    const hidden = groups.some(entries => [...entries.values()].some(entry => !this.#isNeeded(entry)));
    const since = hidden ? this.#completeAt : this.#drawnAt;
    for (const entries of groups)
      for (const [key, entry] of entries) if (!this.#isNeeded(entry, since)) this.#remove(entries, key);
  }
  /** Repeats all failed requests at their next read. */
  retry(): void {
    for (const entry of this.#allEntries()) {
      if (!entry.failures) continue;
      entry.retryAt = 0;
      entry.reading = entry.reading.state === 'ready' ? ready(entry.reading.value, LOADING) : LOADING;
    }
    this.notify();
  }
  /**
   * Repeats all visible requests after `under` has changed the state, and waits for the answers. True if each is as good as the visible
   * one. This loads a newer run before it is used. Requests that stay the same, such as the ground, do not count.
   */
  async prefetch(under: (read: () => void) => void): Promise<boolean> {
    try {
      for (;;) {
        if (this.#disposed) return false;
        const { complete, running } = this.#prefetchPass(under);
        if (!running.size) return complete;
        await Promise.all(running);
      }
    } finally {
      this.#pinned.clear();
    }
  }

  #prefetchPass(under: (read: () => void) => void) {
    /* One repeat can read a whole group. Snapshot it before any read replaces the options. */
    const required = new Map<() => unknown, boolean>();
    for (const entry of this.#allEntries()) {
      const { repeat } = entry.options;
      if (!repeat || entry.lastRead < this.#completeAt) continue;
      this.#pinned.add(entry);
      required.set(repeat, !entry.failures || required.get(repeat) === true);
    }
    const running = new Set<Promise<void>>();
    let complete = true;
    for (const [repeat, wasAvailable] of required) {
      const entries = new Set<Entry>();
      this.#prefetched = entries;
      try {
        under(repeat);
      } finally {
        this.#prefetched = null;
      }
      for (const entry of entries) {
        this.#pinned.add(entry);
        if (entry.running) running.add(entry.running);
        if (wasAvailable && entry.failures && entry.lastRead < this.#completeAt) complete = false;
      }
    }
    return { complete, running };
  }

  /** Ends all requests and releases held resources. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    clearTimeout(this.#notifyTimer);
    this.#notifyTimer = undefined;
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    this.#listeners.clear();
    for (const { controller, reading, options } of this.#allEntries()) {
      controller.abort();
      if (reading.state === 'ready') options.release?.(reading.value);
    }
    this.#kinds.clear();
  }

  #allEntries(): readonly Entry[] {
    return [...this.#kinds.values()].flatMap(({ entries }) => [...entries.values()]);
  }
  #readTime(): number {
    if (this.#seriesStart === null) {
      this.#series++;
      this.#seriesStart = this.#clock();
      queueMicrotask(() => {
        this.#seriesStart = null;
      });
    }
    return this.#seriesStart;
  }
  #entriesOf(name: string): Kind['entries'] {
    return this.#kinds.get(name)?.entries ?? new Map<string, Entry>();
  }
  #isNeeded(entry: Entry, since = this.#completeAt): boolean {
    return this.#pinned.has(entry) || entry.lastRead >= since;
  }
  #remove(entries: Kind['entries'], key: string): void {
    const { controller, reading, options } = entries.get(key)!;
    entries.delete(key);
    controller.abort();
    if (reading.state === 'ready') options.release?.(reading.value);
  }

  async #load(kind: Kind, key: string, entry: Entry): Promise<void> {
    const { signal } = entry.controller;
    const { options } = entry;
    let releaseSlot: (() => void) | undefined;
    try {
      const wait = options.wait ?? 0;
      const at = wait ? this.#readTime() : 0;
      if (wait && at !== kind.lastAsked.at) kind.lastAsked = { at, isSoon: at - kind.lastAsked.at < wait };
      if (wait && kind.lastAsked.isSoon) {
        await pause(wait, signal);
        if (!this.#isNeeded(entry)) {
          this.#remove(kind.entries, key);
          return;
        }
      }
      const apply = (reading: Reading<unknown>): void => {
        if (signal.aborted) {
          if (reading.state === 'ready') options.release?.(reading.value);
          return;
        }
        entry.reading = reading;
        this.notify();
      };
      releaseSlot = await kind.limiter?.take(signal, () => entry.lastRead);
      const value = await onceSent(signal, () => {
        const before = entry.reading.state === 'ready' ? entry.reading.value : null;
        return entry.load(signal, part => apply(ready(part, LOADING)), before);
      });
      if (isBlank(value) && (value.why === 'failed' || value.why === 'offline')) this.#fail(entry, value);
      else {
        entry.failures = 0;
        entry.retryAt = refreshAt(value, options, this.#clock);
        apply(isBlank(value) ? value : ready(value));
      }
    } catch (error) {
      if (signal.aborted) return;
      if (isProgrammingError(error)) console.error(error);
      this.#fail(entry, blank(isNoResponse(error) && !this.#isOnline() ? 'offline' : 'failed'));
    } finally {
      releaseSlot?.();
    }
  }
  /** Keeps a partial result. The rest is requested again after a pause. */
  #fail(entry: Entry, problem: Blank): void {
    if (entry.controller.signal.aborted) return;
    /* A failed refresh leaves the pending answer usable, including its offline fallback. */
    const { refreshPendingAfter } = entry.options;
    if (refreshPendingAfter && entry.reading.state === 'ready' && entry.reading.value === undefined) {
      entry.retryAt = this.#clock() + refreshPendingAfter;
      entry.reading = ready(undefined);
      this.notify();
      return;
    }
    const waitMs = problem.preparing ? PREPARING_RETRY_MS : PAUSES[Math.min(entry.failures, PAUSES.length - 1)]!;
    entry.retryAt = this.#clock() + waitMs;
    entry.failures++;
    entry.reading = entry.reading.state === 'ready' ? ready(entry.reading.value, problem) : problem;
    this.notify();
    this.#scheduleRetry();
  }
  /** Calls the listeners when a request can be repeated. The draw then reads its answer, which starts the request. */
  #scheduleRetry(): void {
    clearTimeout(this.#retryTimer);
    if (this.#disposed) return;
    const now = this.#clock();
    const due = this.#allEntries().flatMap(({ failures, retryAt }) => (failures && retryAt > now ? [retryAt] : []));
    if (!due.length) return;
    this.#retryTimer = setTimeout(
      () => {
        this.notify();
        this.#scheduleRetry();
      },
      Math.min(...due) - now
    );
  }
}
