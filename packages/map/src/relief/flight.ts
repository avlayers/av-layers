/** Moves something through time: one flight at a time, until it lands or a newer one starts. */
import { clamp } from '@av/sky/math';

export interface FlightHost {
  /** People who ask for less motion are there at once. */
  calm(): boolean;
  /** The picture is on the page. */
  alive(): boolean;
  draw(): void;
}
export const easeInOut = (u: number): number => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);
export const steady = (u: number): number => u;

export class Flight {
  private readonly host: FlightHost;
  private now = 0;
  constructor(host: FlightHost) {
    this.host = host;
  }
  /** `step` hears how far it is, 0 to 1. */
  start(ms: number, step: (share: number) => void, done: () => void = () => {}, ease = easeInOut): void {
    const own = ++this.now;
    if (this.host.calm()) {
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
