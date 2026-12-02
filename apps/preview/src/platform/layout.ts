/** The one phone breakpoint: at or below this width the app uses its phone layout. */
export const PHONE_MAX_WIDTH = 760;
export const PHONE_MEDIA = `(max-width: ${PHONE_MAX_WIDTH}px)`;

/** Whether `win` shows the phone layout; false without a window. */
export function isPhoneLayout(win: Pick<Window, 'matchMedia'> | null | undefined = typeof window === 'undefined' ? null : window): boolean {
  return typeof win?.matchMedia === 'function' && win.matchMedia(PHONE_MEDIA).matches;
}
