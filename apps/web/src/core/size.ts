/** The size of the app, and the layout that follows from it. */
import { Cache } from '@av/sky/cache';
import { heights } from '@av/tokens';
import { render } from './frames.ts';
import { S, type Pane } from './state.ts';

export const frame = { w: 390, h: 844 };
/** Least size of the wide layout, px. At this width the map between the list and a pane is as wide as on a large phone. */
const WIDE = { w: 1180, h: 480 };
/** A keyboard covers at least this height, px. */
const KEYBOARD = 120;
/** Height of the open keyboard, px. The layout ignores it, because a change of the layout would remove the focused field. */
let keyboard = 0;
const height = (): number => frame.h + keyboard;
/** The wide layout: the map with a pane beside it, and with the list of launches. */
export const isWide = (): boolean => frame.w >= WIDE.w && height() >= WIDE.h;
/** A phone in landscape: the pane slides in beside the map. */
export const isLandscape = (): boolean => height() < WIDE.h && frame.w > height() * 1.25;
/** Whether the pane is beside the map and not over its lower part. */
export const isPaneBeside = (): boolean => isWide() || isLandscape();
/** Width of a pane beside the map: a share of the screen, and its limits, px. */
const BESIDE = { wide: [0.3, 390, 480], landscape: [0.48, 320, 410] } as const;
export function paneWidth(): number {
  if (!isPaneBeside()) return frame.w;
  const [share, least, most] = BESIDE[isWide() ? 'wide' : 'landscape'];
  return Math.round(Math.min(most, Math.max(least, frame.w * share)));
}
/** Sizes of the wide layout, px: the list, the layer picker, and the row of days. */
export const BIG = { list: 330, layers: 360, days: 88 } as const;
/** Width of the list beside the map, 0 while it is closed. */
export const listWidth = (): number => (isWide() && S.hasList ? BIG.list : 0);
/** What the pane shows. The layer picker covers it on a phone, and has a place of its own in the wide layout. */
export type InPane = Pane | 'layers';
export const inPane = (): InPane | null => (S.isPicking && !isWide() ? 'layers' : S.pane);
/** Whether the pane covers the whole map. In the wide layout only a launch does. While layers are picked the map stays in sight. */
export const isPaneFull = (): boolean => S.tall && !S.isPicking && (!isWide() || S.pane === 'launch');
/** On short screens panes are lower. */
export const isShort = (): boolean => frame.h < 740;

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
/** Where the map begins below its first row of buttons, px. */
export const belowButtons = (): number => Math.max(heights.rim, safeTop()) + heights.hit + 8;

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
    if (now === keyboard) return;
    keyboard = now;
    if (now) page.style.setProperty('height', `${Math.round(view.height)}px`);
    else page.style.removeProperty('height');
    window.scrollTo(0, 0);
  };
  view.addEventListener('resize', fit);
  addEventListener('focusout', () => setTimeout(fit, 60));
}
