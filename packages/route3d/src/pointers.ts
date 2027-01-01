/** Shared by the camera and the terrain picker. Once the camera takes a drag it can never pick a point. */
const DRAG_PX = 4;
const TAP_MS = 320;
type Pointer = Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY' | 'button' | 'timeStamp' | 'type' | 'isPrimary'>;

export class TerrainPointers {
  readonly active = new Map<number, { x: number; y: number }>();
  private down: Pointer | null = null;
  private travel = 0;

  start(e: Pointer): void {
    if (!this.active.size) this.travel = 0;
    this.down = !this.active.size && e.isPrimary && e.button === 0 ? e : null;
    this.active.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }

  move(e: Pointer) {
    const prev = this.active.get(e.pointerId);
    if (!prev) return null;
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    this.travel += Math.hypot(dx, dy);
    prev.x = e.clientX;
    prev.y = e.clientY;
    return { dx, dy, dragging: this.travel > DRAG_PX };
  }

  /** The release itself may be the first movement the browser delivers. */
  finish(e: Pointer): boolean {
    const last = this.move(e);
    if (!last) return false;
    this.active.delete(e.pointerId);
    const start = this.down;
    this.down = null;
    return e.type === 'pointerup' && e.button === 0 && !last.dragging &&
      start?.pointerId === e.pointerId && e.timeStamp - start.timeStamp < TAP_MS;
  }
}
