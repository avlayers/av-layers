/** How many requests run at once: a fixed count, or a range the pool moves in as the connection allows. */
type Lanes = number | { readonly min: number; readonly max: number; readonly now?: () => number };
/**
 * How long the pool measures before it changes its lanes, how many it adds or drops, the change in throughput that counts,
 * and how many windows it stays at a count after a step up did not pay.
 */
const LANE_WINDOW_MS = 1_000, LANE_STEP = 2, LANE_GAIN = 1.1, LANE_HOLD = 5;

/**
 * Runs `work` over `items` in parallel. With a range of lanes it starts at `min` and adds `LANE_STEP` while
 * each step raises the items finished per second by `LANE_GAIN`. A step that did not pay is taken back and
 * the count held for `LANE_HOLD` windows, dropping further if throughput falls meanwhile, before the next try.
 * The first failure stops the other lanes, and is thrown once they have all stopped.
 */
export async function pool<T>(items: readonly T[], lanes: Lanes, signal: AbortSignal, work: (item: T, signal: AbortSignal) => Promise<void>): Promise<void> {
  const stop = new AbortController(), abort = () => stop.abort(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const range = typeof lanes === 'number' ? { min: lanes, max: lanes } : lanes, clock = range.now ?? Date.now;
  let next = 0, failure: { error: unknown } | undefined, open = Math.min(range.min, items.length), running = 0;
  let windowStart = clock(), finished = 0, lastRate = 0, grew = false, hold = 0;
  const lane = async (index: number): Promise<void> => {
    running++;
    // A lane past the open count ends after its item: that is how the pool narrows.
    while (index < open && next < items.length && !stop.signal.aborted) {
      try { await work(items[next++]!, stop.signal); }
      catch (error) { failure ??= { error }; stop.abort(); }
      finished++;
      const elapsed = clock() - windowStart;
      if (range.max > range.min && elapsed >= LANE_WINDOW_MS) {
        const rate = finished / elapsed;
        // `lastRate` is the throughput at the count below a step up, or at the held count.
        if (grew && rate < lastRate * LANE_GAIN) { open = Math.max(range.min, open - LANE_STEP); grew = false; hold = LANE_HOLD; }
        // Held, or at the limit: a connection that got worse narrows the pool.
        else if (hold > 0 || open >= range.max) { hold = Math.max(0, hold - 1); if (rate * LANE_GAIN < lastRate && open > range.min) { open = Math.max(range.min, open - LANE_STEP); hold = LANE_HOLD; } lastRate = rate; }
        else { lastRate = rate; grew = open < range.max; open = Math.min(range.max, open + LANE_STEP); }
        windowStart = clock(); finished = 0;
        for (let extra = running; extra < open && next < items.length; extra++) lanesRunning.push(lane(extra));
      }
    }
    running--;
  };
  const lanesRunning: Promise<void>[] = [];
  try {
    for (let index = 0; index < open; index++) lanesRunning.push(lane(index));
    // Lanes added while waiting join the list.
    for (let waited = 0; waited < lanesRunning.length; waited++) await lanesRunning[waited];
  } finally { signal.removeEventListener('abort', abort); }
  signal.throwIfAborted();
  if (failure) throw failure.error;
}
