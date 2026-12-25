/**
 * A cache of requests. Reading an answer starts its request: the first read returns "loading", later reads return the result. A failed
 * request is repeated while the answer is read, with longer and longer pauses. Answers that are not read for a while are removed, and
 * their requests are cancelled.
 */
import { blank, isBlank, LOADING, ready, valueOf, type Blank, type Reading } from '../reading.ts';
import { Limiter } from './limiter.ts';
import { isNoResponse } from './network.ts';

/**
 * Returns a value, or a blank with the reason. `publish` publishes a partial result while the rest is loading. `before` is the partial
 * result of an earlier attempt that failed.
 */
type Load<T> = (signal: AbortSignal, publish: (value: T) => void, before: T | null) => Promise<T | Blank>;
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
  /** Goes to a host other than the forecast API. Its failures do not count as "offline". */
  readonly isOtherHost?: boolean;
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
interface Kind {
  /** Ordered by the last read. */
  readonly entries: Map<string, Entry>;
  readonly limiter: Limiter | null;
}

/** Answers read within this time before the latest read are visible. A waiting request this much older than the newest one for the same was skipped, ms. */
const VISIBLE_MS = 1500;
const SKIPPED_MS = 60;
/** Listeners are called once for all answers within this time, ms. */
const FRAME_MS = 16;
const MAX = 40;
/** Pauses before a failed request is repeated, ms. */
const PAUSES = [2000, 5000, 15_000, 30_000, 60_000] as const;
/** The app counts as offline after this number of failed requests in a row. */
const MAX_LOST = 3;

/** A programming error, as opposed to a failed request. */
const isProgrammingError = (error: unknown): boolean =>
  !isNoResponse(error) && [TypeError, RangeError, ReferenceError].some(kind => error instanceof kind);
const pause = (ms: number): Promise<void> =>
  new Promise(done => {
    setTimeout(done, ms);
  });

export class RequestCache {
  private readonly kinds = new Map<string, Kind>();
  private readonly listeners = new Set<() => void>();
  private readonly clock: () => number;
  private isNotifying = false;
  /** Start of the current draw. All its reads have this time, however long it takes. Null between two draws. */
  private drawStart: number | null = null;
  /** Time of the last read, ms. */
  private lastRead = -Infinity;
  /** Kinds with a new request in this draw, and their greatest number of answers. */
  private readonly toTrim = new Map<Kind, number>();
  /** Failed requests in a row. */
  private lostInARow = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** The requests of a running `prefetch`, and all answers that must stay until it ends. */
  private prefetched: Set<Entry> | null = null;
  private readonly pinned = new Set<Entry>();
  /** `clock` counts ms and never goes back, also if the clock of the device is changed. */
  constructor(clock = (): number => performance.now()) {
    this.clock = clock;
  }

  /** False while the browser reports no connection, or while all requests fail. */
  get online(): boolean {
    return (typeof navigator === 'undefined' || navigator.onLine !== false) && this.lostInARow < MAX_LOST;
  }
  /** Reports the result of a request that is not in this cache. It was already repeated once, so one failure is enough. */
  report(error?: unknown): void {
    if (error === undefined) this.lostInARow = 0;
    else if (isNoResponse(error)) this.lostInARow = MAX_LOST;
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  notify(): void {
    if (this.isNotifying) return;
    this.isNotifying = true;
    setTimeout(() => {
      this.isNotifying = false;
      for (const listener of this.listeners) listener();
    }, FRAME_MS);
  }

  read<T>(name: string, key: string, load: Load<T>, options: ReadOptions<T> = {}): Reading<T> {
    const now = this.drawTime();
    const kind = this.kindOf(name, options.atOnce);
    const { entries } = kind;
    const held = entries.get(key);
    if (!held) this.toTrim.set(kind, options.max ?? MAX);
    /* the reads of `prefetch` do not count, because its answers are not visible */
    const lastRead = this.prefetched ? (held?.lastRead ?? -Infinity) : now;
    if (!this.prefetched) this.lastRead = now;
    const last = { load: load as Load<unknown>, options: options as ReadOptions<unknown>, lastRead };
    const entry: Entry = held
      ? Object.assign(held, last)
      : { ...last, controller: new AbortController(), reading: LOADING, running: null, failures: 0, retryAt: 0 };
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
    return [...this.kindOf(name).entries].flatMap(([key, { reading }]) =>
      reading.state === 'ready' ? [[key, reading.value as T] as const] : []
    );
  }
  /** Replaces an answer by a newer one. */
  replace(name: string, key: string, value: unknown): void {
    const entry = this.kindOf(name).entries.get(key);
    if (entry?.reading.state !== 'ready') return;
    entry.reading = ready(value);
    this.notify();
  }
  /** Removes all answers of some kinds that are not visible. Returns whether there were any. */
  clearHidden(names: readonly string[]): boolean {
    let isAny = false;
    for (const name of names) {
      const { entries } = this.kindOf(name);
      for (const [key, entry] of [...entries]) {
        if (this.isNeeded(entry)) continue;
        this.remove(entries, key);
        isAny = true;
      }
    }
    return isAny;
  }
  /** Repeats all failed requests at their next read. */
  retry(): void {
    this.lostInARow = 0;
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
  private drawTime(): number {
    if (this.drawStart === null) {
      this.drawStart = this.clock();
      queueMicrotask(() => this.endDraw());
    }
    return this.drawStart;
  }
  /** Only after a draw is it known which answers it has read. */
  private endDraw(): void {
    this.drawStart = null;
    for (const [kind, max] of this.toTrim) this.trim(kind.entries, max);
    this.toTrim.clear();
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
  private kindOf(name: string, atOnce?: number): Kind {
    const held = this.kinds.get(name);
    if (held) return held;
    const kind = { entries: new Map<string, Entry>(), limiter: atOnce ? new Limiter(atOnce) : null };
    this.kinds.set(name, kind);
    return kind;
  }
  private isVisible({ lastRead }: Entry): boolean {
    return this.lastRead - lastRead <= VISIBLE_MS;
  }
  private isNeeded(entry: Entry): boolean {
    return this.pinned.has(entry) || this.isVisible(entry);
  }
  /** Cancels requests without a reader, and removes the oldest answers. */
  private trim(entries: Kind['entries'], max: number): void {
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
    const { reading, options } = entry;
    let releaseSlot: (() => void) | undefined;
    try {
      if (options.wait) {
        await pause(options.wait.ms);
        if (this.isSkipped(kind, entry)) {
          this.remove(kind.entries, key);
          /* a reader that still needs it asks again */
          this.notify();
        }
        if (signal.aborted) return;
      }
      releaseSlot = await kind.limiter?.take(signal, () => entry.lastRead);
      const before = reading.state === 'ready' ? reading.value : null;
      const value = await entry.load(signal, part => this.update(entry, ready(part, LOADING)), before);
      this.lostInARow = 0;
      if (isBlank(value) && (value.why === 'failed' || value.why === 'offline')) this.fail(entry, value.why);
      else {
        entry.failures = 0;
        this.update(entry, isBlank(value) ? value : ready(value));
      }
    } catch (error) {
      if (signal.aborted) return;
      if (isProgrammingError(error)) console.error(error);
      if (isNoResponse(error) && !options.isOtherHost) this.lostInARow++;
      this.fail(entry, isNoResponse(error) && !this.online ? 'offline' : 'failed');
    } finally {
      releaseSlot?.();
    }
  }
  private isSkipped({ entries }: Kind, entry: Entry): boolean {
    const others = [...entries.values()].filter(({ options }) => options.wait?.for === entry.options.wait?.for);
    const newest = Math.max(...others.map(({ lastRead }) => lastRead));
    return !this.pinned.has(entry) && newest - entry.lastRead > SKIPPED_MS;
  }
  /** Releases the answer that is replaced. A late answer is released at once. */
  private update(entry: Entry, reading: Reading<unknown>): void {
    const isLate = entry.controller.signal.aborted;
    const unused = isLate ? reading : entry.reading;
    if (unused.state === 'ready' && (isLate || unused.value !== valueOf(reading))) entry.options.release?.(unused.value);
    if (isLate) return;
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
