/** Animates a value over time. A new animation replaces the running one. */
import { clamp, inOut } from '@av/sky/math';

interface FlightHost {
  /** Reduced motion: jumps to the end. */
  isStill(): boolean;
  /** The element is on the page. */
  alive(): boolean;
  draw(): void;
}
export const steady = (u: number): number => u;

export class Flight {
  private readonly host: FlightHost;
  private now = 0;
  constructor(host: FlightHost) {
    this.host = host;
  }
  /** `step` gets the progress, 0 to 1. */
  start(ms: number, step: (share: number) => void, done: () => void = () => {}, ease = inOut): void {
    const own = ++this.now;
    if (this.host.isStill()) {
      step(1);
      this.host.draw();
      done();
      return;
    }
    const from = performance.now();
    const tick = (now: number): void => {
      if (own !== this.now || !this.host.alive()) return;
      const u = clamp((now - from) / ms);
      step(ease(u));
      this.host.draw();
      if (u < 1) requestAnimationFrame(tick);
      else done();
    };
    requestAnimationFrame(tick);
  }
  stop(): void {
    this.now++;
  }
}
