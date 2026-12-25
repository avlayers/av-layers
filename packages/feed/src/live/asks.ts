/**
 * Questions to the outside and what came back. A question is asked by looking at its answer: the first look starts the load and says
 * "loading", later looks give what is there. What failed is asked again while somebody looks at it, a little later each time. What nobody
 * has looked at for a while is let go, and its load is stopped.
 */
import { blank, isBlank, LOADING, ready, type Blank, type Reading } from '../reading.ts';
import { isLost } from './line.ts';
import { Turns } from './turns.ts';

/**
 * Answers with a value, or with a blank that says why there is none. `soFar` hands over a part while the rest still comes; `before` is the
 * part that came the last time, when the question broke off.
 */
type Load<T> = (signal: AbortSignal, soFar: (value: T) => void, before: T | null) => Promise<T | Blank>;
interface AskOptions<T> {
  /** Answers of this kind that are kept. Those on the screen always are. */
  readonly most?: number;
  /** Loads of this kind that run at once. */
  readonly atOnce?: number;
  /** Frees what an answer holds when it is let go. */
  readonly drop?: (value: T) => void;
  /** Waits this long before it loads, ms, and forgets the question if a newer one took its place: a finger that races through the hours loads only where it rests. */
  readonly wait?: number;
  /** Asks the same once more: under a newer run it is another question. */
  readonly again?: () => unknown;
  /** Asked of another host than the forecast's. When nobody hears it that says nothing about the signal. */
  readonly aside?: boolean;
}
interface Entry {
  /** As the last one who asked put it. */
  load: Load<unknown>;
  options: AskOptions<unknown>;
  readonly stop: AbortController;
  reading: Reading<unknown>;
  /** When it was last on the screen, ms. */
  seen: number;
  /** The load that runs right now. */
  running: Promise<void> | null;
  /** The answer, or the rest of it, did not come: how often in a row, and when it may be asked for again, ms. */
  fails: number;
  next: number;
}
interface Kind {
  /** The last one looked at at the end. */
  readonly entries: Map<string, Entry>;
  readonly turns: Turns | null;
}

/** What was looked at this shortly before the last look is on the screen; a question this much older than the last of its kind was passed over, ms. */
const SHOWN_MS = 1500;
const PASSED_MS = 60;
/** Listeners hear of answers together, at most once a frame, ms. */
const FRAME_MS = 16;
const MOST = 40;
/** Pauses before what failed is asked for again, ms. */
const PAUSES = [2000, 5000, 15_000, 30_000, 60_000] as const;
/** After so many questions in a row that nobody heard there is no signal, whatever the phone says. */
const MOST_LOST = 3;

/** A mistake in the program, where an answer that went wrong is a plain error. */
const isMistake = (error: unknown): boolean =>
  !isLost(error) && [TypeError, RangeError, ReferenceError].some(kind => error instanceof kind);
const pause = (ms: number): Promise<void> =>
  new Promise(done => {
    setTimeout(done, ms);
  });

export class Asks {
  private readonly kinds = new Map<string, Kind>();
  private readonly listeners = new Set<() => void>();
  private readonly clock: () => number;
  private isTelling = false;
  /** When this draw began. All it asks counts as looked at in that moment, however long it takes. null between two draws. */
  private draw: number | null = null;
  /** The last look, ms. */
  private last = -Infinity;
  /** Kinds with a new question in this draw, and how many answers each keeps. */
  private readonly grown = new Map<Kind, number>();
  /** Questions in a row that nobody heard. */
  private lost = 0;
  private alarm: ReturnType<typeof setTimeout> | undefined;
  /** What a rehearsal asks for right now, and everything that has to stay until it is over. */
  private noted: Set<Entry> | null = null;
  private readonly kept = new Set<Entry>();
  /** `clock` counts ms and never goes back, whatever happens to the time of the phone. */
  constructor(clock = (): number => performance.now()) {
    this.clock = clock;
  }

  /** False without a signal: by the word of the phone, or because nothing gets through. */
  get online(): boolean {
    return (typeof navigator === 'undefined' || navigator.onLine !== false) && this.lost < MOST_LOST;
  }
  /** How a question went that was asked past this list. It had its second try already, so one that nobody heard is enough. */
  report(error?: unknown): void {
    if (error === undefined) this.lost = 0;
    else if (isLost(error)) this.lost = MOST_LOST;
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
    /* a rehearsal is no look: what it asks for is not on the screen */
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

  /** The youngest answer whose question starts like this: something to show until the exact one is here. */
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
  /** Puts a newer answer in the place of one that is here. */
  put(name: string, key: string, value: unknown): void {
    const entry = this.kindOf(name).entries.get(key);
    if (entry?.reading.state !== 'ready') return;
    entry.reading = ready(value);
    this.tell();
  }
  /** Lets go of everything of some kinds that is not on the screen, and says whether there was any. */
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
  /** Asks again for everything that failed, at the next look. */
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
   * Asks what is on the screen once more, in a world that `under` has changed, and waits for the answers. True when each is as good as the one
   * on the screen. This is how a newer run gets ready before it takes over.
   */
  async rehearse(under: (ask: () => void) => void): Promise<boolean> {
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
  /** Only now it is known what the draw still looks at. */
  private endDraw(): void {
    this.draw = null;
    for (const [kind, most] of this.grown) this.makeRoom(kind.entries, most);
    this.grown.clear();
  }
  /** What the last draws looked at, as far as it can be asked again. It stays until the rehearsal is over. */
  private onScreen(): readonly Entry[] {
    const shown = this.everything().filter(entry => entry.options.again && this.isShown(entry));
    for (const entry of shown) this.kept.add(entry);
    return shown;
  }
  /** Everything that is asked meanwhile. It stays as well. */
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
    const kind = { entries: new Map<string, Entry>(), turns: atOnce ? new Turns(atOnce) : null };
    this.kinds.set(name, kind);
    return kind;
  }
  private isShown({ seen }: Entry): boolean {
    return this.last - seen <= SHOWN_MS;
  }
  private isNeeded(entry: Entry): boolean {
    return this.kept.has(entry) || this.isShown(entry);
  }
  /** Lets go of loads nobody waits for, and of the oldest answers. */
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
      if (isLost(error) && !options.aside) this.lost++;
      this.breakOff(entry, isLost(error) && !this.online ? 'offline' : 'failed');
    } finally {
      giveBack?.();
    }
  }
  private isPassedOver({ entries }: Kind, entry: Entry): boolean {
    const newest = Math.max(...[...entries.values()].map(({ seen }) => seen));
    return !this.kept.has(entry) && newest - entry.seen > PASSED_MS;
  }
  /** An answer that comes too late is dropped at once. */
  private answer(entry: Entry, reading: Reading<unknown>): void {
    if (entry.stop.signal.aborted) {
      if (reading.state === 'ready') entry.options.drop?.(reading.value);
      return;
    }
    entry.reading = reading;
    this.tell();
  }
  /** What came of an answer stays. The rest, or all of it, is asked for again after a pause. */
  private breakOff(entry: Entry, why: 'failed' | 'offline'): void {
    entry.next = this.clock() + PAUSES[Math.min(entry.fails, PAUSES.length - 1)]!;
    entry.fails++;
    entry.reading = entry.reading.state === 'ready' ? ready(entry.reading.value, blank(why)) : blank(why);
    this.tell();
    this.setAlarm();
  }
  /** Listeners draw again when something may be asked once more: what is still on the screen is then looked at, and so asked. */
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
