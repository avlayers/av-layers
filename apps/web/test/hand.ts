/** A finger on an element, by the way it goes. */
export function finger(on: Element, id = 1) {
  const send = (type: string, [clientX, clientY]: readonly [number, number]): void => {
    on.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX, clientY, bubbles: true }));
  };
  let at: readonly [number, number] = [0, 0];
  const hand = {
    down(x: number, y: number) {
      at = [x, y];
      send('pointerdown', at);
      return hand;
    },
    to(x: number, y: number) {
      at = [x, y];
      send('pointermove', at);
      return hand;
    },
    up() {
      send('pointerup', at);
      on.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    }
  };
  return hand;
}
