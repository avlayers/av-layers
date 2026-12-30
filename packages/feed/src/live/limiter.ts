/** Limits the number of simultaneous loads. The one that was read last goes first; those of the same draw keep their order. */
interface Waiting {
  /** Time of the last read, ms. */
  readonly lastRead: () => number;
  start(): void;
}

export class Limiter {
  private readonly max: number;
  private readonly waiting = new Set<Waiting>();
  private running = 0;
  constructor(max: number) {
    this.max = max;
  }

  /** Waits for a slot. Resolves with the function that releases it. */
  async take(signal: AbortSignal, seen: Waiting['lastRead']): Promise<() => void> {
    signal.throwIfAborted();
    if (this.running >= this.max)
      await new Promise<void>((done, stop) => {
        const onAbort = (): void => {
          if (this.waiting.delete(own)) stop(signal.reason as Error);
        };
        const own: Waiting = {
          lastRead: seen,
          start: () => {
            signal.removeEventListener('abort', onAbort);
            done();
          }
        };
        this.waiting.add(own);
        signal.addEventListener('abort', onAbort, { once: true });
      });
    else this.running++;
    let isHeld = true;
    return () => {
      if (!isHeld) return;
      isHeld = false;
      let first: Waiting | null = null;
      for (const one of this.waiting) if (!first || one.lastRead() > first.lastRead()) first = one;
      if (!first) {
        this.running--;
        return;
      }
      this.waiting.delete(first);
      first.start();
    };
  }
}
