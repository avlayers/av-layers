/**
 * A cache of requests. Reading an answer starts its request: the first read returns "loading", later reads return the result. A failed
 * request is repeated while the answer is read, with longer and longer pauses. Answers that are not read for a while are removed, and
 * their requests are cancelled.
 */
import { blank, isBlank, LOADING, ready, type Blank, type Reading } from '../reading.ts';
import { Limiter } from './limiter.ts';
import { isNoResponse } from './network.ts';

/**
 * Returns a value, or a blank with the reason. `soFar` publishes a partial result while the rest is loading. `before` is the partial
 * result of an earlier attempt that failed.
 */
type Load<T> = (signal: AbortSignal, soFar: (value: T) => void, before: T | null) => Promise<T | Blank>;
interface AskOptions<T> {
  /** Greatest number of cached answers of this kind. Visible ones are always kept. */
  readonly most?: number;
  /** Greatest number of simultaneous requests of this kind. */
  readonly atOnce?: number;
  /** Releases the resources of an answer when it is removed. */
  readonly drop?: (value: T) => void;
  /** Delay before the request, ms. A newer question of the same kind replaces a waiting one, so scrubbing requests only the last hour. */
  readonly wait?: number;
  /** Asks again after a newer run has arrived. The question then has another key. */
  readonly again?: () => unknown;
  /** Goes to a host other than the forecast API. Its failures do not count as "offline". */
  readonly aside?: boolean;
}
interface Entry {
  /** The latest version of the question. */
  load: Load<unknown>;
  options: AskOptions<unknown>;
  readonly stop: AbortController;
  reading: Reading<unknown>;
  /** Time of the last read, ms. */
  seen: number;
  /** The running request. */
  running: Promise<void> | null;
  /** Number of failures in a row, and the time of the next attempt, ms. */
  fails: number;
  next: number;
}
interface Kind {
  /** Ordered by the last read. */
  readonly entries: Map<string, Entry>;
  readonly turns: Limiter | null;
}

/** Answers read within this time before the latest read are visible. A question this much older than the latest of its kind was skipped, ms. */
const SHOWN_MS = 1500;
const PASSED_MS = 60;
/** Listeners are called once for all answers within this time, ms. */
const FRAME_MS = 16;
const MOST = 40;
/** Pauses before a failed request is repeated, ms. */
const PAUSES = [2000, 5000, 15_000, 30_000, 60_000] as const;
/** After this number of failed requests in a row the app is offline, whatever the browser says. */
const MOST_LOST = 3;

/** A programming error, as opposed to a failed request. */
const isMistake = (error: unknown): boolean =>
  !isNoResponse(error) && [TypeError, RangeError, ReferenceError].some(kind => error instanceof kind);
const pause = (ms: number): Promise<void> =>
  new Promise(done => {
    setTimeout(done, ms);
  });

export class RequestCache {
  private readonly kinds = new Map<string, Kind>();
  private readonly listeners = new Set<() => void>();
  private readonly clock: () => number;
  private isTelling = false;
  /** Start of the current draw. All its reads have this time, however long it takes. Null between two draws. */
  private draw: number | null = null;
  /** Time of the last read, ms. */
  private last = -Infinity;
  /** Kinds with a new question in this draw, and their greatest number of answers. */
  private readonly grown = new Map<Kind, number>();
  /** Failed requests in a row. */
  private lost = 0;
  private alarm: ReturnType<typeof setTimeout> | undefined;
  /** The questions of a running rehearsal, and all answers that must stay until it ends. */
  private noted: Set<Entry> | null = null;
  private readonly kept = new Set<Entry>();
  /** `clock` counts ms and never goes back, also if the clock of the device is changed. */
  constructor(clock = (): number => performance.now()) {
    this.clock = clock;
  }

  /** False without a connection: the browser says so, or all requests fail. */
  get online(): boolean {
    return (typeof navigator === 'undefined' || navigator.onLine !== false) && this.lost < MOST_LOST;
  }
  /** Reports the result of a request that is not in this cache. It was already repeated once, so one failure is enough. */
  report(error?: unknown): void {
    if (error === undefined) this.lost = 0;
    else if (isNoResponse(error)) this.lost = MOST_LOST;
    this.tell();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  tell(): void {
    if (this.isTelling) return;
    this.isTelling = true;
    setTimeout(() => {
      this.isTelling = false;
      for (const listener of this.listeners) listener();
    }, FRAME_MS);
  }

  ask<T>(name: string, key: string, load: Load<T>, options: AskOptions<T> = {}): Reading<T> {
    const now = this.moment();
    const kind = this.kindOf(name, options.atOnce);
    const { entries } = kind;
    const held = entries.get(key);
    if (!held) this.grown.set(kind, options.most ?? MOST);
    /* the reads of a rehearsal do not count, because its answers are not visible */
    const seen = this.noted ? (held?.seen ?? -Infinity) : now;
    if (!this.noted) this.last = now;
    const last = { load: load as Load<unknown>, options: options as AskOptions<unknown>, seen };
    const entry: Entry = held
      ? Object.assign(held, last)
      : { ...last, stop: new AbortController(), reading: LOADING, running: null, fails: 0, next: 0 };
    entries.delete(key);
    entries.set(key, entry);
    this.noted?.add(entry);
    const isDue = !held || (entry.fails > 0 && now >= entry.next);
    if (isDue && !entry.running) this.start(kind, key, entry);
    return entry.reading as Reading<T>;
  }

  /** The latest answer whose key starts with this text, to show until the exact one has loaded. */
  like<T>(name: string, start: string): { readonly value: T } | null {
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
  put(name: string, key: string, value: unknown): void {
    const entry = this.kindOf(name).entries.get(key);
    if (entry?.reading.state !== 'ready') return;
    entry.reading = ready(value);
    this.tell();
  }
  /** Removes all answers of some kinds that are not visible. Returns whether there were any. */
  clear(names: readonly string[]): boolean {
    let isAny = false;
    for (const name of names) {
      const { entries } = this.kindOf(name);
      for (const [key, entry] of [...entries]) {
        if (this.isNeeded(entry)) continue;
        this.letGo(entries, key);
        isAny = true;
      }
    }
    return isAny;
  }
  /** Repeats all failed requests at their next read. */
  retry(): void {
    this.lost = 0;
    for (const entry of this.everything()) {
      if (!entry.fails) continue;
      entry.next = 0;
      entry.reading = entry.reading.state === 'ready' ? ready(entry.reading.value, LOADING) : LOADING;
    }
    this.tell();
  }
  /**
   * Asks all visible questions again after `under` has changed the state, and waits for the answers. True if each is as good as the
   * visible one. This loads a newer run before it is used.
   */
  async prefetch(under: (ask: () => void) => void): Promise<boolean> {
    try {
      for (;;) {
        const tries = this.onScreen().map(({ fails, options }) => ({
          fails,
          asked: this.note(() => under(options.again!))
        }));
        const running = tries.flatMap(({ asked }) => asked).flatMap(({ running: load }) => load ?? []);
        if (!running.length) return tries.every(({ fails, asked }) => fails > 0 || asked.every(one => one.fails === 0));
        await Promise.all(running);
      }
    } finally {
      this.kept.clear();
    }
  }

  private everything(): readonly Entry[] {
    return [...this.kinds.values()].flatMap(({ entries }) => [...entries.values()]);
  }
  private moment(): number {
    if (this.draw === null) {
      this.draw = this.clock();
      queueMicrotask(() => this.endDraw());
    }
    return this.draw;
  }
  /** Only after a draw is it known which answers it has read. */
  private endDraw(): void {
    this.draw = null;
    for (const [kind, most] of this.grown) this.makeRoom(kind.entries, most);
    this.grown.clear();
  }
  /** The questions of the last draws that can be asked again. They stay until the rehearsal is over. */
  private onScreen(): readonly Entry[] {
    const shown = this.everything().filter(entry => entry.options.again && this.isShown(entry));
    for (const entry of shown) this.kept.add(entry);
    return shown;
  }
  /** Questions that are asked during the rehearsal. They stay as well. */
  private note(ask: () => void): readonly Entry[] {
    const noted = new Set<Entry>();
    this.noted = noted;
    try {
      ask();
    } finally {
      this.noted = null;
    }
    for (const entry of noted) this.kept.add(entry);
    return [...noted];
  }
  private kindOf(name: string, atOnce?: number): Kind {
    const held = this.kinds.get(name);
    if (held) return held;
    const kind = { entries: new Map<string, Entry>(), turns: atOnce ? new Limiter(atOnce) : null };
    this.kinds.set(name, kind);
    return kind;
  }
  private isShown({ seen }: Entry): boolean {
    return this.last - seen <= SHOWN_MS;
  }
  private isNeeded(entry: Entry): boolean {
    return this.kept.has(entry) || this.isShown(entry);
  }
  /** Cancels requests that nobody reads, and removes the oldest answers. */
  private makeRoom(entries: Kind['entries'], most: number): void {
    for (const [key, entry] of [...entries])
      if (!this.isNeeded(entry) && (entry.running || entries.size > most)) this.letGo(entries, key);
  }
  private letGo(entries: Kind['entries'], key: string): void {
    const { stop, reading, options } = entries.get(key)!;
    entries.delete(key);
    stop.abort();
    if (reading.state === 'ready') options.drop?.(reading.value);
  }

  private start(kind: Kind, key: string, entry: Entry): void {
    entry.running = this.load(kind, key, entry).finally(() => {
      entry.running = null;
    });
  }
  private async load(kind: Kind, key: string, entry: Entry): Promise<void> {
    const { signal } = entry.stop;
    const { reading, options } = entry;
    let giveBack: (() => void) | undefined;
    try {
      if (options.wait) {
        await pause(options.wait);
        if (this.isPassedOver(kind, entry)) this.letGo(kind.entries, key);
        if (signal.aborted) return;
      }
      giveBack = await kind.turns?.take(signal, () => entry.seen);
      const before = reading.state === 'ready' ? reading.value : null;
      const value = await entry.load(signal, part => this.answer(entry, ready(part, LOADING)), before);
      this.lost = 0;
      if (isBlank(value) && (value.why === 'failed' || value.why === 'offline')) this.breakOff(entry, value.why);
      else {
        entry.fails = 0;
        this.answer(entry, isBlank(value) ? value : ready(value));
      }
    } catch (error) {
      if (signal.aborted) return;
      if (isMistake(error)) console.error(error);
      if (isNoResponse(error) && !options.aside) this.lost++;
      this.breakOff(entry, isNoResponse(error) && !this.online ? 'offline' : 'failed');
    } finally {
      giveBack?.();
    }
  }
  private isPassedOver({ entries }: Kind, entry: Entry): boolean {
    const newest = Math.max(...[...entries.values()].map(({ seen }) => seen));
    return !this.kept.has(entry) && newest - entry.seen > PASSED_MS;
  }
  /** A late answer is released at once. */
  private answer(entry: Entry, reading: Reading<unknown>): void {
    if (entry.stop.signal.aborted) {
      if (reading.state === 'ready') entry.options.drop?.(reading.value);
      return;
    }
    entry.reading = reading;
    this.tell();
  }
  /** Keeps a partial result. The rest is requested again after a pause. */
  private breakOff(entry: Entry, why: 'failed' | 'offline'): void {
    entry.next = this.clock() + PAUSES[Math.min(entry.fails, PAUSES.length - 1)]!;
    entry.fails++;
    entry.reading = entry.reading.state === 'ready' ? ready(entry.reading.value, blank(why)) : blank(why);
    this.tell();
    this.setAlarm();
  }
  /** Calls the listeners when a request can be repeated. The draw then reads its answer, which starts the request. */
  private setAlarm(): void {
    clearTimeout(this.alarm);
    const now = this.clock();
    const due = this.everything().flatMap(({ fails, next }) => (fails && next > now ? [next] : []));
    if (!due.length) return;
    this.alarm = setTimeout(
      () => {
        this.tell();
        this.setAlarm();
      },
      Math.min(...due) - now
    );
  }
}
