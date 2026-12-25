/** The gesture of one pointer. */
export interface Gesture {
  readonly id: number;
  /** The click after a drag is ignored. */
  readonly isDrag: boolean;
  /** Returns itself, or the gesture that takes over once the direction is known. */
  move(event: PointerEvent): Gesture;
  /** Null if another pointer took over; the gesture then ends at its last position. */
  end(event: PointerEvent | null): void;
}
