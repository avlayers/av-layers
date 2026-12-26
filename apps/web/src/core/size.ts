/** The size of the app, and the layout that follows from it. */
import { render } from './frames.ts';

export const frame = { w: 390, h: 844 };
/** Least size of the wide layout, px. At this width the map between the two columns is as wide as on a large phone. */
const WIDE = { w: 1180, h: 480 };
/** A keyboard covers at least this height, px. */
const KEYBOARD = 120;
/** Height of the open keyboard, px. The layout ignores it, because a change of the layout would remove the focused field. */
let keyboard = 0;
const height = (): number => frame.h + keyboard;
/** The wide layout: list, map and launch side by side. */
export const isWide = (): boolean => frame.w >= WIDE.w && height() >= WIDE.h;
/** A phone in landscape: the pane slides in beside the map. */
export const isLandscape = (): boolean => height() < WIDE.h && frame.w > height() * 1.25;
/** Whether the pane is beside the map and not over its lower part. */
export const isPaneBeside = (): boolean => isWide() || isLandscape();
export const paneWidth = (): number =>
  isLandscape() ? Math.round(Math.min(410, Math.max(320, frame.w * 0.48))) : frame.w;
/** Sizes of the wide layout, px: the columns, the layer picker, and the row of days. */
export const BIG = { list: 330, side: 390, layers: 300, days: 88 } as const;
/** On short screens panes are lower. */
export const isShort = (): boolean => frame.h < 740;

/** Size of the texts of pages, set on the device, relative to the usual one. */
let texts = 1;
export const textScale = (): number => texts;

const resized = new Set<() => void>();
export const onResize = (listener: () => void): void => {
  resized.add(listener);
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
    if (now === keyboard) return;
    keyboard = now;
    if (now) page.style.setProperty('height', `${Math.round(view.height)}px`);
    else page.style.removeProperty('height');
    window.scrollTo(0, 0);
  };
  view.addEventListener('resize', fit);
  addEventListener('focusout', () => setTimeout(fit, 60));
}
