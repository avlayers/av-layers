/** The movement of a pane: it follows the touch, stretches beyond its ends, and comes to rest at a stop. Without DOM. */

/** Beyond its end a pane follows less and less, by at most `room` px. */
export const stretch = (over: number, room: number): number =>
  over <= 0 ? 0 : room * (1 - 1 / ((over * 0.6) / room + 1));

/** Greatest stretch beyond the ends, px. */
const ROOM = 90;
/** Height for a position of the touch, with stretch below the lowest and above the highest stop. */
export function follow(height: number, stops: readonly number[]): number {
  const lowest = stops[0]!;
  const highest = stops.at(-1)!;
  if (height > highest) return highest + stretch(height - highest, ROOM);
  return height < lowest ? lowest - stretch(lowest - height, ROOM) : height;
}

/** Speeds of a release, px/s: a flick, and a fast throw. */
const FLICK = 380;
const THROW = 2600;
/** The stop after a release. Slow: the nearest one. Flick: the next one in its direction, or the second one after a fast throw. */
export function rest(height: number, speed: number, stops: readonly number[]): number {
  const aim = height + speed * 0.16;
  const nearest = stops.reduce((a, b) => (Math.abs(b - aim) < Math.abs(a - aim) ? b : a));
  if (Math.abs(speed) < FLICK) return nearest;
  const up = speed > 0;
  const [next, second] = up
    ? stops.filter(stop => stop > height + 1)
    : stops.filter(stop => stop < height - 1).reverse();
  if (next === undefined) return up ? stops.at(-1)! : stops[0]!;
  if (second !== undefined && Math.abs(speed) > THROW) return second;
  return up ? Math.max(next, nearest) : Math.min(next, nearest);
}

/** A spring that starts from the current position and speed of the pane. */
export class Spring {
  x: number;
  v = 0;
  to: number;
  private readonly k: number;
  private readonly c: number;
  /** With `soft` 1 it stops without overshoot, below 1 it overshoots a little. */
  constructor(x: number, soft = 0.82, stiff = 380) {
    this.x = x;
    this.to = x;
    this.k = stiff;
    this.c = 2 * soft * Math.sqrt(stiff);
  }
  /** Advances by dt seconds. Returns whether it still moves. */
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

/** Speed of the touch in its last moments, px/s, so a pause before the release is not a flick. */
export class Speed {
  private readonly list: { t: number; y: number }[] = [];
  add(t: number, y: number): void {
    this.list.push({ t, y });
    while (this.list.length > 1 && t - this.list[0]!.t > 90) this.list.shift();
  }
  now(t: number): number {
    const first = this.list[0];
    const last = this.list.at(-1);
    if (!first || !last || last.t - first.t < 8 || t - last.t > 70) return 0;
    return ((last.y - first.y) / (last.t - first.t)) * 1000;
  }
}
