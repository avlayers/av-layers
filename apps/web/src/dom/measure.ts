/** Measures the page: its size, the notch, the keyboard and the size of its texts. */
import { Cache } from '@av/air/cache';
import { render } from '../core/frames.ts';
import { frame, setKeyboard } from '../core/size.ts';

/** A keyboard covers at least this height, px. */
const KEYBOARD = 120;
/** Height of the notch by the size of the screen: a phone on its side has none at the top. */
const notches = new Cache<string, number>(2);
export const safeTop = (): number =>
  notches.of(`${frame.w}|${frame.h}`, () => {
    const probe = Object.assign(document.createElement('div'), { className: 'safe-top' });
    document.body.append(probe);
    const { offsetHeight } = probe;
    probe.remove();
    return offsetHeight;
  });

/** Size of the texts of pages, set on the device, relative to the usual one. */
let texts = 1;
export const textScale = (): number => texts;

const resized = new Set<() => void>();
export const onResize = (listener: () => void): (() => void) => {
  resized.add(listener);
  return () => {
    resized.delete(listener);
  };
};

export function watchSize(root: HTMLElement): void {
  const page = document.documentElement;
  const view = window.visualViewport;
  const measure = () => {
    texts = parseFloat(getComputedStyle(page).fontSize) / 16 || 1;
    const { clientWidth: w, clientHeight: h } = root;
    if (!w || !h || (w === frame.w && h === frame.h)) return;
    Object.assign(frame, { w, h });
    for (const listener of resized) listener();
    render();
  };
  new ResizeObserver(measure).observe(root);
  measure();
  if (!view) return;
  /* the keyboard covers the page without a resize event for it, so the page gets the height that is left */
  const fit = () => {
    const at = document.activeElement;
    const isTyping = at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement;
    const covered = window.innerHeight - view.height;
    const now = isTyping && covered > KEYBOARD && view.scale < 1.05 ? Math.round(covered) : 0;
    if (!setKeyboard(now)) return;
    if (now) page.style.setProperty('height', `${Math.round(view.height)}px`);
    else page.style.removeProperty('height');
    window.scrollTo(0, 0);
  };
  view.addEventListener('resize', fit);
  addEventListener('focusout', () => setTimeout(fit, 60));
}
