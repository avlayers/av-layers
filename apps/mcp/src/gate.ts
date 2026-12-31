import { MINUTE_MS } from '@av/contracts/time';
import { REFUSAL_TEXT, type Caps, type Refusal } from './budget.ts';
import { MAX_UPSTREAM_REQUESTS, type Meter } from './upstream.ts';

/** The ledger's two calls, as the `Budget` Durable Object answers them. */
interface LedgerClient {
  reserve(caller: string, caps: Caps, units: number, now: number): Promise<{ refused: Refusal } | { hold: string }>;
  settle(caller: string, spent: number, hold: string, now: number): Promise<void>;
}

/** The ledger could not be reached: transient, so the assistant is told to try again. */
export class LedgerUnavailableError extends Error {}

type Remembered = Map<string, { readonly until: number; readonly refusal: Refusal }>;
/** Refusals this isolate has seen, by `month`, `day` or caller: later calls skip the ledger until they lapse. */
const isolateRefusals: Remembered = new Map();
const RECHECK_MS = MINUTE_MS, MAX_REMEMBERED = 10_000;

/**
 * Runs a tool call inside the spend cap: reserves the most a call may spend, runs `work` with a fresh meter, then settles
 * the difference before returning. A spent cap returns its refusal text with the app's link.
 */
export function spendGate(options: { ledger: LedgerClient; caps: Caps; caller: string; appOrigin: string; waitUntil: (promise: Promise<unknown>) => void; now?: () => number; refused?: Remembered }) {
  const { ledger, caps, caller } = options, now = options.now ?? Date.now, refused = options.refused ?? isolateRefusals;
  const remember = (refusal: Refusal, at: number) => {
    if (refused.size >= MAX_REMEMBERED) refused.clear();
    // Read again after a minute: holds of calls in flight return, and caps may be raised.
    // Never past the reset the refusal text names: the next UTC day, or month.
    const day = new Date(at);
    const reset = refusal === 'month' ? Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1) : Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1);
    refused.set(refusal === 'caller' ? `caller:${caller}` : refusal, { refusal, until: Math.min(at + RECHECK_MS, reset) });
  };
  return async <T>(work: (meter: Meter) => Promise<T>, units = MAX_UPSTREAM_REQUESTS, tool?: string): Promise<{ value: T } | { refused: string }> => {
    const at = now();
    const seen = [refused.get('month'), refused.get('day'), refused.get(`caller:${caller}`)].find(entry => entry && entry.until > at);
    const hold = seen ? { refused: seen.refusal } : await ledger.reserve(caller, caps, units, at)
      .catch((error: unknown) => { throw new LedgerUnavailableError('Spend ledger unavailable', { cause: error }); });
    if ('refused' in hold) {
      const refusal = hold.refused;
      if (!seen) {
        console.warn('MCP spend refused', { kind: refusal, tool });
        // Only the ledger's own answer is remembered: a remembered one renewing itself would never ask again.
        if (units === MAX_UPSTREAM_REQUESTS) remember(refusal, at);
      }
      return { refused: `${REFUSAL_TEXT[refusal]}. The app has every forecast: ${options.appOrigin}` };
    }
    const meter: Meter = { units: 0, closed: false, held: units };
    // The call and its settle are kept alive past a client that hangs up, so the hold is returned.
    const call = (async () => {
      try {
        return await work(meter);
      } finally {
        // Every call costs at least one unit: a call that reads nothing still runs the Worker and the ledger.
        meter.closed = true;
        await ledger.settle(caller, Math.max(1, meter.units), hold.hold, at)
          .catch((error: unknown) => console.error('MCP ledger settle failed', { units: meter.units, error: String(error) }));
      }
    })();
    options.waitUntil(call.catch(() => {}));
    return { value: await call };
  };
}
