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
    if (this.running >= this.max) await this.wait(signal, seen);
    else this.running++;
    let isHeld = true;
    return () => {
      if (isHeld) this.next();
      isHeld = false;
    };
  }
  /** Resolves with a released slot. */
  private wait(signal: AbortSignal, seen: Waiting['lastRead']): Promise<void> {
    return new Promise((done, stop) => {
      const own: Waiting = { lastRead: seen, start: done };
      this.waiting.add(own);
      signal.addEventListener('abort', () => {
        if (this.waiting.delete(own)) stop(signal.reason as Error);
      });
    });
  }
  private next(): void {
    let first: Waiting | null = null;
    for (const one of this.waiting) if (!first || one.lastRead() > first.lastRead()) first = one;
    if (!first) {
      this.running--;
      return;
    }
    this.waiting.delete(first);
    first.start();
  }
}
