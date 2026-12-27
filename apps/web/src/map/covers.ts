/** Areas of the map below buttons and the columns of the wide layout, and below the scale and the sources. */
import type { Covers, Rect } from '@av/map';

const BUTTONS = '.fab, .key, .wind-altitude, .wind-height > em, .signal, .wide-side, .wide-list, .wide-layers';
/** Around each area, px. */
const RIM = 3;
/** In coordinates of the element below the buttons. */
export function coversOf(element: HTMLElement): Covers {
  const { left, top } = element.getBoundingClientRect();
  const areasOf = (query: string): readonly Rect[] =>
    [...document.querySelectorAll(query)].map(one => {
      const box = one.getBoundingClientRect();
      return [box.left - left - RIM, box.top - top - RIM, box.right - left + RIM, box.bottom - top + RIM];
    });
  return [areasOf(BUTTONS), areasOf('.credit')];
}
