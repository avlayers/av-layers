/**
 * A cache of requests. Reading an answer starts its request: the first read returns "loading", later reads return the result. A failed
 * request is repeated while the answer is read, with longer and longer pauses. Answers that are not read for a while are removed, and
 * their requests are cancelled.
 */
import { blank, isBlank, lackOf, LOADING, ready, type Blank, type Reading } from '../reading.ts';
import { waitMs as pause } from '../retry.ts';
import {
  beginLoad,
  inFront,
  isDropped,
  isDue,
  kindOf,
  mapScrub,
  refreshAt,
  unread,
  wasAhead,
  type Entry,
  type Kind,
  type Load,
  type ReadOptions
} from './entry.ts';
import { isNoResponse, isUnsent } from './network.ts';

export type { Load } from './entry.ts';

/** Delay before a request while the time is dragged, for `wait`, ms. */
export const DELAY_MS = 90;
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
  readonly #scrub = mapScrub(DELAY_MS, () => this.notify());
  #after: (() => void)[] | undefined;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** The requests of a running `prefetch`, and all answers that must stay until it ends. */
  #prefetched: Set<Entry> | null = null;
  /** Non-null during `peek`: the online state used when an entry is absent, without starting requests. */
  #peeking: boolean | null = null;
  readonly #pinned = new Set<Entry>();
  /** Non-null during `ahead`. */
  #aheadPass: number | null = null;
  /** The latest pass of `ahead`. */
  #pass = NaN;
  readonly #lost = { any: 0, room: 0 };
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
   * Reads answers ahead of the screen for a `pass` of loading ahead. They are hidden: a prefetch does not repeat them, and they make no room for
   * themselves. Their loads come after those of the screen, and a new pass cancels them. Once loaded they are kept for 30 s after their last pass,
   * and during the pass. A failed one is tried again in the next pass, or at once when the screen shows it.
   */
  ahead<T>(read: () => T, pass: number): T {
    const before = this.#aheadPass;
    this.#pass = pass;
    this.#aheadPass = pass;
    try {
      return read();
    } finally {
      this.#aheadPass = before;
    }
  }
  /** Answers loaded ahead that were removed once complete: all of them, and those removed to make room. */
  get aheadLost(): { readonly any: number; readonly room: number } {
    return { ...this.#lost };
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
  beginDraw(scrubHour?: number): void {
    this.#after = [];
    this.#seriesStart = null;
    this.#drawnAt = this.#readTime();
    this.#scrub.begin(scrubHour !== undefined && this.#isOnline() ? scrubHour : undefined, this.#drawnAt);
  }
  /** Peeks, prefetches and reads ahead do not mark answers visible. */
  get isVisible(): boolean {
    return !this.#prefetched && !this.isPeeking && this.#aheadPass === null;
  }
  /** Whether an answer that the screen read in its last draw still loads. Offline areas download after it. */
  isLoadingVisible(): boolean {
    return (
      this.#scrub.waiting ||
      this.#allEntries().some(entry => entry.running !== null && entry.lastRead >= this.#completeAt)
    );
  }
  /** A visible read needs space. Wait for all other parts of this draw before evicting hidden answers. */
  afterDraw(check: () => void): void {
    this.#after?.push(check);
  }
  /** Ends it, once everything on the screen has been read. What it has not read is no longer needed. */
  endDraw(): void {
    this.#scrub.released = false;
    this.#completeAt = this.#drawnAt;
    const now = this.#clock();
    for (const { entries, max } of this.#kinds.values())
      for (const [key, entry] of [...entries]) {
        const trim = entries.size > max && entry.besideAt !== this.#drawnAt;
        if (!this.#isNeeded(entry) && isDropped(entry, trim, this.#pass, now)) this.#remove(entries, key);
      }
    this.#after?.forEach(check => check());
    this.#after = undefined;
  }
  read<T>(name: string, key: string, load: Load<T>, options: ReadOptions<T> = {}): Reading<T> {
    if (this.isPeeking) return this.known<T>(name, key) ?? (this.#peeking ? LOADING : blank('offline'));
    const now = this.#readTime();
    let kind = this.#kinds.get(name);
    if (!kind) this.#kinds.set(name, (kind = kindOf(options as ReadOptions<unknown>)));
    const { entries } = kind;
    const pass = this.#aheadPass;
    const isAhead = pass !== null;
    const found = entries.get(key);
    const visible = this.isVisible;
    const admitted = this.#scrub.admit(found, visible, now, options);
    if (!admitted) return LOADING;
    /* all launches of a wide view read the same runs in one draw */
    if (found?.lastRead === now && !found.failures && visible) return found.reading as Reading<T>;
    const held = found && visible ? inFront(found, admitted.keepOnRead ? now : undefined) : found;
    /* the reads of `prefetch` and `ahead` do not count, because their answers are not visible */
    const entry: Entry = Object.assign(held ?? unread(), {
      load: load as Load<unknown>,
      options: admitted as ReadOptions<unknown>
    });
    /* Play may have read this hour on the previous draw. Only this draw can still need it on screen. */
    if (isAhead && !this.#isNeeded(entry, this.#drawnAt)) [entry.keptAt, entry.keptPass] = [this.#clock(), pass];
    else if (visible) [entry.lastRead, entry.keptPass] = [now, -1];
    entries.delete(key);
    entries.set(key, entry);
    this.#prefetched?.add(entry);
    this.#start(kind, key, entry, isDue(held, now, this.#isOnline));
    return entry.reading as Reading<T>;
  }

  /** Starts a load that is due. A failure ahead waits for the next pass. */
  #start(kind: Kind, key: string, entry: Entry, due: boolean): void {
    const isAhead = this.#aheadPass !== null;
    const isHeld = isAhead && entry.isAhead && entry.failures > 0 && entry.failedPass === this.#aheadPass;
    if (entry.running || this.#disposed || isHeld || !due) return;
    beginLoad(entry, isAhead);
    entry.running = this.#load(kind, key, entry).finally(() => {
      entry.running = null;
    });
  }
  /** The latest answer whose key starts with this text, to show until the exact one has loaded. */
  latestLike<T>(name: string, start: string, keep = false): { readonly value: T } | null {
    let found: Entry | undefined;
    for (const [key, entry] of this.#entriesOf(name))
      if (entry.reading.state === 'ready' && key.startsWith(start)) found = entry;
    if (found?.reading.state !== 'ready') return null;
    if (keep && this.isVisible) found.besideAt = this.#drawnAt;
    return { value: found.reading.value as T };
  }
  get isPeeking(): boolean {
    return this.#peeking !== null;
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
      for (const [key, entry] of entries) {
        if (this.#isNeeded(entry, since)) continue;
        if (wasAhead(entry)) this.#lost.room++;
        this.#remove(entries, key);
      }
  }
  /** Repeats all failed requests at their next read. */
  retry(): void {
    for (const entry of this.#allEntries()) {
      if (!entry.failures) continue;
      [entry.retryAt, entry.failedPass] = [0, NaN];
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
    this.#scrub.cancel();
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
    if (wasAhead(entries.get(key)!)) this.#lost.any++;
    const { controller, reading, options } = entries.get(key)!;
    entries.delete(key);
    controller.abort();
    if (reading.state === 'ready') options.release?.(reading.value);
  }

  /** Successive requests of the same kind wait for the last draw of a scrub. */
  #delay(kind: Kind, entry: Entry): number {
    const wait = entry.options.wait;
    if (!wait || entry.isAhead) return 0;
    const at = this.#readTime();
    if (at !== kind.lastAsked.at) kind.lastAsked = { at, isSoon: at - kind.lastAsked.at < wait };
    return kind.lastAsked.isSoon ? wait : 0;
  }

  async #load(kind: Kind, key: string, entry: Entry): Promise<void> {
    const { signal } = entry.controller;
    const { options } = entry;
    let releaseSlot: (() => void) | undefined;
    try {
      const wait = this.#delay(kind, entry);
      if (wait) {
        await pause(wait, signal);
        if (!this.#isNeeded(entry) && entry.keptPass !== this.#pass) {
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
        /* parts of answers off the screen draw nothing */
        if (this.#isNeeded(entry) || lackOf(reading)?.state !== 'loading') this.notify();
      };
      releaseSlot = await kind.limiter?.take(signal, () => entry.lastRead);
      const isVisible = () => !entry.isAhead && this.#isNeeded(entry);
      const value = await onceSent(signal, () => {
        const before = entry.reading.state === 'ready' ? entry.reading.value : null;
        if (!this.#isNeeded(entry) && entry.keptPass === this.#pass) entry.isAhead = true;
        return entry.load(signal, part => apply(ready(part, LOADING)), before, isVisible);
      });
      if (isBlank(value) && (value.why === 'failed' || value.why === 'offline' || value.why === 'preparing'))
        this.#fail(entry, value);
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
    entry.failures++;
    entry.reading = entry.reading.state === 'ready' ? ready(entry.reading.value, problem) : problem;
    /* a failure off the screen waits for nothing: the screen starts it again when it shows it */
    if (!this.#isNeeded(entry) && (entry.isAhead || entry.keptPass === this.#pass)) {
      entry.isAhead = true;
      [entry.retryAt, entry.failedPass] = [0, entry.keptPass];
      this.notify();
      return;
    }
    const waitMs =
      problem.why === 'preparing' ? PREPARING_RETRY_MS : PAUSES[Math.min(entry.failures - 1, PAUSES.length - 1)]!;
    entry.retryAt = this.#clock() + waitMs;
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
