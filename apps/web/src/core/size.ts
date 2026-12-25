/** The size of the app on the screen. A phone keyboard shrinks it. */
import { render } from './frames.ts';

export const frame = { w: 390, h: 844 };
const WIDE = 900;
const LOW = 480;
/** Whatever covers less than this is no keyboard, px. */
const KEYBOARD = 120;
/** What a phone's keyboard covers, px. The layout is that of the whole screen, or a field would lose its keyboard to a new layout. */
let keyboard = 0;
const height = (): number => frame.h + keyboard;
/** A big screen shows the map, the days and a launch side by side. */
export const isWide = (): boolean => frame.w >= WIDE && height() >= LOW;
/** A phone held sideways: the pane slides in beside the map. */
export const isLow = (): boolean => height() < LOW && frame.w > height() * 1.25;
/** The pane stands beside the map, not over its lower part. */
export const isBeside = (): boolean => isWide() || isLow();
export const paneWidth = (): number => (isLow() ? Math.round(Math.min(410, Math.max(320, frame.w * 0.48))) : frame.w);
/** A big screen, px: the list and the launch beside the map, the layers over it, the line of days under all of them. */
export const BIG = { list: 330, side: 390, layers: 300, days: 88 } as const;
/** So little height that panes save it. */
export const isShort = (): boolean => frame.h < 740;

const resized = new Set<() => void>();
export const onResize = (listener: () => void): void => {
  resized.add(listener);
};

export function watchSize(root: HTMLElement): void {
  const page = document.documentElement;
  const view = window.visualViewport;
  const measure = () => {
    const { clientWidth: w, clientHeight: h } = root;
    if (!w || !h || (w === frame.w && h === frame.h)) return;
    Object.assign(frame, { w, h });
    for (const listener of resized) listener();
    render();
  };
  new ResizeObserver(measure).observe(root);
  measure();
  if (!view) return;
  /* a keyboard covers the lower half of the page without telling the layout; what is left above it is the screen */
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
