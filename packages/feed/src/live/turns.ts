/** Lets so many loads run at once; the others wait. What was looked at last goes first, and questions of one draw keep their order. */
interface Waiting {
  /** When somebody last looked at what is asked, ms. */
  readonly seen: () => number;
  go(): void;
}

export class Turns {
  private readonly most: number;
  private readonly waiting = new Set<Waiting>();
  private running = 0;
  constructor(most: number) {
    this.most = most;
  }

  /** Waits for a turn, and answers with the way to give it back. */
  async take(signal: AbortSignal, seen: Waiting['seen']): Promise<() => void> {
    if (this.running >= this.most) await this.wait(signal, seen);
    else this.running++;
    let isHeld = true;
    return () => {
      if (isHeld) this.next();
      isHeld = false;
    };
  }
  /** Resolves with the turn of somebody who is done. */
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
