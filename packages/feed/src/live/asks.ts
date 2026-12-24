/**
 * Questions to the outside and what came back. A question is asked by looking at its answer: the first look starts the load and says
 * "loading", later looks give what is there. What nobody has looked at for a while is let go, and its load is stopped.
 */
import { blank, LOADING, ready, type Reading } from '../reading.ts';

/** `cut` marks an answer whose rest did not come. */
interface Entry {
  reading: Reading<unknown>;
  readonly stop: AbortController;
  seen: number;
  readonly drop: ((value: unknown) => void) | undefined;
  cut?: true;
  done: Promise<void>;
}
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
const MOST = 40;
const isBlank = (value: unknown): value is Reading<never> =>
  typeof value === 'object' && value !== null && 'state' in value && value.state === 'blank' && 'why' in value;

export function createAsks(clock: () => number = Date.now) {
  const kinds = new Map<string, Map<string, Entry>>();
  const listeners = new Set<() => void>();
  let online = true;
  let telling = false;
  const tell = (): void => {
    if (telling) return;
    telling = true;
    setTimeout(() => {
      telling = false;
      for (const listener of listeners) listener();
    }, 16);
  };
  const letGo = (kind: Map<string, Entry>, key: string): void => {
    const entry = kind.get(key)!;
    kind.delete(key);
    entry.stop.abort();
    if (entry.reading.state === 'ready') entry.drop?.(entry.reading.value);
  };
  return {
    get online() {
      return online;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    tell,
    /** Drops what failed, so the next look asks again. */
    retry(): void {
      for (const kind of kinds.values())
        for (const [key, { reading, cut }] of [...kind])
          if (cut || (reading.state === 'blank' && (reading.why === 'failed' || reading.why === 'offline')))
            letGo(kind, key);
      online = true;
      tell();
    },
    /** Keys of a kind with an answer, looked at in the last `lately` ms. */
    held<T>(name: string, lately = Infinity): readonly (readonly [key: string, value: T])[] {
      return [...(kinds.get(name) ?? [])].flatMap(([key, { reading, seen }]) =>
        reading.state === 'ready' && clock() - seen <= lately ? [[key, reading.value as T] as const] : []
      );
    },
    /** Puts a newer answer in the place of one that is here. */
    put(name: string, key: string, value: unknown): void {
      const entry = kinds.get(name)?.get(key);
      if (entry?.reading.state === 'ready') {
        entry.reading = ready(value);
        tell();
      }
    },
    drop(name: string, key: string): void {
      const kind = kinds.get(name);
      if (kind?.has(key)) letGo(kind, key);
    },
    /** Settles when a question has its answer, or will not get one. */
    async done(name: string, key: string): Promise<void> {
      await kinds.get(name)?.get(key)?.done;
    },
    /** The youngest answer whose question starts like this: something to show while the exact one loads. */
    like<T>(name: string, start: string): Reading<T> | null {
      const kind = kinds.get(name);
      for (const [key, { reading }] of [...(kind ?? [])].reverse())
        if (reading.state === 'ready' && key.startsWith(start)) return reading as Reading<T>;
      return null;
    },
    ask<T>(name: string, key: string, load: Load<T>, { most = MOST, drop, wait = 0 }: AskOptions<T> = {}): Reading<T> {
      let kind = kinds.get(name);
      if (!kind) kinds.set(name, (kind = new Map()));
      const now = clock();
      const held = kind.get(key);
      if (held) {
        held.seen = now;
        kind.delete(key);
        kind.set(key, held);
        return held.reading as Reading<T>;
      }
      for (const [old, entry] of [...kind])
        if (kind.size >= most || (entry.reading.state === 'loading' && now - entry.seen > FORGOTTEN_MS))
          letGo(kind, old);
      const entry: Entry = {
        reading: LOADING,
        stop: new AbortController(),
        seen: now,
        drop: drop as Entry['drop'],
        done: Promise.resolve()
      };
      kind.set(key, entry);
      const say = (reading: Reading<T>): void => {
        if (entry.stop.signal.aborted) {
          if (reading.state === 'ready') drop?.(reading.value);
          return;
        }
        entry.reading = reading;
        tell();
      };
      const start = async (): Promise<T | Reading<never>> => {
        if (wait) {
          await new Promise(done => {
            setTimeout(done, wait);
          });
          entry.stop.signal.throwIfAborted();
          const newest = Math.max(...[...kind.values()].map(({ seen }) => seen));
          if (newest - entry.seen > PASSED_MS) {
            letGo(kind, key);
            entry.stop.signal.throwIfAborted();
          }
        }
        return load(entry.stop.signal, value => say(ready(value)));
      };
      entry.done = start().then(
        value => {
          online = true;
          say(isBlank(value) ? value : ready(value));
        },
        (error: unknown) => {
          if (entry.stop.signal.aborted) return;
          const cut = error instanceof TypeError && typeof navigator !== 'undefined' && navigator.onLine === false;
          if (cut) online = false;
          if (entry.reading.state === 'ready') entry.cut = true;
          else say(blank(cut ? 'offline' : 'failed'));
        }
      );
      return entry.reading as Reading<T>;
    }
  };
}
export type Asks = ReturnType<typeof createAsks>;
