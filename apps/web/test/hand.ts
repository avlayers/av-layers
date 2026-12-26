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
/**
 * One finger on an element. When it is lifted it leaves the page, and then a browser sends the click. If the element is removed, what is
 * below it gets the events.
 */
export function finger(on: Element, pointerId = 1) {
  let at: readonly [x: number, y: number] = [0, 0];
  const below = on.parentElement!;
  const send = (type: string): void => pointer(on.isConnected ? on : below, type, ...at, { pointerId });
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
      const [clientX, clientY] = at;
      on.closest('#app')?.dispatchEvent(new PointerEvent('pointerleave', { pointerId, pointerType: 'touch' }));
      on.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX, clientY }));
    }
  };
  return hand;
}
