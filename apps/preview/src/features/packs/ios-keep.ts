/** iPhone and iPad browsers that have Add to Home Screen; in-app browsers (Facebook, Instagram, Google app) do not. */
export function homeScreenBrowser(ua: string, touchPoints: number): boolean {
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  return ios && /Safari\/|CriOS\/|FxiOS\//.test(ua) && !/FBAN|FBAV|Instagram|Line\/|GSA\//.test(ua);
}

/** True in an iOS browser tab (not an installed standalone PWA or non-iOS browser). */
export const iosBrowserTab = (): boolean =>
  homeScreenBrowser(navigator.userAgent, navigator.maxTouchPoints)
  && !(navigator as { standalone?: boolean }).standalone
  && typeof matchMedia === 'function'
  && matchMedia('(display-mode: browser)').matches;

/**
 * In an iOS browser tab (`tab`) Safari deletes stored packs after 7 days without a visit, whatever `persisted()` says;
 * a home-screen app keeps its own storage and starts without the tab's packs. One line says where to download, over the
 * sheet while the device holds packs, and as a toast after the first pack is created.
 */
export const KEEP_TEXT = 'Add to Home Screen, download there';
/** Whether the line shows while the device holds packs in an iOS browser tab. */
export const keepNoted = (tab: boolean, held: number): boolean => tab && held > 0;
/** Whether the first pack created in an iOS browser tab fires a one-time warn toast. */
export const keepToasted = (tab: boolean, heldBefore: number): boolean => tab && heldBefore === 0;
