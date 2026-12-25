/** What one finger is doing. */
export interface Gesture {
  readonly id: number;
  /** The finger moved something; the click that follows is none. */
  readonly isDrag: boolean;
  /** Goes on as itself, or turns into another gesture once the finger has shown its direction. */
  move(event: PointerEvent): Gesture;
  /** null: another finger took over, so it ends where it last was. */
  end(event: PointerEvent | null): void;
}
