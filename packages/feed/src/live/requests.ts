/**
 * A cache of requests. Reading an answer starts its request: the first read returns "loading", later reads return the result. A failed
 * request is repeated while the answer is read, with longer and longer pauses. Answers that are not read for a while are removed, and
 * their requests are cancelled.
 */
import { blank, isBlank, LOADING, ready, type Blank, type Reading } from '../reading.ts';
import { Limiter } from './limiter.ts';
import { isNoResponse } from './network.ts';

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
  /** Delay before the request, and what it is for. A newer request for the same replaces a waiting one, so scrubbing loads only the last hour. */
  readonly wait?: { readonly ms: number; readonly for: string };
  /** Reads the same data from a newer run, which has another key. */
  readonly repeat?: () => unknown;
}
interface Entry {
  /** Number of the entry, in the order of the first reads. */
  readonly made: number;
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
const unread = (made: number): Omit<Entry, 'load' | 'options' | 'lastRead'> => ({
  made,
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
}

/** Delay before a request while the time is dragged, for `wait`, ms. */
export const DELAY_MS = 90;
/** A waiting request this much older than the newest one for the same was skipped, ms. */
const SKIPPED_MS = 60;
const MAX = 40;
/** The map is drawn after the page, within this time also on a slow phone, ms. */
const DRAWN_MS = 1500;
/** Pause before answers without a reader are removed, ms. */
const TRIM_MS = 250;
/** Pauses before a failed request is repeated, ms. */
const PAUSES = [2000, 5000, 15_000, 30_000, 60_000] as const;
/** Pause before a request for which the client had no room, ms. */
const FULL_MS = 200;

/** A programming error, as opposed to a failed request. */
const isProgrammingError = (error: unknown): boolean =>
  !isNoResponse(error) && [TypeError, RangeError, ReferenceError].some(kind => error instanceof kind);
const pause = (ms: number): Promise<void> =>
  new Promise(done => {
    setTimeout(done, ms);
  });
/** The client refuses requests beyond its queue. A wide view of a fine model and a list need more than it takes at once. */
const isQueueFull = (error: unknown): boolean =>
  error instanceof Error && (/queue is full/.test(error.message) || isQueueFull(error.cause));
/** Tries until the queue has room, so a request that has not been sent does not count as failed. */
async function onceSent<T>(signal: AbortSignal, load: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await load();
    } catch (error) {
      if (signal.aborted || !isQueueFull(error)) throw error;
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
  private made = 0;
  /** Start of the current series of reads. All of them have this time, however long it takes. Null between two of them. */
  private seriesStart: number | null = null;
  /** Start of the last draw of the whole page, and of the one before it, ms. */
  private drawnAt = 0;
  private drawnBefore = 0;
  private trimTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** The requests of a running `prefetch`, and all answers that must stay until it ends. */
  private prefetched: Set<Entry> | null = null;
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

  /** Starts a draw of the whole page. Reads of single parts, timers and calculations between two draws do not make the others invisible. */
  beginDraw(): void {
    this.seriesStart = null;
    this.drawnBefore = this.drawnAt;
    this.drawnAt = this.readTime();
  }
  read<T>(name: string, key: string, load: Load<T>, options: ReadOptions<T> = {}): Reading<T> {
    const now = this.readTime();
    const kind = this.kindOf(name, options);
    const { entries } = kind;
    const held = entries.get(key);
    if (!held) this.trimLater();
    /* the reads of `prefetch` do not count, because its answers are not visible */
    const lastRead = this.prefetched ? (held?.lastRead ?? -Infinity) : now;
    const last = { load: load as Load<unknown>, options: options as ReadOptions<unknown>, lastRead };
    const entry: Entry = Object.assign(held ?? unread(++this.made), last);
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
  /** Removes all answers of some kinds that the last draw has not read. Returns whether there were any. */
  clearHidden(names: readonly string[]): boolean {
    let isAny = false;
    for (const name of names) {
      const entries = this.entriesOf(name);
      for (const [key, entry] of [...entries]) {
        if (this.pinned.has(entry) || entry.lastRead >= this.drawnAt) continue;
        this.remove(entries, key);
        isAny = true;
      }
    }
    return isAny;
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
            ({ hasFailed, entries }) => hasFailed || entries.every(entry => !entry.failures || this.isVisible(entry))
          );
        await Promise.all(running);
      }
    } finally {
      this.pinned.clear();
    }
  }

  private allEntries(): readonly Entry[] {
    return [...this.kinds.values()].flatMap(({ entries }) => [...entries.values()]);
  }
  private readTime(): number {
    if (this.seriesStart === null) {
      this.seriesStart = this.clock();
      queueMicrotask(() => {
        this.seriesStart = null;
      });
    }
    return this.seriesStart;
  }
  /** The visible requests that can be repeated. Their answers stay until `prefetch` ends. */
  private visibleEntries(): readonly Entry[] {
    const shown = this.allEntries().filter(entry => entry.options.repeat && this.isVisible(entry));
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
    const kind = { entries: new Map<string, Entry>(), max, limiter: atOnce ? new Limiter(atOnce) : null };
    this.kinds.set(name, kind);
    return kind;
  }
  /** The last draw has read it. As long as that may not be complete, the one before counts as well. */
  private isVisible({ lastRead }: Entry): boolean {
    return lastRead >= (this.clock() - this.drawnAt > DRAWN_MS ? this.drawnAt : this.drawnBefore);
  }
  private isNeeded(entry: Entry): boolean {
    return this.pinned.has(entry) || this.isVisible(entry);
  }
  private trimLater(): void {
    this.trimTimer ??= setTimeout(() => {
      this.trimTimer = undefined;
      for (const kind of this.kinds.values()) this.trim(kind);
      /* those that the last draw did not read: whether the map still needs them is known after it is drawn */
      if (this.allEntries().some(({ running, lastRead }) => running && lastRead < this.drawnAt)) this.trimLater();
    }, TRIM_MS);
  }
  /** Cancels requests without a reader, so that they do not slow down the others, and removes the oldest answers. */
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
  private async load(kind: Kind, key: string, entry: Entry): Promise<void> {
    const { signal } = entry.controller;
    const { options } = entry;
    let releaseSlot: (() => void) | undefined;
    try {
      if (options.wait) {
        await pause(options.wait.ms);
        if (signal.aborted) return;
        if (this.isSkipped(kind, entry)) {
          this.remove(kind.entries, key);
          /* a reader that still needs it asks again */
          this.notify();
          return;
        }
      }
      releaseSlot = await kind.limiter?.take(signal, () => entry.lastRead);
      const value = await onceSent(signal, () => {
        const before = entry.reading.state === 'ready' ? entry.reading.value : null;
        return entry.load(signal, part => this.update(entry, ready(part, LOADING)), before);
      });
      if (isBlank(value) && value.why === 'failed') this.fail(entry, value.why);
      else {
        entry.failures = 0;
        this.update(entry, isBlank(value) ? value : ready(value));
      }
    } catch (error) {
      if (signal.aborted) return;
      if (isProgrammingError(error)) console.error(error);
      this.fail(entry, isNoResponse(error) && !this.isOnline() ? 'offline' : 'failed');
    } finally {
      releaseSlot?.();
    }
  }
  private isSkipped({ entries }: Kind, entry: Entry): boolean {
    const isNewer = ({ made, options }: Entry): boolean =>
      made > entry.made && options.wait?.for === entry.options.wait?.for;
    const newest = Math.max(...[...entries.values()].filter(isNewer).map(({ lastRead }) => lastRead));
    return !this.pinned.has(entry) && newest - entry.lastRead > SKIPPED_MS;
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
  private fail(entry: Entry, why: 'failed' | 'offline'): void {
    entry.retryAt = this.clock() + PAUSES[Math.min(entry.failures, PAUSES.length - 1)]!;
    entry.failures++;
    entry.reading = entry.reading.state === 'ready' ? ready(entry.reading.value, blank(why)) : blank(why);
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
