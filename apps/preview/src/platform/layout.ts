/** Every media query a script reads; the CSS breakpoints are listed in [DESIGN.md](../../DESIGN.md#breakpoints). */

/** The one phone breakpoint: at or below this width the app uses its phone layout. */
export const PHONE_MAX_WIDTH = 760;
const PHONE_MEDIA = `(max-width: ${PHONE_MAX_WIDTH}px)`;
/** Phones upright (`phone`) or in landscape (`short`): the timeline's enlarged preview would cover the map being compared. */
export const LOUPE_HIDDEN_MEDIA = `${PHONE_MEDIA}, (max-height: 560px)`;
/** A phone on its side: the route planner is a panel down the left, its profile one height. */
export const SIDE_PANEL_MEDIA = '(max-height: 560px) and (orientation: landscape)';
/** A finger is the main pointer. */
export const COARSE_MEDIA = '(pointer: coarse)';
/** A mouse or pen is the main pointer. */
export const FINE_MEDIA = '(pointer: fine)';

type View = Pick<Window, 'matchMedia'> | null | undefined;
const matches = (view: View, query: string): boolean => typeof view?.matchMedia === 'function' && view.matchMedia(query).matches;

/** Whether `win` shows the phone layout; false without a window. */
export function isPhoneLayout(win: View = typeof window === 'undefined' ? null : window): boolean {
  return matches(win, PHONE_MEDIA);
}

/** True when the viewer asked for less motion (`prefers-reduced-motion: reduce`). */
export function prefersReducedMotion(view: View = globalThis.window): boolean {
  return matches(view, '(prefers-reduced-motion: reduce)');
}
