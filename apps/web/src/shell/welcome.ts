/** The first visits: the signs on the map say their names until the first touch, or for five seconds. */
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';

const VISITS = 3;
const LASTS_MS = 5200;
const AFTER_TOUCH_MS = 400;
export function welcome(root: HTMLElement, before: number): void {
  if (before >= VISITS || S.pane || S.full) return;
  S.hello = true;
  const fold = (): void => {
    if (S.hello) {
      S.hello = false;
      render();
    }
  };
  setTimeout(fold, LASTS_MS);
  root.addEventListener(
    'pointerdown',
    () => {
      setTimeout(fold, AFTER_TOUCH_MS);
    },
    { once: true, capture: true }
  );
  render();
}
