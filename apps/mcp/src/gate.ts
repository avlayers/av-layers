import { REFUSAL_TEXT, type Caps, type Refusal } from './budget.ts';
import { MAX_UPSTREAM_REQUESTS, type Meter } from './upstream.ts';

/** The ledger's two calls, as the `Budget` Durable Object answers them. */
interface LedgerClient {
  reserve(caller: string, caps: Caps, units: number, now: number): Promise<Refusal | null>;
  settle(caller: string, delta: number, now: number): Promise<void>;
}

type Remembered = Map<string, { readonly until: number; readonly refusal: Refusal }>;
/** Refusals this isolate has seen, by `month`, `day` or caller: later calls skip the ledger until they lapse. */
const isolateRefusals: Remembered = new Map();
const RECHECK_MS = 60_000, MAX_REMEMBERED = 10_000;
const nextUtcDay = (now: number) => Math.ceil((now + 1) / 86_400_000) * 86_400_000;

/**
 * Runs a tool call inside the spend cap: reserves the most a call may spend, runs `work` with a fresh meter, then settles
 * what it did not spend in the background. A spent cap returns its refusal text with the app's link.
 */
export function spendGate(options: { ledger: LedgerClient; caps: Caps; caller: string; appOrigin: string; waitUntil: (promise: Promise<unknown>) => void; now?: () => number; refused?: Remembered }) {
  const { ledger, caps, caller } = options, now = options.now ?? Date.now, refused = options.refused ?? isolateRefusals;
  return async <T>(work: (meter: Meter) => Promise<T>): Promise<{ value: T } | { refused: string }> => {
    const at = now();
    const seen = [refused.get('month'), refused.get('day'), refused.get(`caller:${caller}`)].find(entry => entry && entry.until > at);
    const refusal = seen?.refusal ?? await ledger.reserve(caller, caps, MAX_UPSTREAM_REQUESTS, at);
    if (refusal) {
      if (refused.size >= MAX_REMEMBERED) refused.clear();
      // A caller's share holds until the UTC day turns; month and day caps are read again soon, in case they were raised.
      refused.set(refusal === 'caller' ? `caller:${caller}` : refusal, { refusal, until: refusal === 'caller' ? nextUtcDay(at) : at + RECHECK_MS });
      return { refused: `${REFUSAL_TEXT[refusal]}. The app has every forecast: ${options.appOrigin}` };
    }
    const meter = { units: 0 };
    try {
      return { value: await work(meter) };
    } finally {
      options.waitUntil(ledger.settle(caller, meter.units - MAX_UPSTREAM_REQUESTS, at)
        .catch((error: unknown) => console.error('MCP ledger settle failed', { caller, units: meter.units, error: String(error) })));
    }
  };
}
