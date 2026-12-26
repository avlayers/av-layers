/** Areas below buttons, where the map has no marks, numbers or names. */
import type { Rect } from '@av/map';

const BUTTONS = '.fab, .key, .ruler, .wind-altitude, .wind-height > em, .signal';
/** Around a button, px. */
const RIM = 3;
/** In coordinates of the element below the buttons. */
export function blockedBy(element: HTMLElement): readonly Rect[] {
  const { left, top } = element.getBoundingClientRect();
  return [...document.querySelectorAll(BUTTONS)].map((button): Rect => {
    const box = button.getBoundingClientRect();
    return [box.left - left - RIM, box.top - top - RIM, box.right - left + RIM, box.bottom - top + RIM];
  });
}
