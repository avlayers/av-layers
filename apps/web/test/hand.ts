/** Pointer events for tests. */
import { afterAll, beforeAll } from 'vitest';

/** Every element has the size of the screen, 390 × 844 at the top left, in all tests of a file. */
export function fillScreen(): void {
  const { getBoundingClientRect } = Element.prototype;
  beforeAll(() => {
    Element.prototype.getBoundingClientRect = function () {
      return this.isConnected ? new DOMRect(0, 0, 390, 844) : new DOMRect();
    };
  });
  afterAll(() => {
    Element.prototype.getBoundingClientRect = getBoundingClientRect;
  });
}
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
