/**
 * Holds callers (each up to a second) until `fill` have arrived, so a concurrency test observes its lanes however
 * slowly the runner schedules them. A timeout opens it for everyone, so too few lanes fail on the peak instead of
 * stalling every call. `fill <= 1` never waits.
 */
export function laneBarrier(fill: number): () => Promise<void> {
  let arrived = 0, open = fill <= 1;
  const waiters: (() => void)[] = [];
  const release = () => { open = true; waiters.splice(0).forEach(wake => wake()); };
  return async () => {
    if (open) return;
    if (++arrived >= fill) return release();
    await new Promise<void>(resolve => {
      const timer = setTimeout(release, 1000);
      waiters.push(() => { clearTimeout(timer); resolve(); });
    });
  };
}
