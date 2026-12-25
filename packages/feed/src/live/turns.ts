/** Lets so many loads run at once; the others wait. What was asked last goes first, and questions of one draw keep their order. */
interface Waiting {
  readonly batch: number;
  go(): void;
}
/** Questions this close together belong to one draw, ms. */
const DRAW_MS = 50;

export class Turns {
  private readonly most: number;
  private readonly clock: () => number;
  private readonly waiting = new Set<Waiting>();
  private running = 0;
  private batch = 0;
  private last = -Infinity;
  constructor(most: number, clock: () => number) {
    this.most = most;
    this.clock = clock;
  }

  /** Waits for a turn, and answers with the way to give it back. */
  async take(signal: AbortSignal): Promise<() => void> {
    const now = this.clock();
    if (now - this.last > DRAW_MS) this.batch++;
    this.last = now;
    if (this.running >= this.most) await this.wait(signal);
    else this.running++;
    let isHeld = true;
    return () => {
      if (isHeld) this.next();
      isHeld = false;
    };
  }
  /** Resolves with the turn of somebody who is done. */
  private wait(signal: AbortSignal): Promise<void> {
    return new Promise((done, stop) => {
      const own: Waiting = { batch: this.batch, go: done };
      this.waiting.add(own);
      signal.addEventListener('abort', () => {
        if (this.waiting.delete(own)) stop(signal.reason as Error);
      });
    });
  }
  private next(): void {
    let first: Waiting | null = null;
    for (const one of this.waiting) if (!first || one.batch > first.batch) first = one;
    if (!first) {
      this.running--;
      return;
    }
    this.waiting.delete(first);
    first.go();
  }
}
