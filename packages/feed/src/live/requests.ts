/**
 * A cache of requests. Reading an answer starts its request: the first read returns "loading", later reads return the result. A failed
 * request is repeated while the answer is read, with longer and longer pauses. Answers that are not read for a while are removed, and
 * their requests are cancelled.
 */
import { blank, isBlank, LOADING, ready, type Blank, type Reading } from '../reading.ts';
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
  /** Number of failures in a row, and the time of the next attempt, ms. */
  failures: number;
  retryAt: number;
}
const unread = (): Omit<Entry, 'load' | 'options' | 'lastRead'> => ({
  controller: new AbortController(),
  reading: LOADING,
  running: null,
  failures: 0,
  retryAt: 0
});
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
const pause = (ms: number): Promise<void> =>
  new Promise(done => {
    setTimeout(done, ms);
  });
/** Tries until the client has room, so a request that has not been sent does not count as failed. */
async function onceSent<T>(signal: AbortSignal, load: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await load();
    } catch (error) {
      if (signal.aborted || !isUnsent(error)) throw error;
      await pause(FULL_MS);
      signal.throwIfAborted();
    }
  }
}

export class RequestCache {
  private readonly kinds = new Map<string, Kind>();
  private readonly listeners = new Set<() => void>();
  private readonly isOnline: () => boolean;
  private readonly clock: () => number;
  private isNotifying = false;
  /** Start of the current series of reads. All of them have this time, however long it takes. Null between two of them. */
  private seriesStart: number | null = null;
  /** Its number. */
  private series = 0;
  /** Start of the last draw, and of the last one that has ended, ms. */
  private drawnAt = 0;
  private completeAt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** The requests of a running `prefetch`, and all answers that must stay until it ends. */
  private prefetched: Set<Entry> | null = null;
  /** Non-null during `peek`: the online state used when an entry is absent, without starting requests. */
  private peeking: boolean | null = null;
  private readonly pinned = new Set<Entry>();
  /** `clock` counts ms and never goes back, also if the clock of the device is changed. */
  constructor(isOnline = (): boolean => true, clock = (): number => performance.now()) {
    this.isOnline = isOnline;
    this.clock = clock;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  /** Calls the listeners once for all answers of a task. A longer pause could miss the next frame, which takes long on a busy phone. */
  notify(): void {
    if (this.isNotifying) return;
    this.isNotifying = true;
    setTimeout(() => {
      this.isNotifying = false;
      for (const listener of this.listeners) listener();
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
      if (this.prefetched) return make();
      this.readTime();
      if (this.series !== madeIn) made.clear();
      madeIn = this.series;
      const known = made.get(key);
      if (known !== undefined) return known;
      const value = make();
      made.set(key, value);
      return value;
    };
  }

  /** Starts a draw of the whole screen. Reads of single parts, timers and calculations between two draws do not count as one. */
  beginDraw(): void {
    this.seriesStart = null;
    this.drawnAt = this.readTime();
  }
  /** Ends it, once everything on the screen has been read. What it has not read is no longer needed. */
  endDraw(): void {
    this.completeAt = this.drawnAt;
    for (const kind of this.kinds.values()) this.trim(kind);
  }
  read<T>(name: string, key: string, load: Load<T>, options: ReadOptions<T> = {}): Reading<T> {
    if (this.peeking !== null) return this.peeked<T>(name, key);
    const now = this.readTime();
    const kind = this.kindOf(name, options);
    const { entries } = kind;
    const held = entries.get(key);
    /* all launches of a wide view read the same runs in one draw */
    if (held?.lastRead === now && !held.failures && !this.prefetched) return held.reading as Reading<T>;
    /* the reads of `prefetch` do not count, because its answers are not visible */
    const lastRead = this.prefetched ? (held?.lastRead ?? -Infinity) : now;
    const last = { load: load as Load<unknown>, options: options as ReadOptions<unknown>, lastRead };
    const entry: Entry = Object.assign(held ?? unread(), last);
    entries.delete(key);
    entries.set(key, entry);
    this.prefetched?.add(entry);
    const isDue = !held || (entry.failures > 0 && now >= entry.retryAt);
    if (isDue && !entry.running) this.start(kind, key, entry);
    return entry.reading as Reading<T>;
  }

  /** The latest answer whose key starts with this text, to show until the exact one has loaded. */
  latestLike<T>(name: string, start: string): { readonly value: T } | null {
    const found = this.held<T>(name).findLast(([key]) => key.startsWith(start));
    return found ? { value: found[1] } : null;
  }
  /** Runs `read` without starting, retrying, or recording any requests. Uncached entries return loading (or offline). */
  peek<T>(read: () => T, isOnline = this.isOnline()): T {
    const prev = this.peeking;
    this.peeking = isOnline;
    try {
      return read();
    } finally {
      this.peeking = prev;
    }
  }
  /** Keys and answers of a kind. */
  held<T>(name: string): readonly (readonly [key: string, value: T])[] {
    return [...this.entriesOf(name)].flatMap(([key, { reading }]) =>
      reading.state === 'ready' ? [[key, reading.value as T] as const] : []
    );
  }
  /** Replaces an answer by a newer one. */
  replace(name: string, key: string, value: unknown): void {
    const entry = this.entriesOf(name).get(key);
    if (entry?.reading.state !== 'ready') return;
    entry.reading = ready(value);
    this.notify();
  }
  /** Removes an answer, so that the next read requests it again. */
  forget(name: string, key: string): void {
    const entries = this.entriesOf(name);
    if (!entries.has(key)) return;
    this.remove(entries, key);
    this.notify();
  }
  /** Makes room: removes the answers of some kinds that nobody needs, or if all are needed, those that the running draw has not read yet. */
  clearHidden(names: readonly string[]): void {
    const all = names.flatMap(name => {
      const entries = this.entriesOf(name);
      return [...entries].map(([key, entry]) => ({ entries, key, entry }));
    });
    const hidden = all.filter(({ entry }) => !this.isNeeded(entry));
    const later = all.filter(({ entry }) => !this.pinned.has(entry) && entry.lastRead < this.drawnAt);
    for (const { entries, key } of hidden.length ? hidden : later) this.remove(entries, key);
  }
  /** Repeats all failed requests at their next read. */
  retry(): void {
    for (const entry of this.allEntries()) {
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
        const repeated = this.visibleEntries().map(({ failures, options }) => ({
          hasFailed: failures > 0,
          entries: this.recordReads(() => under(options.repeat!))
        }));
        const running = repeated.flatMap(({ entries }) => entries).flatMap(({ running: load }) => load ?? []);
        if (!running.length)
          return repeated.every(
            ({ hasFailed, entries }) => hasFailed || entries.every(entry => !entry.failures || this.isRead(entry))
          );
        await Promise.all(running);
      }
    } finally {
      this.pinned.clear();
    }
  }

  /** Ends all requests. */
  dispose(): void {
    clearTimeout(this.retryTimer);
    for (const { controller } of this.allEntries()) controller.abort();
  }

  private peeked<T>(name: string, key: string): Reading<T> {
    const held = this.entriesOf(name).get(key);
    if (!held) return (this.peeking ? LOADING : blank('offline')) as Reading<T>;
    const { reading } = held;
    if (this.peeking) {
      if (reading.state === 'blank' && reading.why === 'offline') return LOADING;
      if (reading.state === 'ready' && reading.rest?.state === 'blank' && reading.rest.why === 'offline')
        return ready(reading.value as T, LOADING);
    }
    return reading as Reading<T>;
  }
  private allEntries(): readonly Entry[] {
    return [...this.kinds.values()].flatMap(({ entries }) => [...entries.values()]);
  }
  private readTime(): number {
    if (this.seriesStart === null) {
      this.series++;
      this.seriesStart = this.clock();
      queueMicrotask(() => {
        this.seriesStart = null;
      });
    }
    return this.seriesStart;
  }
  /** The visible requests that can be repeated. Their answers stay until `prefetch` ends. */
  private visibleEntries(): readonly Entry[] {
    const shown = this.allEntries().filter(entry => entry.options.repeat && this.isRead(entry));
    for (const entry of shown) this.pinned.add(entry);
    return shown;
  }
  /** The requests that a function reads. Their answers stay until `prefetch` ends. */
  private recordReads(read: () => void): readonly Entry[] {
    const entries = new Set<Entry>();
    this.prefetched = entries;
    try {
      read();
    } finally {
      this.prefetched = null;
    }
    for (const entry of entries) this.pinned.add(entry);
    return [...entries];
  }
  private entriesOf(name: string): Kind['entries'] {
    return this.kinds.get(name)?.entries ?? new Map<string, Entry>();
  }
  private kindOf(name: string, { max = MAX, atOnce }: Pick<ReadOptions<never>, 'max' | 'atOnce'>): Kind {
    const held = this.kinds.get(name);
    if (held) return held;
    const kind = {
      ...{ entries: new Map<string, Entry>(), max, limiter: atOnce ? new Limiter(atOnce) : null },
      lastAsked: { at: -Infinity, isSoon: false }
    };
    this.kinds.set(name, kind);
    return kind;
  }
  /** The last complete draw has read it, or something has since. */
  private isRead({ lastRead }: Entry): boolean {
    return lastRead >= this.completeAt;
  }
  private isNeeded(entry: Entry): boolean {
    return this.pinned.has(entry) || this.isRead(entry);
  }
  /** Cancels the requests that nobody needs, so that they do not slow down the others, and removes the oldest answers. */
  private trim({ entries, max }: Kind): void {
    for (const [key, entry] of [...entries])
      if (!this.isNeeded(entry) && (entry.running || entries.size > max)) this.remove(entries, key);
  }
  private remove(entries: Kind['entries'], key: string): void {
    const { controller, reading, options } = entries.get(key)!;
    entries.delete(key);
    controller.abort();
    if (reading.state === 'ready') options.release?.(reading.value);
  }

  private start(kind: Kind, key: string, entry: Entry): void {
    entry.running = this.load(kind, key, entry).finally(() => {
      entry.running = null;
    });
  }
  /** Whether requests that can wait do so in the running draw. */
  private isScrubbed(kind: Kind, wait: number): boolean {
    const at = this.readTime();
    if (at !== kind.lastAsked.at) kind.lastAsked = { at, isSoon: at - kind.lastAsked.at < wait };
    return kind.lastAsked.isSoon;
  }
  private async load(kind: Kind, key: string, entry: Entry): Promise<void> {
    const { signal } = entry.controller;
    const { options } = entry;
    let releaseSlot: (() => void) | undefined;
    try {
      if (options.wait && this.isScrubbed(kind, options.wait)) {
        await pause(options.wait);
        if (signal.aborted) return;
        if (!this.isNeeded(entry)) {
          this.remove(kind.entries, key);
          return;
        }
      }
      releaseSlot = await kind.limiter?.take(signal, () => entry.lastRead);
      const value = await onceSent(signal, () => {
        const before = entry.reading.state === 'ready' ? entry.reading.value : null;
        return entry.load(signal, part => this.update(entry, ready(part, LOADING)), before);
      });
      if (isBlank(value) && (value.why === 'failed' || value.why === 'offline')) this.fail(entry, value);
      else {
        entry.failures = 0;
        this.update(entry, isBlank(value) ? value : ready(value));
      }
    } catch (error) {
      if (signal.aborted) return;
      if (isProgrammingError(error)) console.error(error);
      this.fail(entry, blank(isNoResponse(error) && !this.isOnline() ? 'offline' : 'failed'));
    } finally {
      releaseSlot?.();
    }
  }
  /** A late answer is released at once. */
  private update(entry: Entry, reading: Reading<unknown>): void {
    if (entry.controller.signal.aborted) {
      if (reading.state === 'ready') entry.options.release?.(reading.value);
      return;
    }
    entry.reading = reading;
    this.notify();
  }
  /** Keeps a partial result. The rest is requested again after a pause. */
  private fail(entry: Entry, problem: Blank): void {
    if (entry.controller.signal.aborted) return;
    const waitMs = problem.preparing ? PREPARING_RETRY_MS : PAUSES[Math.min(entry.failures, PAUSES.length - 1)]!;
    entry.retryAt = this.clock() + waitMs;
    entry.failures++;
    entry.reading = entry.reading.state === 'ready' ? ready(entry.reading.value, problem) : problem;
    this.notify();
    this.scheduleRetry();
  }
  /** Calls the listeners when a request can be repeated. The draw then reads its answer, which starts the request. */
  private scheduleRetry(): void {
    clearTimeout(this.retryTimer);
    const now = this.clock();
    const due = this.allEntries().flatMap(({ failures, retryAt }) => (failures && retryAt > now ? [retryAt] : []));
    if (!due.length) return;
    this.retryTimer = setTimeout(
      () => {
        this.notify();
        this.scheduleRetry();
      },
      Math.min(...due) - now
    );
  }
}
