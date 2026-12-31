/** Areas of the map below buttons and the columns of the wide layout, and below the scale and the sources. */
import type { Covers, Rect } from '@av/map';
import { covered } from '../parts/pane/index.ts';

const BUTTONS = '.fab, .key, .wind-altitude, .wind-altitude > button, .signal, .wide-side, .wide-list, .wide-layers';
const TEXTS = '.credit, .credit .scale';
/** Around each area, px. */
const RIM = 3;
interface Area {
  readonly rect: Rect;
  /** It is above the pane, and moves with its upper edge. */
  readonly isAbovePane: boolean;
}
/** In coordinates of the element below the buttons. */
function areasOver(element: HTMLElement): readonly [buttons: readonly Area[], texts: readonly Area[]] {
  const { left, top } = element.getBoundingClientRect();
  const areasOf = (query: string): readonly Area[] =>
    [...document.querySelectorAll(query)].map(one => {
      const box = one.getBoundingClientRect();
      return {
        rect: [box.left - left - RIM, box.top - top - RIM, box.right - left + RIM, box.bottom - top + RIM],
        isAbovePane: one.closest('.floats') !== null
      };
    });
  return [areasOf(BUTTONS), areasOf(TEXTS)];
}
const rectsOf = (areas: readonly Area[], up = 0): readonly Rect[] =>
  areas.map(({ rect: [x0, y0, x1, y1], isAbovePane }) => {
    const by = isAbovePane ? up : 0;
    return [x0, y0 - by, x1, y1 - by];
  });
export function coversOf(element: HTMLElement): Covers {
  const [buttons, texts] = areasOver(element);
  return [rectsOf(buttons), rectsOf(texts)];
}

/** What lies over the map, and the height of the pane then, px. */
let measured: { readonly areas: ReturnType<typeof areasOver>; readonly below: number } = { areas: [[], []], below: 0 };
/** Call it after a render of the page. */
export function measureCovers(map: HTMLElement): void {
  measured = { areas: areasOver(map), below: covered().below };
}
/** While the pane moves, nothing is measured. */
export function coversNow(): Covers {
  const up = covered().below - measured.below;
  const [buttons, texts] = measured.areas;
  return [rectsOf(buttons, up), rectsOf(texts, up)];
}
