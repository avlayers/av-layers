/** Pointer events for tests. */
export function pointer(
  on: Element,
  type: string,
  clientX: number,
  clientY: number,
  init: PointerEventInit = {}
): void {
  on.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX, clientY, bubbles: true, ...init }));
}
/** One finger on an element, with the click that a browser sends after it. */
export function finger(on: Element, pointerId = 1) {
  let at: readonly [x: number, y: number] = [0, 0];
  const send = (type: string): void => pointer(on, type, ...at, { pointerId });
  const hand = {
    down(x: number, y: number) {
      at = [x, y];
      send('pointerdown');
      return hand;
    },
    to(x: number, y: number) {
      at = [x, y];
      send('pointermove');
      return hand;
    },
    up() {
      send('pointerup');
      on.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    }
  };
  return hand;
}
