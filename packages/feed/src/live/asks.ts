/**
 * Questions to the outside and what came back. A question is asked by looking at its answer: the first look starts the load and says
 * "loading", later looks give what is there. What nobody has looked at for a while is let go, and its load is stopped.
 */
import { blank, LOADING, ready, type Reading } from '../reading.ts';

interface Entry {
  reading: Reading<unknown>;
  readonly stop: AbortController;
  /** When somebody last looked at it, ms. */
  seen: number;
  readonly drop: ((value: unknown) => void) | undefined;
  /** The rest of the answer did not come. */
  cut: boolean;
  done: Promise<void>;
}
/** Questions of one kind, the last one looked at at the end. */
type Kind = Map<string, Entry>;
interface AskOptions<T> {
  /** Answers of this kind that are kept. */
  readonly most?: number;
  /** Frees what an answer holds when it is let go. */
  readonly drop?: (value: T) => void;
  /** Waits this long before it loads, ms, and forgets the question if a newer one took its place: a finger that races through the hours loads only where it rests. */
  readonly wait?: number;
}
/** Answers with a value, or with a blank that says why there is none. */
type Load<T> = (signal: AbortSignal, soFar: (value: T) => void) => Promise<T | Reading<never>>;
/** A load nobody looked at for this long makes room for a new one; a question this much younger than the last one was passed over, ms. */
const FORGOTTEN_MS = 1500;
const PASSED_MS = 60;
/** Listeners hear of answers together, at most once a frame, ms. */
const FRAME_MS = 16;
const MOST = 40;

const isBlank = (value: unknown): value is Reading<never> =>
  typeof value === 'object' && value !== null && 'state' in value && value.state === 'blank' && 'why' in value;
const hasFailed = ({ reading, cut }: Entry): boolean =>
  cut || (reading.state === 'blank' && (reading.why === 'failed' || reading.why === 'offline'));
const isOffline = (error: unknown): boolean =>
  error instanceof TypeError && typeof navigator !== 'undefined' && navigator.onLine === false;
const pause = (ms: number): Promise<void> =>
  new Promise(done => {
    setTimeout(done, ms);
  });

export class Asks {
  /** False while answers fail for want of a signal. */
  online = true;
  private readonly kinds = new Map<string, Kind>();
  private readonly listeners = new Set<() => void>();
  private readonly clock: () => number;
  private telling = false;
  constructor(clock: () => number = Date.now) {
    this.clock = clock;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  tell(): void {
    if (this.telling) return;
    this.telling = true;
    setTimeout(() => {
      this.telling = false;
      for (const listener of this.listeners) listener();
    }, FRAME_MS);
  }

  ask<T>(name: string, key: string, load: Load<T>, { most = MOST, drop, wait = 0 }: AskOptions<T> = {}): Reading<T> {
    const kind = this.kindOf(name);
    const now = this.clock();
    const held = kind.get(key);
    if (held) {
      held.seen = now;
      kind.delete(key);
      kind.set(key, held);
      return held.reading as Reading<T>;
    }
    for (const [old, { reading, seen }] of [...kind])
      if (kind.size >= most || (reading.state === 'loading' && now - seen > FORGOTTEN_MS)) this.letGo(kind, old);
    const entry: Entry = {
      reading: LOADING,
      stop: new AbortController(),
      seen: now,
      drop: drop as Entry['drop'],
      cut: false,
      done: Promise.resolve()
    };
    kind.set(key, entry);
    entry.done = this.load(kind, key, entry, load as Load<unknown>, wait);
    return entry.reading as Reading<T>;
  }

  /** Keys of a kind with an answer, looked at in the last `lately` ms. */
  held<T>(name: string, lately = Infinity): readonly (readonly [key: string, value: T])[] {
    const now = this.clock();
    return [...this.kindOf(name)].flatMap(([key, { reading, seen }]) =>
      reading.state === 'ready' && now - seen <= lately ? [[key, reading.value as T] as const] : []
    );
  }
  /** The youngest answer whose question starts like this: something to show while the exact one loads. */
  like<T>(name: string, start: string): Reading<T> | null {
    const found = [...this.kindOf(name)].findLast(
      ([key, { reading }]) => reading.state === 'ready' && key.startsWith(start)
    );
    return found ? (found[1].reading as Reading<T>) : null;
  }
  /** Puts a newer answer in the place of one that is here. */
  put(name: string, key: string, value: unknown): void {
    const entry = this.kindOf(name).get(key);
    if (entry?.reading.state !== 'ready') return;
    entry.reading = ready(value);
    this.tell();
  }
  drop(name: string, key: string): void {
    this.letGo(this.kindOf(name), key);
  }
  /** Settles when a question has its answer, or will not get one. */
  async done(name: string, key: string): Promise<void> {
    await this.kindOf(name).get(key)?.done;
  }
  /** Drops what failed, so the next look asks again. */
  retry(): void {
    for (const kind of this.kinds.values())
      for (const [key, entry] of [...kind]) if (hasFailed(entry)) this.letGo(kind, key);
    this.online = true;
    this.tell();
  }

  private kindOf(name: string): Kind {
    const kind = this.kinds.get(name) ?? new Map<string, Entry>();
    this.kinds.set(name, kind);
    return kind;
  }
  private letGo(kind: Kind, key: string): void {
    const entry = kind.get(key);
    if (!entry) return;
    kind.delete(key);
    entry.stop.abort();
    if (entry.reading.state === 'ready') entry.drop?.(entry.reading.value);
  }
  /** An answer that comes too late is dropped at once. */
  private answer(entry: Entry, reading: Reading<unknown>): void {
    if (entry.stop.signal.aborted) {
      if (reading.state === 'ready') entry.drop?.(reading.value);
      return;
    }
    entry.reading = reading;
    this.tell();
  }
  private async load(kind: Kind, key: string, entry: Entry, load: Load<unknown>, wait: number): Promise<void> {
    const { signal } = entry.stop;
    try {
      if (wait) {
        await pause(wait);
        const newest = Math.max(...[...kind.values()].map(({ seen }) => seen));
        if (newest - entry.seen > PASSED_MS) this.letGo(kind, key);
        if (signal.aborted) return;
      }
      const value = await load(signal, part => this.answer(entry, ready(part)));
      this.online = true;
      this.answer(entry, isBlank(value) ? value : ready(value));
    } catch (error) {
      if (signal.aborted) return;
      const offline = isOffline(error);
      if (offline) this.online = false;
      /* what came of the answer stays */
      if (entry.reading.state === 'ready') entry.cut = true;
      else this.answer(entry, blank(offline ? 'offline' : 'failed'));
    }
  }
}
