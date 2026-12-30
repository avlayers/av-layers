/** On the first visits the buttons over the map show their names for a few seconds, or until the first touch. */
import { render } from '../core/frames.ts';
import { NEW_MAP, S } from '../core/state.ts';

const VISITS = 3;
const LASTS_MS = 5200;
const AFTER_TOUCH_MS = 400;
export function welcome(root: HTMLElement, before: number): void {
  if (before >= VISITS || S.isPicking || S.pane || S.full || S.map.layer !== NEW_MAP.layer) return;
  S.showsNames = true;
  const hide = (): void => {
    if (S.showsNames) {
      S.showsNames = false;
      render();
    }
  };
  setTimeout(hide, LASTS_MS);
  root.addEventListener(
    'pointerdown',
    () => {
      setTimeout(hide, AFTER_TOUCH_MS);
    },
    { once: true, capture: true }
  );
  render();
}
