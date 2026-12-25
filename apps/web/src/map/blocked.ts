/** Places under buttons: no mark, number or name may stand there. */
import type { Rect } from '@av/map';

const BUTTONS = '.fab, .key, .ruler, .wind-height, .signal';
/** Around a button, px. */
const RIM = 3;
/** As places on an element that lies under the buttons. */
export function blockedBy(element: HTMLElement): readonly Rect[] {
  const { left, top } = element.getBoundingClientRect();
  return [...document.querySelectorAll(BUTTONS)].map((button): Rect => {
    const box = button.getBoundingClientRect();
    return [box.left - left - RIM, box.top - top - RIM, box.right - left + RIM, box.bottom - top + RIM];
  });
}
