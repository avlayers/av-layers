/** How many requests run at once: a fixed count, or a range the pool moves in as the connection allows, from `start` (`min` when unset). */
type Lanes = number | { readonly min: number; readonly max: number; readonly start?: number; readonly now?: () => number };
/**
 * How long the pool measures before it changes its lanes, how many it adds or drops, the change in throughput that counts,
 * how many windows it stays at a count after a step up did not pay, and how many items each lane must finish in a window.
 */
const LANE_WINDOW_MS = 1_000, LANE_STEP = 2, LANE_GAIN = 1.1, LANE_HOLD = 5, LANE_ITEMS = 4;

/**
 * Runs `work` over `items` in parallel. With a range of lanes it starts at `start` and adds `LANE_STEP` while
 * each step raises the items finished per second by `LANE_GAIN`. A step that did not pay is taken back and
 * the count held for `LANE_HOLD` windows before the next try. Held or at its limit, the pool narrows after two slow windows running.
 * The first failure stops the other lanes, and is thrown once they have all stopped.
 */
export async function pool<T>(items: readonly T[], lanes: Lanes, signal: AbortSignal, work: (item: T, signal: AbortSignal) => Promise<void>): Promise<void> {
  const stop = new AbortController(), abort = () => stop.abort(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const range: Exclude<Lanes, number> = typeof lanes === 'number' ? { min: lanes, max: lanes } : lanes, clock = range.now ?? Date.now;
  let next = 0, failure: { error: unknown } | undefined, open = Math.min(range.start ?? range.min, items.length), running = 0;
  let windowStart = clock(), finished = 0, lastRate = 0, grew = false, hold = 0, slow = 0;
  const lane = async (index: number): Promise<void> => {
    running++;
    // A lane past the open count ends after its item: that is how the pool narrows.
    while (index < open && next < items.length && !stop.signal.aborted) {
      try { await work(items[next++]!, stop.signal); }
      catch (error) { failure ??= { error }; stop.abort(); }
      finished++;
      const elapsed = clock() - windowStart;
      // A window with few items finished measures noise: on a slow connection it runs on until each lane has finished a few.
      if (range.max > range.min && elapsed >= LANE_WINDOW_MS && finished >= open * LANE_ITEMS) {
        const rate = finished / elapsed;
        if (grew) {
          // A step up that paid leads to the next; one that did not is taken back, to the count `lastRate` was measured at.
          if (rate >= lastRate * LANE_GAIN) { lastRate = rate; grew = open < range.max; open = Math.min(range.max, open + LANE_STEP); }
          else { open = Math.max(range.min, open - LANE_STEP); grew = false; hold = LANE_HOLD; }
        } else if (hold > 0 || open >= range.max) {
          // Holding, or at the limit: two slow windows running narrow the pool, and the next window sets the rate to hold.
          hold = Math.max(0, hold - 1);
          if (lastRate && rate * LANE_GAIN < lastRate && open > range.min) { if (++slow > 1) { open = Math.max(range.min, open - LANE_STEP); hold ||= LANE_HOLD; lastRate = slow = 0; } }
          else { lastRate = rate; slow = 0; }
        } else { lastRate = rate; slow = 0; grew = true; open = Math.min(range.max, open + LANE_STEP); }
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
