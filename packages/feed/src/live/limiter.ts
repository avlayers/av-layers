/** Limits the number of simultaneous loads. The one that was read last goes first; those of the same draw keep their order. */
interface Waiting {
  /** Time of the last read, ms. */
  readonly seen: () => number;
  go(): void;
}

export class Limiter {
  private readonly most: number;
  private readonly waiting = new Set<Waiting>();
  private running = 0;
  constructor(most: number) {
    this.most = most;
  }

  /** Waits for a slot. Resolves with the function that releases it. */
  async take(signal: AbortSignal, seen: Waiting['seen']): Promise<() => void> {
    if (this.running >= this.most) await this.wait(signal, seen);
    else this.running++;
    let isHeld = true;
    return () => {
      if (isHeld) this.next();
      isHeld = false;
    };
  }
  /** Resolves with a released slot. */
  private wait(signal: AbortSignal, seen: Waiting['seen']): Promise<void> {
    return new Promise((done, stop) => {
      const own: Waiting = { seen, go: done };
      this.waiting.add(own);
      signal.addEventListener('abort', () => {
        if (this.waiting.delete(own)) stop(signal.reason as Error);
      });
    });
  }
  private next(): void {
    let first: Waiting | null = null;
    for (const one of this.waiting) if (!first || one.seen() > first.seen()) first = one;
    if (!first) {
      this.running--;
      return;
    }
    this.waiting.delete(first);
    first.go();
  }
}
