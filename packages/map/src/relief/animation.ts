/** Animates a value over time. A new animation replaces the running one. */
import { clamp, easeInOut } from '@av/sky/math';

interface AnimationHost {
  /** Reduced motion: jumps to the end. */
  isStill(): boolean;
  /** The element is on the page. */
  isOnPage(): boolean;
  draw(): void;
}
export const linear = (u: number): number => u;

export class Animation {
  private readonly host: AnimationHost;
  private now = 0;
  constructor(host: AnimationHost) {
    this.host = host;
  }
  /** `step` gets the progress, 0 to 1. */
  start(ms: number, step: (share: number) => void, done: () => void = () => {}, ease = easeInOut): void {
    const own = ++this.now;
    if (this.host.isStill()) {
      step(1);
      this.host.draw();
      done();
      return;
    }
    const from = performance.now();
    const tick = (now: number): void => {
      if (own !== this.now || !this.host.isOnPage()) return;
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
