/** Animates a value over time. A new animation replaces the running one. */
import { clamp, easeInOut } from '@av/sky/math';

interface AnimationHost {
  /** Reduced motion: jumps to the end. */
  isStill(): boolean;
  /** The element is on the page. */
  isOnPage(): boolean;
  draw(): void;
}
export class Animation {
  private readonly host: AnimationHost;
  private now = 0;
  private isOn = false;
  constructor(host: AnimationHost) {
    this.host = host;
  }
  get isRunning(): boolean {
    return this.isOn;
  }
  /** `step` gets the progress, 0 to 1. */
  start(ms: number, step: (share: number) => void, done: () => void = () => {}): void {
    this.stop();
    const own = this.now;
    if (this.host.isStill()) {
      step(1);
      this.host.draw();
      done();
      return;
    }
    const from = performance.now();
    const tick = (now: number): void => {
      if (own !== this.now) return;
      if (!this.host.isOnPage()) {
        this.stop();
        return;
      }
      const u = clamp((now - from) / ms);
      step(easeInOut(u));
      /* over before its last frame, which draws what has waited for the end */
      this.isOn = u < 1;
      this.host.draw();
      if (u < 1) requestAnimationFrame(tick);
      else done();
    };
    this.isOn = true;
    requestAnimationFrame(tick);
  }
  stop(): void {
    this.now++;
    this.isOn = false;
  }
}
