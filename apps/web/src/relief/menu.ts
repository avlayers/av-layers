/** The 3D console's open popover, which back closes before the 3D view. Kept apart so the shell loads no 3D code. */
let closer: (() => boolean) | null = null;
export const setReliefMenuCloser = (close: (() => boolean) | null): void => {
  closer = close;
};
/** Closes an open 3D console popover; true when one was open. */
export const closeReliefMenu = (): boolean => closer?.() ?? false;
