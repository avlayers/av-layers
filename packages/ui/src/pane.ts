/** How a sheet moves under a thumb: it follows, stretches past its ends, and comes to rest on a stop. No DOM in here. */

/** Pulled past its end a sheet follows less and less, and never more than `room` pixels. */
export const stretch = (over: number, room: number): number =>
  over <= 0 ? 0 : room * (1 - 1 / ((over * 0.6) / room + 1));

/** Height for a finger, between the lowest and the highest stop, with stretch outside. */
export function follow(height: number, stops: readonly number[], room = 90): number {
  const lo = stops[0];
  const hi = stops.at(-1)!;
  return height > hi ? hi + stretch(height - hi, room) : height < lo ? lo - stretch(lo - height, room) : height;
}

/** The stop a released sheet goes to. Slow release: the nearest. Flick: the next one in that direction, two if thrown hard. */
export function rest(height: number, speed: number, stops: readonly number[]): number {
  const aim = height + speed * 0.16;
  const near = stops.reduce((a, b) => (Math.abs(b - aim) < Math.abs(a - aim) ? b : a));
  if (Math.abs(speed) < 380) return near;
  const ahead = speed > 0 ? stops.filter(s => s > height + 1) : stops.filter(s => s < height - 1).reverse();
  if (!ahead.length) return speed > 0 ? stops.at(-1)! : stops[0];
  return Math.abs(speed) > 2600 && ahead[1] !== undefined
    ? ahead[1]
    : speed > 0
      ? Math.max(ahead[0], near)
      : Math.min(ahead[0], near);
}

/** A slightly bouncy spring. Takes over from wherever the sheet is, at whatever speed it has. */
export class Spring {
  x: number;
  v = 0;
  to: number;
  private readonly k: number;
  private readonly c: number;
  /** `soft` 1 stops dead, below 1 it swings a little past its goal. */
  constructor(x: number, soft = 0.82, stiff = 380) {
    this.x = x;
    this.to = x;
    this.k = stiff;
    this.c = 2 * soft * Math.sqrt(stiff);
  }
  /** Advance by dt seconds. True while it still moves. */
  step(dt: number): boolean {
    let left = Math.min(dt, 0.064);
    while (left > 0) {
      const h = Math.min(left, 1 / 240);
      this.v += (this.k * (this.to - this.x) - this.c * this.v) * h;
      this.x += this.v * h;
      left -= h;
    }
    if (Math.abs(this.to - this.x) < 0.4 && Math.abs(this.v) < 12) {
      this.x = this.to;
      this.v = 0;
      return false;
    }
    return true;
  }
}

/** Speed of a finger from its last moments, px/s, so a pause before letting go is not a flick. */
export class Speed {
  private list: { t: number; y: number }[] = [];
  add(t: number, y: number): void {
    this.list.push({ t, y });
    while (this.list.length > 1 && t - this.list[0].t > 90) this.list.shift();
  }
  now(t: number): number {
    const a = this.list[0];
    const b = this.list.at(-1);
    return !a || !b || b.t - a.t < 8 || t - b.t > 70 ? 0 : ((b.y - a.y) / (b.t - a.t)) * 1000;
  }
}
