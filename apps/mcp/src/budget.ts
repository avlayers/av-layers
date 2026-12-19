/**
 * The spend cap. Every API request a tool makes (retries included) is one unit. A call reserves the most it may spend
 * before it runs and settles the difference after, so calls running at once cannot overshoot; it is refused once the
 * month, the UTC day or the caller's share of the day would be spent. Caps are Worker vars (`wrangler.json`), and the
 * [README](../README.md#spend-cap) owns how units map to money.
 */
export interface Caps { readonly month: number; readonly day: number; readonly ipShare: number }

export type Refusal = 'month' | 'day' | 'caller';

/** The storage the ledger needs: a Durable Object's key-value API, whose input gate makes each method atomic. */
export interface LedgerStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(entries: Record<string, unknown>): Promise<void>;
  delete(keys: string[]): Promise<number>;
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
}

const keys = (caller: string, now: number) => {
  const iso = new Date(now).toISOString(), day = iso.slice(0, 10);
  return [`m:${iso.slice(0, 7)}`, `d:${day}`, `c:${day}:${caller}`] as const;
};

/** Month, day and per-caller counters in one Durable Object, so every isolate sees one total. */
export class Ledger {
  constructor(private readonly storage: LedgerStorage) {}

  /** Holds `units` for a call when every cap has room for them; else names the cap that is spent. */
  async reserve(caller: string, caps: Caps, units: number, now: number): Promise<Refusal | null> {
    const names = keys(caller, now), [month = 0, day = 0, mine = 0] = await this.read(names);
    if (month + units > caps.month) return 'month';
    if (day + units > caps.day) return 'day';
    if (mine + units > caps.day * caps.ipShare) return 'caller';
    if (day === 0) await this.prune(now);
    await this.storage.put({ [names[0]]: month + units, [names[1]]: day + units, [names[2]]: mine + units });
    return null;
  }

  /** Adds `delta` (what the call spent minus what it held, so usually negative) to the counters `reserve` charged at `now`. */
  async settle(caller: string, delta: number, now: number): Promise<void> {
    if (delta === 0) return;
    const names = keys(caller, now), counts = await this.read(names);
    await this.storage.put(Object.fromEntries(names.map((name, index) => [name, Math.max(0, (counts[index] ?? 0) + delta)])));
  }

  private read(names: readonly string[]) { return Promise.all(names.map(name => this.storage.get<number>(name))); }

  /** On a day's first charge: drop earlier days' caller and day counters (months are kept for the record). */
  private async prune(now: number): Promise<void> {
    const today = new Date(now).toISOString().slice(0, 10), stale: string[] = [];
    for (const prefix of ['c:', 'd:']) for (const key of (await this.storage.list({ prefix })).keys()) if (!key.startsWith(`${prefix}${today}`)) stale.push(key);
    for (let index = 0; index < stale.length; index += 128) await this.storage.delete(stale.slice(index, index + 128));
  }
}

/** Every refusal names it; the deploy check passes a spent allowance by it. */
export const ALLOWANCE_SPENT = 'free AV Layers assistant allowance';

export const REFUSAL_TEXT: Record<Refusal, string> = {
  month: `This month's ${ALLOWANCE_SPENT} is used up`,
  day: `Today's ${ALLOWANCE_SPENT} is used up. It resets at 00:00 UTC`,
  caller: `Today's ${ALLOWANCE_SPENT} for this network address is used up. It resets at 00:00 UTC`
};
