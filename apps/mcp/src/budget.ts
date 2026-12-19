/**
 * The spend cap. Every API request a tool makes (retries included) is one unit, charged after the call; a call is refused
 * once the month, the UTC day or the caller's share of the day is spent. Calls running at once all pass the check, so a
 * cap can overshoot by their API requests. Caps are Worker vars (`wrangler.json`), and
 * [README](../README.md#spend-cap) owns how units map to money.
 */
export interface Caps { readonly month: number; readonly day: number; readonly ipShare: number }

export type Refusal = 'month' | 'day' | 'caller';

/** The storage the ledger needs: a Durable Object's key-value API. */
export interface LedgerStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(entries: Record<string, unknown>): Promise<void>;
  delete(keys: string[]): Promise<number>;
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
}

const month = (now: number) => new Date(now).toISOString().slice(0, 7);
const day = (now: number) => new Date(now).toISOString().slice(0, 10);

/** Month, day and per-caller counters in one Durable Object, so every isolate sees one total. */
export class Ledger {
  constructor(private readonly storage: LedgerStorage) {}

  async check(caller: string, caps: Caps, now: number): Promise<Refusal | null> {
    const [spentMonth = 0, spentDay = 0, spentCaller = 0] = await Promise.all([
      this.storage.get<number>(`m:${month(now)}`), this.storage.get<number>(`d:${day(now)}`), this.storage.get<number>(`c:${day(now)}:${caller}`)
    ]);
    return spentMonth >= caps.month ? 'month' : spentDay >= caps.day ? 'day' : spentCaller >= caps.day * caps.ipShare ? 'caller' : null;
  }

  async settle(caller: string, units: number, now: number): Promise<void> {
    if (!(units > 0)) return;
    const keys = [`m:${month(now)}`, `d:${day(now)}`, `c:${day(now)}:${caller}`];
    const [a = 0, b = 0, c = 0] = await Promise.all(keys.map(key => this.storage.get<number>(key)));
    if (b === 0) await this.prune(now);
    await this.storage.put({ [keys[0]!]: a + units, [keys[1]!]: b + units, [keys[2]!]: c + units });
  }

  /** On a day's first charge: drop earlier days' caller and day counters (months are kept for the record). */
  private async prune(now: number): Promise<void> {
    const today = day(now), stale: string[] = [];
    for (const prefix of ['c:', 'd:']) for (const key of (await this.storage.list({ prefix })).keys()) if (!key.startsWith(`${prefix}${today}`)) stale.push(key);
    for (let index = 0; index < stale.length; index += 128) await this.storage.delete(stale.slice(index, index + 128));
  }
}

/** Every refusal names it; the deploy check passes a spent allowance by it. */
export const ALLOWANCE_SPENT = 'free AV Layers assistant allowance';

export const REFUSAL_TEXT: Record<Refusal, string> = {
  month: `This month's ${ALLOWANCE_SPENT} is used up. The app still has every forecast`,
  day: `Today's ${ALLOWANCE_SPENT} is used up. It resets at 00:00 UTC; the app still has every forecast`,
  caller: `Today's ${ALLOWANCE_SPENT} for this network address is used up. It resets at 00:00 UTC; the app still has every forecast`
};
