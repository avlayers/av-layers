import { MINUTE_MS } from '@av/contracts/time';
/**
 * The spend cap. Every attempt costs its upstream weight and every call at least one unit. A call reserves the most it may spend
 * before it runs and settles the difference after, so calls running at once cannot overshoot; it is refused once the
 * month, the UTC day or the caller's share of the day would be spent. Caps are Worker vars (`wrangler.json`), and the
 * [README](../README.md#spend-cap) owns how units map to money.
 */
export interface Caps { readonly month: number; readonly day: number; readonly ipShare: number }

export type Refusal = 'month' | 'day' | 'caller';

/** How long a hold waits for its call to settle before its units return. Tool calls take seconds. */
export const HOLD_MS = 5 * MINUTE_MS;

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

const THRESHOLDS = [50, 80, 100] as const;

/**
 * Month, day and per-caller counters in one Durable Object, so every isolate sees one total. Counts live in memory and
 * reach storage on `flush` (the object's alarm), so a call writes no rows; an eviction loses at most the unflushed seconds.
 */
export class Ledger {
  private readonly counts = new Map<string, number>();
  private readonly dirty = new Set<string>();
  /** Highest cap threshold logged for each month or day key in this memory. */
  private readonly crossed = new Map<string, number>();
  private caps?: Caps;
  /**
   * Units held by calls still running: counted against the caps but never written, so a reset drops them. A hold
   * whose settle never comes (a call cut off, a lost reply) lapses after `HOLD_MS`.
   */
  private readonly holds = new Map<string, { readonly names: readonly string[]; readonly units: number; readonly until: number }>();
  private day = '';
  private pruned = '';
  /** Runs reserve and settle one at a time, so a read and its write never interleave with another call's. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Names this instance's holds: a settle naming another (from before an eviction or reset) finds none. */
  private readonly epoch = crypto.randomUUID();
  private next = 0;

  /** `changed` runs after counts change: the object schedules its flush there. */
  constructor(private readonly storage: LedgerStorage, private readonly changed: () => void = () => {}) {}

  /** Holds `units` for a call when every cap has room for them, naming the hold; else names the cap that is spent. */
  reserve(caller: string, caps: Caps, units: number, now: number): Promise<{ refused: Refusal } | { hold: string }> {
    return this.serial(async () => {
      this.caps = caps;
      this.lapse(now);
      // A caller's clock a moment behind a day the ledger already started charges that day.
      const at = this.day && now < Date.parse(this.day) ? Date.parse(this.day) : now;
      const names = keys(caller, at), [month = 0, day = 0, mine = 0] = await this.read(names, at);
      if (month + units > caps.month) {
        const spent = Math.max(0, month - this.held(names[0]));
        if (spent > 0 && spent + units > caps.month && units <= caps.month) this.reportThreshold(names[0], spent, caps.month, 100);
        return { refused: 'month' as const };
      }
      if (day + units > caps.day) {
        const spent = Math.max(0, day - this.held(names[1]));
        if (spent > 0 && spent + units > caps.day && units <= caps.day) this.reportThreshold(names[1], spent, caps.day, 100);
        return { refused: 'day' as const };
      }
      if (mine + units > caps.day * caps.ipShare) return { refused: 'caller' as const };
      this.add(names, units);
      const hold = `${this.epoch}:${this.next++}`;
      this.holds.set(hold, { names, units, until: now + HOLD_MS });
      return { hold };
    });
  }

  /**
   * Replaces a call's hold with what it spent. A hold this memory no longer has (lapsed, or made before a reset)
   * charges only the spend, at `now`. A call that settles after its UTC day ended charges only the month.
   */
  settle(caller: string, spent: number, hold: string, now: number): Promise<void> {
    return this.serial(async () => {
      const held = this.holds.get(hold);
      this.holds.delete(hold);
      const all = held?.names ?? keys(caller, now), names = all.filter(name => name.startsWith('m:') || name.slice(2, 12) >= this.day);
      await this.read(names, now);
      this.add(names, spent - (held?.units ?? 0));
      if (this.caps && spent > 0) this.checkThresholds(names, spent, this.caps);
    });
  }

  /** Drops holds whose settle never came, giving their units back. */
  private lapse(now: number): void {
    for (const [id, held] of this.holds) {
      if (held.until > now) continue;
      this.holds.delete(id);
      const names = held.names.filter(name => this.counts.has(name));
      if (names.length) this.add(names, -held.units);
    }
  }

  private held(name: string): number {
    let units = 0;
    for (const held of this.holds.values()) if (held.names.includes(name)) units += held.units;
    return units;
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
        await this.storage.put(Object.fromEntries(names.map(name => [name, Math.max(0, (this.counts.get(name) ?? 0) - this.held(name))])));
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
      for (const name of this.counts.keys()) if (!name.startsWith('m:') && !name.includes(day)) { this.counts.delete(name); this.dirty.delete(name); this.crossed.delete(name); }
      this.day = day;
    }
    for (const name of names) if (!this.counts.has(name)) this.counts.set(name, await this.storage.get<number>(name) ?? 0);
    return names.map(name => this.counts.get(name)!);
  }

  private add(names: readonly string[], delta: number): void {
    for (const name of names) { this.counts.set(name, Math.max(0, this.counts.get(name)! + delta)); this.dirty.add(name); }
    this.changed();
  }

  private checkThresholds(names: readonly string[], spent: number, caps: Caps): void {
    for (const name of names) {
      const cap = name.startsWith('m:') ? caps.month : name.startsWith('d:') ? caps.day : 0;
      if (cap <= 0) continue;
      const after = Math.max(0, (this.counts.get(name) ?? 0) - this.held(name));
      const before = after - spent;
      for (const percent of THRESHOLDS) {
        const limit = (cap * percent) / 100;
        if (before < limit && after >= limit) this.reportThreshold(name, after, cap, percent);
      }
    }
  }

  private reportThreshold(name: string, spent: number, cap: number, percent: number): void {
    if (percent <= (this.crossed.get(name) ?? 0)) return;
    this.crossed.set(name, percent);
    console.warn('MCP spend threshold', { period: name.startsWith('m:') ? 'month' : 'day', percent, spent, cap });
  }
}

/**
 * One alarm at a time after the first change: `changed` sets it unless one is pending, `fired` clears it before the
 * flush, so a change made during the flush sets the next. A failed set lets the next change try again.
 */
export function flushSchedule(setAlarm: (at: number) => Promise<void>, keep: (promise: Promise<unknown>) => void, flushMs: number) {
  let scheduled = false;
  return {
    changed: () => {
      if (scheduled) return;
      scheduled = true;
      keep(setAlarm(Date.now() + flushMs).catch((error: unknown) => {
        scheduled = false;
        console.error('MCP ledger alarm not set', String(error));
      }));
    },
    fired: () => { scheduled = false; }
  };
}

/** Every refusal names it; the deploy check passes a spent allowance by it. */
export const ALLOWANCE_SPENT = 'free AV Layers assistant allowance';

export const REFUSAL_TEXT: Record<Refusal, string> = {
  month: `This month's ${ALLOWANCE_SPENT} is used up. It resets on the 1st at 00:00 UTC`,
  day: `Today's ${ALLOWANCE_SPENT} is used up. It resets at 00:00 UTC`,
  caller: `Today's share of the ${ALLOWANCE_SPENT} for callers from this network is used up. It resets at 00:00 UTC`
};
