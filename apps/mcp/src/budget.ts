/**
 * The spend cap. Every API request a tool makes (retries included) is one unit, and every call at least one. A call reserves the most it may spend
 * before it runs and settles the difference after, so calls running at once cannot overshoot; it is refused once the
 * month, the UTC day or the caller's share of the day would be spent. Caps are Worker vars (`wrangler.json`), and the
 * [README](../README.md#spend-cap) owns how units map to money.
 */
export interface Caps { readonly month: number; readonly day: number; readonly ipShare: number }

export type Refusal = 'month' | 'day' | 'caller';

/** The storage the ledger needs: a Durable Object's key-value API. */
export interface LedgerStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(entries: Record<string, unknown>): Promise<void>;
  delete(keys: string[]): Promise<number>;
  list<T>(options: { prefix: string; limit: number; startAfter?: string }): Promise<Map<string, T>>;
}

const keys = (caller: string, now: number) => {
  const iso = new Date(now).toISOString(), day = iso.slice(0, 10);
  return [`m:${iso.slice(0, 7)}`, `d:${day}`, `c:${day}:${caller}`] as const;
};

/**
 * Month, day and per-caller counters in one Durable Object, so every isolate sees one total. Counts live in memory and
 * reach storage on `flush` (the object's alarm), so a call writes no rows; an eviction loses at most the unflushed seconds.
 */
export class Ledger {
  private readonly counts = new Map<string, number>();
  private readonly dirty = new Set<string>();
  /** Units held by calls still running, per counter: counted against the caps but never written, so a reset drops them. */
  private readonly holds = new Map<string, number>();
  private day = '';
  private pruned = '';
  /** Runs reserve and settle one at a time, so a read and its write never interleave with another call's. */
  private queue: Promise<unknown> = Promise.resolve();
  /** This instance's memory: holds made before an eviction or reset are gone with it. */
  private readonly epoch = crypto.randomUUID();

  /** `changed` runs after counts change: the object schedules its flush there. */
  constructor(private readonly storage: LedgerStorage, private readonly changed: () => void = () => {}) {}

  /** Holds `units` for a call when every cap has room for them, naming the memory that holds them; else names the cap that is spent. */
  reserve(caller: string, caps: Caps, units: number, now: number): Promise<{ refused: Refusal } | { epoch: string }> {
    return this.serial(async () => {
      const names = keys(caller, now), [month = 0, day = 0, mine = 0] = await this.read(names, now);
      if (month + units > caps.month) return { refused: 'month' as const };
      if (day + units > caps.day) return { refused: 'day' as const };
      if (mine + units > caps.day * caps.ipShare) return { refused: 'caller' as const };
      this.add(names, units);
      for (const name of names) this.holds.set(name, (this.holds.get(name) ?? 0) + units);
      return { epoch: this.epoch };
    });
  }

  /**
   * Replaces a call's hold with what it spent, on the counters `reserve` charged at `now`; a hold lost with an earlier
   * memory charges only the spend. A call that settles after its UTC day ended charges only the month.
   */
  settle(caller: string, spent: number, held: number, epoch: string, now: number): Promise<void> {
    return this.serial(async () => {
      const all = keys(caller, now), names = all[1] < `d:${this.day}` ? all.slice(0, 1) : all;
      await this.read(names, now);
      const mine = epoch === this.epoch;
      if (mine) for (const name of all) { const left = (this.holds.get(name) ?? 0) - held; if (left > 0) this.holds.set(name, left); else this.holds.delete(name); }
      this.add(names, mine ? spent - held : spent);
    });
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const done = this.queue.then(work);
    this.queue = done.catch(() => {});
    return done;
  }

  /** Writes changed counters, and on a new UTC day drops earlier days' caller and day counters (months stay). */
  async flush(): Promise<void> {
    // A put takes at most 128 keys. A slice leaves the dirty set before its write, so a change made meanwhile is written
    // next time, and goes back if the write fails, for the alarm's retry.
    for (let names = [...this.dirty].slice(0, 128); names.length; names = [...this.dirty].slice(0, 128)) {
      for (const name of names) this.dirty.delete(name);
      try {
        await this.storage.put(Object.fromEntries(names.map(name => [name, Math.max(0, (this.counts.get(name) ?? 0) - (this.holds.get(name) ?? 0))])));
      } catch (error) {
        for (const name of names) this.dirty.add(name);
        throw error;
      }
    }
    // Only days before the one read when the prune starts: a fresh object may hold an earlier day than storage.
    const today = this.day;
    if (this.pruned === today) return;
    // Earlier days sort first; read a page at a time so a busy day's callers never load at once.
    for (const prefix of ['c:', 'd:']) {
      for (let after: string | undefined; ;) {
        const page = [...(await this.storage.list({ prefix, limit: 1000, ...after ? { startAfter: after } : {} })).keys()];
        const stale = page.filter(key => key < `${prefix}${today}`);
        for (let index = 0; index < stale.length; index += 128) await this.storage.delete(stale.slice(index, index + 128));
        if (page.length < 1000 || stale.length < page.length) break;
        after = page.at(-1);
      }
    }
    this.pruned = today;
  }

  private async read(names: readonly string[], now: number): Promise<number[]> {
    const day = new Date(now).toISOString().slice(0, 10);
    if (day > this.day) {
      for (const name of this.counts.keys()) if (!name.startsWith('m:') && !name.includes(day)) { this.counts.delete(name); this.dirty.delete(name); this.holds.delete(name); }
      this.day = day;
    }
    for (const name of names) if (!this.counts.has(name)) this.counts.set(name, await this.storage.get<number>(name) ?? 0);
    return names.map(name => this.counts.get(name)!);
  }

  private add(names: readonly string[], delta: number): void {
    for (const name of names) { this.counts.set(name, Math.max(0, this.counts.get(name)! + delta)); this.dirty.add(name); }
    this.changed();
  }
}

/** Every refusal names it; the deploy check passes a spent allowance by it. */
export const ALLOWANCE_SPENT = 'free AV Layers assistant allowance';

export const REFUSAL_TEXT: Record<Refusal, string> = {
  month: `This month's ${ALLOWANCE_SPENT} is used up. It resets on the 1st at 00:00 UTC`,
  day: `Today's ${ALLOWANCE_SPENT} is used up. It resets at 00:00 UTC`,
  caller: `Today's share of the ${ALLOWANCE_SPENT} for callers from this network is used up. It resets at 00:00 UTC`
};
