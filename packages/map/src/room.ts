/** Keeps marks, numbers and names from overlapping. */
export type Rect = readonly [left: number, top: number, right: number, bottom: number];
/** Areas below buttons, and below texts such as the scale. Marks can be below a text, other texts not. */
export type Covers = readonly [buttons: readonly Rect[], texts: readonly Rect[]];
export class Room {
  private readonly taken: Rect[] = [];
  private readonly covers: Covers;
  constructor(covers: Covers = [[], []]) {
    this.covers = covers;
  }
  private static clear(list: readonly Rect[], [a, b, c, d]: Rect): boolean {
    return !list.some(q => a < q[2] && c > q[0] && b < q[3] && d > q[1]);
  }
  /** Not below a button. */
  open(rect: Rect): boolean {
    return Room.clear(this.covers[0], rect);
  }
  free(rect: Rect): boolean {
    return this.open(rect) && Room.clear(this.taken, rect);
  }
  take(rect: Rect): void {
    this.taken.push(rect);
  }
  /** Whether a text has room. */
  fits(rect: Rect): boolean {
    return this.free(rect) && Room.clear(this.covers[1], rect);
  }
  /** Takes an area for a text if it has room. */
  claim(rect: Rect): boolean {
    if (!this.fits(rect)) return false;
    this.take(rect);
    return true;
  }
}
