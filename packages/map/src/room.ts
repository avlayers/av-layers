/** Keeps marks, numbers and names from lying on each other. */
export type Rect = readonly [left: number, top: number, right: number, bottom: number];
export class Room {
  private readonly taken: Rect[] = [];
  /** Places under buttons, where nothing may stand from the start. */
  readonly blocked: readonly Rect[];
  constructor(blocked: readonly Rect[] = []) {
    this.blocked = blocked;
  }
  private static clear(list: readonly Rect[], [a, b, c, d]: Rect): boolean {
    return !list.some(q => a < q[2] && c > q[0] && b < q[3] && d > q[1]);
  }
  /** Not under a button. */
  open(rect: Rect): boolean {
    return Room.clear(this.blocked, rect);
  }
  free(rect: Rect): boolean {
    return this.open(rect) && Room.clear(this.taken, rect);
  }
  take(rect: Rect): void {
    this.taken.push(rect);
  }
  /** Takes a place if it is free. */
  claim(rect: Rect): boolean {
    if (!this.free(rect)) return false;
    this.take(rect);
    return true;
  }
}
